/**
 * v2 per-session permission rules bridge (`ctx.session.update` with a
 * `permissions` payload, v2.0.5).
 *
 * The bridge installs exact-match permission rules derived from the child
 * agent's task-policy (the same plugin permission map that feeds the
 * static `adaptPermissions` agent registration) into each plugin-managed
 * child session when its `session.created` event arrives. Emitted rules
 * NEVER contain wildcard characters — upstream action/resource matching
 * semantics are in flux (PRs #48194/#46495/#46871), so only exact
 * `action`/`resource` strings are ever emitted.
 *
 * Coverage:
 * - (a) rules are applied when a plugin-managed child session is created
 * - (b) an unknown session identity warns once per setup generation
 *   (module-global latch, rearmed by resetV2GenerationWarnings) while
 *   baseline prompts continue; marketplace policy still fails closed
 * - (c) duplicate session.created delivery for the same sessionID is
 *   idempotent (applied exactly once per child)
 * - (d) emitted rules contain no wildcard characters (`*`, `?`)
 * - (e) failures are logged, never thrown into the event pump
 * - matrix: every built-in agent derives a non-empty, declaration-
 *   faithful exact ruleset — whole-tool declarations included (resource
 *   = the declared tool key), so read-only agents (which declare their
 *   capability set as whole-tool effects) never strand a child on the
 *   parent's inherited session rules
 * - gates: root sessions (no parentID) and foreign agents are never
 *   touched (session.update's `permissions` payload REPLACES the
 *   session-scoped list)
 * - wiring: the createV2Setup event pump dispatches raw session.created
 *   events into the bridge (full-setup test, fixture pattern from
 *   setup-compaction.test.ts)
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { createAgents } from '../agents/index';
import { PluginConfigSchema } from '../config';
import { RuntimeConfig } from '../config/runtime';
import {
  createPermissionRulesBridge,
  createV2Setup,
  deriveExactPermissionRules,
  resetV2GenerationWarnings,
} from './setup';
import type {
  V2Context,
  V2PermissionRule,
  V2SessionPromptEvent,
} from './types';

/** Task-policy fixture: nested exact patterns alongside entries that
 * cannot be expressed exactly (the '*' catch-all key, wildcard resource
 * patterns). Whole-tool string effects derive an action-scoped rule
 * (resource = the declared tool key); nested wildcard patterns and the
 * catch-all key remain underivable. */
const TASK_POLICY = {
  '*': 'deny',
  edit: 'deny',
  bash: {
    'git push': 'ask',
    'rm -rf *': 'deny',
    '*': 'ask',
  },
  task: { explorer: 'allow' },
  webfetch: { 'https://example.com/private': 'deny' },
  skill: { codemap: 'allow' },
};

/** deriveExactPermissionRules(TASK_POLICY) — insertion order, with the
 * v1→v2 action mapping (bash → shell+bash, task → subagent). The
 * whole-tool `edit: 'deny'` derives the host-canonical `'*'`-resource
 * rule; only the wildcard-pattern shapes are skipped. */
const EXACT_RULES: V2PermissionRule[] = [
  { action: 'edit', resource: '*', effect: 'deny' },
  { action: 'shell', resource: 'git push', effect: 'ask' },
  { action: 'bash', resource: 'git push', effect: 'ask' },
  { action: 'subagent', resource: 'explorer', effect: 'allow' },
  {
    action: 'webfetch',
    resource: 'https://example.com/private',
    effect: 'deny',
  },
  { action: 'skill', resource: 'codemap', effect: 'allow' },
];

type RulesCall = { sessionID: string; permissions: V2PermissionRule[] };

function makeChildCreatedEvent(
  payload: Record<string, unknown>,
  payloadKey: 'data' | 'properties' = 'data',
): Record<string, unknown> {
  return {
    type: 'session.created',
    [payloadKey]: {
      sessionID: 'ses_child_1',
      parentID: 'ses_parent',
      agent: 'probe',
      ...payload,
    },
  };
}

type BridgeSession = Pick<V2Context['session'], 'get' | 'update'>;
type SessionOverrides = Partial<BridgeSession>;

/** Default lookup: no stored session record means unknown identity; never
 * fabricate a classified identity for tests that do not exercise lookup. */
const UNKNOWN_SESSION_LOOKUP: BridgeSession['get'] = async () => undefined;

/** Default write: throws so tests that intend no writes fail loudly. */
const UNEXPECTED_SESSION_UPDATE: BridgeSession['update'] = async () => {
  throw new Error('unexpected session.update call');
};

/** Session-domain stub with native get/update. Omitted methods default to
 * an unknown lookup and a throwing update. */
function makeSession(
  update?: (input: unknown) => Promise<unknown>,
  get?: BridgeSession['get'],
): BridgeSession {
  return {
    get: get ?? UNKNOWN_SESSION_LOOKUP,
    update: update ?? UNEXPECTED_SESSION_UPDATE,
  };
}

function makeBridge(options?: {
  session?: SessionOverrides;
  policy?: unknown;
  pluginAgents?: ReadonlySet<string>;
  requireKnownIdentity?: boolean | (() => boolean);
  marketplaceAgentNames?: () => ReadonlySet<string>;
  knownAgentNames?: () => ReadonlySet<string>;
  hostAgentNames?: () => Promise<ReadonlySet<string>>;
  defaultAgent?: () => string | undefined;
}): ReturnType<typeof createPermissionRulesBridge> {
  const session: BridgeSession = {
    get: options?.session?.get ?? UNKNOWN_SESSION_LOOKUP,
    update: options?.session?.update ?? UNEXPECTED_SESSION_UPDATE,
  };
  return createPermissionRulesBridge(session, {
    permissionForAgent: (agent) =>
      agent === 'probe'
        ? options && Object.hasOwn(options, 'policy')
          ? options.policy
          : TASK_POLICY
        : undefined,
    pluginAgents: options?.pluginAgents ?? new Set(['probe']),
    ...(options?.requireKnownIdentity !== undefined
      ? { requireKnownIdentity: options.requireKnownIdentity }
      : {}),
    ...(options?.marketplaceAgentNames
      ? { marketplaceAgentNames: options.marketplaceAgentNames }
      : {}),
    ...(options?.knownAgentNames
      ? { knownAgentNames: options.knownAgentNames }
      : {}),
    ...(options?.hostAgentNames
      ? { hostAgentNames: options.hostAgentNames }
      : {}),
    ...(options?.defaultAgent ? { defaultAgent: options.defaultAgent } : {}),
  });
}

describe('deriveExactPermissionRules', () => {
  test('derives only the exact-match entries, with v1→v2 action mapping', () => {
    expect(deriveExactPermissionRules(TASK_POLICY)).toEqual(EXACT_RULES);
  });

  test('whole-tool effects derive host-canonical *-resource rules; the string shorthand is skipped', () => {
    // A whole-tool effect (edit: 'deny') covers every resource of the
    // tool; the host-canonical expression of that scope is the `'*'`
    // resource — what `whollyDisabled` keys on and what the static agent
    // registration emits. The string shorthand applies to every ACTION
    // and is still skipped — the static agent rules carry it.
    expect(deriveExactPermissionRules('ask')).toEqual([]);
    expect(deriveExactPermissionRules({ edit: 'deny', read: 'allow' })).toEqual(
      [
        { action: 'edit', resource: '*', effect: 'deny' },
        { action: 'read', resource: '*', effect: 'allow' },
      ],
    );
    // v1→v2 action aliasing applies to whole-tool entries too.
    expect(deriveExactPermissionRules({ bash: 'deny' })).toEqual([
      { action: 'shell', resource: '*', effect: 'deny' },
      { action: 'bash', resource: '*', effect: 'deny' },
    ]);
    expect(deriveExactPermissionRules({ task: 'deny' })).toEqual([
      { action: 'subagent', resource: '*', effect: 'deny' },
    ]);
  });

  test('question-mark wildcards are rejected like asterisks', () => {
    expect(
      deriveExactPermissionRules({ bash: { 'git push?': 'ask' } }),
    ).toEqual([]);
  });

  test('invalid shapes and invalid effects yield no rules', () => {
    expect(deriveExactPermissionRules(undefined)).toEqual([]);
    expect(deriveExactPermissionRules(null)).toEqual([]);
    expect(deriveExactPermissionRules(['edit'])).toEqual([]);
    expect(
      deriveExactPermissionRules({
        webfetch: { 'https://x.example': 'maybe' },
      }),
    ).toEqual([]);
    expect(deriveExactPermissionRules({ read: 'maybe' })).toEqual([]);
  });
});

// ── Built-in agent derivation matrix (incident: explorer derived 0 rules) ──

/** v1 tool keys the v2 evaluator addresses under a different action name. */
const V1_KEY_TO_V2_ACTIONS: Record<string, readonly string[]> = {
  task: ['subagent'],
  bash: ['shell', 'bash'],
};

function v2ActionsForV1Key(key: string): readonly string[] {
  return V1_KEY_TO_V2_ACTIONS[key] ?? [key];
}

type AgentPermissionMap = Record<
  string,
  'allow' | 'ask' | 'deny' | Record<string, 'allow' | 'ask' | 'deny'>
>;

/** Every whole-tool declaration (wildcard-free key, valid effect) must
 * survive derivation as an action-scoped exact rule per v2 action. */
function coversWholeToolDeclarations(
  rules: V2PermissionRule[],
  map: AgentPermissionMap,
): boolean {
  for (const [tool, value] of Object.entries(map)) {
    if (typeof value !== 'string') continue;
    if (value !== 'allow' && value !== 'deny' && value !== 'ask') continue;
    if (tool.includes('*') || tool.includes('?')) continue;
    for (const action of v2ActionsForV1Key(tool)) {
      if (
        !rules.some(
          (rule) =>
            rule.action === action &&
            rule.resource === '*' &&
            rule.effect === value,
        )
      ) {
        return false;
      }
    }
  }
  return true;
}

/** No-widening gate: every derived rule must trace back to a declaration —
 * either the whole-tool entry its resource names, or a nested non-wildcard
 * pattern entry on a tool key that maps to the rule's action. */
function everyRuleIsDeclared(
  rules: V2PermissionRule[],
  map: AgentPermissionMap,
): boolean {
  for (const rule of rules) {
    const declared = Object.entries(map).some(([tool, value]) => {
      if (!v2ActionsForV1Key(tool).includes(rule.action)) return false;
      if (
        rule.resource !== '*' &&
        (rule.resource.includes('*') || rule.resource.includes('?'))
      )
        return false;
      if (value === rule.effect && rule.resource === '*') return true;
      return (
        !!value &&
        typeof value === 'object' &&
        value[rule.resource] === rule.effect
      );
    });
    if (!declared) return false;
  }
  return true;
}

/** Host-canonical rule shapes: no wildcard ACTIONS; resources are the
 * whole-tool `'*'` or wildcard-free patterns. */
function rulesAreHostCanonical(rules: V2PermissionRule[]): boolean {
  return rules.every(
    (rule) =>
      !rule.action.match(/[*?]/) &&
      (rule.resource === '*' || !rule.resource.match(/[*?]/)),
  );
}

/** Real resolved permission maps from the production agent pipeline
 * (createAgents + applyDefaultPermissions — exactly what the bridge's
 * permissionForAgent receives via the config() hook). Council mode is
 * enabled so the read-only councillor and council agents are part of the
 * matrix. */
function builtInAgentPermissionMaps(): Map<string, AgentPermissionMap> {
  const dir = 'v2-perm-rules-matrix';
  RuntimeConfig.reset(dir);
  RuntimeConfig.init(
    dir,
    PluginConfigSchema.parse({
      council: {
        presets: { default: { alpha: { model: 'test/councillor' } } },
      },
    }),
  );
  const maps = new Map<string, AgentPermissionMap>();
  for (const agent of createAgents(RuntimeConfig.get(dir))) {
    maps.set(agent.name, (agent.config.permission ?? {}) as AgentPermissionMap);
  }
  return maps;
}

describe('built-in agent permission-rule derivation matrix', () => {
  // Shared, computed once: deriving from the real resolved maps keeps the
  // matrix honest against definition drift.
  let maps: Map<string, AgentPermissionMap>;
  beforeAll(() => {
    maps = builtInAgentPermissionMaps();
  });

  test('the expected built-in roster is present', () => {
    for (const name of [
      'orchestrator',
      'explorer',
      'oracle',
      'designer',
      'fixer',
      'council',
      'councillor',
    ]) {
      expect(maps.has(name), `agent ${name} missing from matrix`).toBe(true);
    }
  });

  test.each([
    'orchestrator',
    'explorer',
    'oracle',
    'designer',
    'fixer',
    'council',
    'councillor',
  ])('%s derives a non-empty, declaration-faithful rule set', (name) => {
    const map = maps.get(name) as AgentPermissionMap;
    const rules = deriveExactPermissionRules(map);
    // Incident fix: 0 rules meant the bridge skipped session.update and
    // the child stayed on inherited parent session rules.
    expect(rules.length).toBeGreaterThan(0);
    expect(rulesAreHostCanonical(rules)).toBe(true);
    expect(coversWholeToolDeclarations(rules, map)).toBe(true);
    expect(everyRuleIsDeclared(rules, map)).toBe(true);
  });

  test('councillor (declared read-only set) derives read-class allow rules', () => {
    const rules = deriveExactPermissionRules(
      maps.get('councillor') as AgentPermissionMap,
    );
    for (const action of [
      'read',
      'glob',
      'grep',
      'lsp',
      'list',
      'codesearch',
      'ast_grep_search',
    ]) {
      expect(rules).toContainEqual({
        action,
        resource: '*',
        effect: 'allow',
      });
    }
    // The declared write-class boundary is carried too.
    for (const action of ['edit', 'write', 'apply_patch']) {
      expect(rules).toContainEqual({
        action,
        resource: '*',
        effect: 'deny',
      });
    }
  });

  test('council (read-only) derives read-class allow rules with mutator denies', () => {
    const rules = deriveExactPermissionRules(
      maps.get('council') as AgentPermissionMap,
    );
    expect(rules.length).toBeGreaterThan(0);
    for (const action of [
      'read',
      'glob',
      'grep',
      'lsp',
      'list',
      'codesearch',
      'ast_grep_search',
    ]) {
      expect(rules).toContainEqual({
        action,
        resource: '*',
        effect: 'allow',
      });
    }
    for (const action of [
      'shell',
      'edit',
      'write',
      'apply_patch',
      'subagent',
      'execute',
    ]) {
      expect(rules).toContainEqual({
        action,
        resource: '*',
        effect: 'deny',
      });
    }
  });

  test('fixer and designer derive question deny rules (default flip)', () => {
    for (const name of ['fixer', 'designer'] as const) {
      const rules = deriveExactPermissionRules(
        maps.get(name) as AgentPermissionMap,
      );
      expect(rules).toContainEqual({
        action: 'question',
        resource: '*',
        effect: 'deny',
      });
    }
  });

  test('explorer row (incident): bridge applies the derived rules to the child session', async () => {
    const calls: RulesCall[] = [];
    const bridge = createPermissionRulesBridge(
      makeSession(async (input) => {
        calls.push(input as RulesCall);
        return {};
      }),
      {
        permissionForAgent: (agent) => maps.get(agent),
        pluginAgents: new Set(maps.keys()),
      },
    );

    await bridge.observeSessionCreated(
      makeChildCreatedEvent({ agent: 'explorer' }),
    );

    // Before the fix this was 0 calls ("no exact-match rules derivable")
    // and the child kept the parent's inherited session-scoped rules.
    expect(calls).toHaveLength(1);
    expect(calls[0].sessionID).toBe('ses_child_1');
    expect(calls[0].permissions.length).toBeGreaterThan(0);
    expect(rulesAreHostCanonical(calls[0].permissions)).toBe(true);
    expect(calls[0].permissions).toContainEqual({
      action: 'question',
      resource: '*',
      effect: 'deny',
    });
  });

  test('councillor row: applied rules include the read-class allows', async () => {
    const calls: RulesCall[] = [];
    const bridge = createPermissionRulesBridge(
      makeSession(async (input) => {
        calls.push(input as RulesCall);
        return {};
      }),
      {
        permissionForAgent: (agent) => maps.get(agent),
        pluginAgents: new Set(maps.keys()),
      },
    );

    await bridge.observeSessionCreated(
      makeChildCreatedEvent({ agent: 'councillor' }),
    );

    expect(calls).toHaveLength(1);
    expect(calls[0].permissions).toContainEqual({
      action: 'read',
      resource: '*',
      effect: 'allow',
    });
    expect(calls[0].permissions).toContainEqual({
      action: 'grep',
      resource: '*',
      effect: 'allow',
    });
  });

  test('council row: applied rules keep read allows and mutator/delegation denies', async () => {
    const calls: RulesCall[] = [];
    const bridge = createPermissionRulesBridge(
      makeSession(async (input) => {
        calls.push(input as RulesCall);
        return {};
      }),
      {
        permissionForAgent: (agent) => maps.get(agent),
        pluginAgents: new Set(maps.keys()),
      },
    );

    await bridge.observeSessionCreated(
      makeChildCreatedEvent({ agent: 'council' }),
    );

    expect(calls).toHaveLength(1);
    expect(calls[0].permissions).toContainEqual({
      action: 'read',
      resource: '*',
      effect: 'allow',
    });
    expect(calls[0].permissions).toContainEqual({
      action: 'edit',
      resource: '*',
      effect: 'deny',
    });
    expect(calls[0].permissions).toContainEqual({
      action: 'subagent',
      resource: '*',
      effect: 'deny',
    });
  });
});

describe('createPermissionRulesBridge', () => {
  beforeEach(() => {
    resetV2GenerationWarnings();
  });

  test('unknown session lookups let ordinary prompts continue but observed unknown children block', async () => {
    const ordinary = makeBridge();
    await expect(
      ordinary.ensurePromptPermission('ses_ordinary_root'),
    ).resolves.toBeUndefined();

    const marketplace = makeBridge({
      requireKnownIdentity: true,
    });
    await marketplace.observeEvent({
      type: 'session.created',
      data: { sessionID: 'ses_marketplace_child', parentID: 'ses_parent' },
    });
    await expect(
      marketplace.ensurePromptPermission('ses_marketplace_child'),
    ).rejects.toThrow('child session identity is unknown');

    await ordinary.dispose();
    await marketplace.dispose();
  });

  test('blocks an unobserved root prompt when marketplace policy is active and session lookup is unknown', async () => {
    const bridge = makeBridge({
      requireKnownIdentity: () => true,
      marketplaceAgentNames: () => new Set(['package-agent']),
    });

    await expect(
      bridge.ensurePromptPermission('ses_unobserved_marketplace_root'),
    ).rejects.toThrow('child session identity is unknown');
    await bridge.dispose();
  });

  test.each([
    ['marketplace finalizes before the child event', true],
    ['the child event precedes marketplace finalization', false],
  ])(
    'reads marketplace readiness live when %s',
    async (_order, finalizedBeforeChild) => {
      let finalized = finalizedBeforeChild;
      const marketplace = makeBridge({
        requireKnownIdentity: () => finalized,
      });
      if (!finalizedBeforeChild) {
        await marketplace.observeEvent({
          type: 'session.created',
          data: {
            sessionID: 'ses_deferred_marketplace_child',
            parentID: 'ses_parent',
            agent: 'unclassified-agent',
          },
        });
        await expect(
          marketplace.ensurePromptPermission('ses_deferred_marketplace_child'),
        ).resolves.toBeUndefined();
        finalized = true;
      } else {
        await marketplace.observeEvent({
          type: 'session.created',
          data: {
            sessionID: 'ses_deferred_marketplace_child',
            parentID: 'ses_parent',
            agent: 'unclassified-agent',
          },
        });
      }
      await expect(
        marketplace.ensurePromptPermission('ses_deferred_marketplace_child'),
      ).rejects.toThrow('child session identity is unknown');
      await marketplace.dispose();
    },
  );

  test('admits a child whose agent the host registered after the plugin snapshot (#1874)', async () => {
    const bridge = makeBridge({
      requireKnownIdentity: true,
      marketplaceAgentNames: () => new Set(['package-agent']),
      hostAgentNames: async () => new Set(['historian', 'package-agent']),
    });
    await bridge.observeEvent({
      type: 'session.created',
      data: {
        sessionID: 'ses_later_plugin_child',
        parentID: 'ses_parent',
        agent: 'historian',
      },
    });
    await expect(
      bridge.ensurePromptPermission('ses_later_plugin_child'),
    ).resolves.toBeUndefined();

    // A marketplace agent name never bypasses the ceiling via host listing.
    await bridge.observeEvent({
      type: 'session.created',
      data: {
        sessionID: 'ses_marketplace_host_child',
        parentID: 'ses_parent',
        agent: 'package-agent',
      },
    });
    await expect(
      bridge.ensurePromptPermission('ses_marketplace_host_child'),
    ).rejects.toThrow('child session identity is unknown');
    await bridge.dispose();
  });

  test('admits a foreign child identified by session lookup, not only by event (#1874)', async () => {
    const lookupSession = (agent: string): SessionOverrides => ({
      get: async () => ({
        data: { id: 'ses_cold_child', parentID: 'ses_parent', agent },
      }),
    });
    const admitted = makeBridge({
      session: lookupSession('historian'),
      requireKnownIdentity: true,
      hostAgentNames: async () => new Set(['historian']),
    });
    await expect(
      admitted.ensurePromptPermission('ses_cold_child'),
    ).resolves.toBeUndefined();
    await admitted.dispose();

    const unlisted = makeBridge({
      session: lookupSession('unlisted-agent'),
      requireKnownIdentity: true,
      hostAgentNames: async () => new Set(['historian']),
    });
    await expect(
      unlisted.ensurePromptPermission('ses_cold_child'),
    ).rejects.toThrow('child session identity is unknown');
    await unlisted.dispose();
  });

  test.each([
    {
      description: 'marketplace agent selection',
      event: {
        type: 'session.agent.selected',
        data: {
          sessionID: 'ses_host_admission_race',
          parentID: 'ses_parent',
          agent: 'package-agent',
        },
      },
    },
    {
      description: 'session deletion',
      event: {
        type: 'session.deleted',
        data: { sessionID: 'ses_host_admission_race' },
      },
    },
  ])(
    'rechecks observed identity after the host list await on $description (#1874)',
    async ({ event }) => {
      let resolveHostAgents!: (agents: ReadonlySet<string>) => void;
      const bridge = makeBridge({
        requireKnownIdentity: true,
        marketplaceAgentNames: () => new Set(['package-agent']),
        hostAgentNames: () =>
          new Promise((resolve) => {
            resolveHostAgents = resolve;
          }),
      });
      await bridge.observeEvent({
        type: 'session.created',
        data: {
          sessionID: 'ses_host_admission_race',
          parentID: 'ses_parent',
          agent: 'historian',
        },
      });

      const admission = bridge.ensurePromptPermission(
        'ses_host_admission_race',
      );
      await bridge.observeEvent(event);
      resolveHostAgents(new Set(['historian']));
      await expect(admission).rejects.toThrow(
        'child session identity is unknown',
      );
      await bridge.dispose();
    },
  );

  test('rejects admission if the bridge is disposed during the host list await (#1874)', async () => {
    let resolveHostAgents!: (agents: ReadonlySet<string>) => void;
    const bridge = makeBridge({
      requireKnownIdentity: true,
      hostAgentNames: () =>
        new Promise((resolve) => {
          resolveHostAgents = resolve;
        }),
    });
    await bridge.observeEvent({
      type: 'session.created',
      data: {
        sessionID: 'ses_host_admission_disposed',
        parentID: 'ses_parent',
        agent: 'historian',
      },
    });

    const admission = bridge.ensurePromptPermission(
      'ses_host_admission_disposed',
    );
    await bridge.dispose();
    resolveHostAgents(new Set(['historian']));
    await expect(admission).rejects.toThrow(
      'permission rules bridge is disposed',
    );
  });

  test('rechecks looked-up identity after the host list await (#1874)', async () => {
    let resolveHostAgents!: (agents: ReadonlySet<string>) => void;
    let hostListStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      hostListStarted = resolve;
    });
    const bridge = makeBridge({
      session: {
        get: async () => ({
          data: {
            id: 'ses_lookup_host_admission_race',
            parentID: 'ses_parent',
            agent: 'historian',
          },
        }),
      },
      requireKnownIdentity: true,
      marketplaceAgentNames: () => new Set(['package-agent']),
      hostAgentNames: () => {
        hostListStarted();
        return new Promise((resolve) => {
          resolveHostAgents = resolve;
        });
      },
    });

    const admission = bridge.ensurePromptPermission(
      'ses_lookup_host_admission_race',
    );
    await started;
    await bridge.observeEvent({
      type: 'session.agent.selected',
      data: {
        sessionID: 'ses_lookup_host_admission_race',
        parentID: 'ses_parent',
        agent: 'package-agent',
      },
    });
    resolveHostAgents(new Set(['historian']));
    await expect(admission).rejects.toThrow(
      'child session identity is unknown',
    );
    await bridge.dispose();
  });

  test('blocks direct root marketplace agents without replacing root permissions', async () => {
    const calls: RulesCall[] = [];
    const bridge = makeBridge({
      session: makeSession(async (input) => {
        calls.push(input as RulesCall);
        return {};
      }),
      pluginAgents: new Set(['probe', 'package-agent']),
      requireKnownIdentity: () => true,
      marketplaceAgentNames: () => new Set(['package-agent', 'PackageAlias']),
    });
    await bridge.observeEvent({
      type: 'session.created',
      data: { sessionID: 'ses_root_package', agent: 'package-agent' },
    });

    await expect(
      bridge.ensurePromptPermission('ses_root_package'),
    ).rejects.toThrow('direct root marketplace agent');
    expect(calls).toEqual([]);
    await bridge.dispose();
  });

  test('resolves root identities without an agent before admitting marketplace prompts', async () => {
    let lookupCount = 0;
    const bridge = makeBridge({
      session: {
        get: async () => {
          lookupCount += 1;
          return {
            data: {
              sessionID: 'ses_root_without_agent',
              agent: 'host-orchestrator',
            },
          };
        },
      },
      requireKnownIdentity: () => true,
      marketplaceAgentNames: () => new Set(['package-agent']),
      knownAgentNames: () => new Set(['host-orchestrator']),
      pluginAgents: new Set(['probe']),
    });
    await bridge.observeEvent({
      type: 'session.created',
      data: { sessionID: 'ses_root_without_agent' },
    });

    await expect(
      bridge.ensurePromptPermission('ses_root_without_agent'),
    ).resolves.toBeUndefined();
    expect(lookupCount).toBe(1);
    await bridge.dispose();
  });

  test('admits a known foreign root from the created event without a session lookup', async () => {
    let lookupCount = 0;
    const bridge = makeBridge({
      session: {
        get: async () => {
          lookupCount += 1;
          throw new Error('session lookup must not run');
        },
      },
      requireKnownIdentity: () => true,
      marketplaceAgentNames: () => new Set(['package-agent']),
    });
    await bridge.observeEvent({
      type: 'session.created',
      data: {
        sessionID: 'ses_permission_reviewer',
        agent: 'permission-reviewer',
      },
    });

    await expect(
      bridge.ensurePromptPermission('ses_permission_reviewer'),
    ).resolves.toBeUndefined();
    expect(lookupCount).toBe(0);
    await bridge.dispose();
  });

  test('admits a known foreign root when the first prompt races ahead of session.created', async () => {
    let lookupCount = 0;
    let resolveLookup!: (value: {
      data: { sessionID: string; agent: string };
    }) => void;
    const bridge = makeBridge({
      session: {
        get: () => {
          lookupCount += 1;
          return new Promise((resolve) => {
            resolveLookup = resolve;
          });
        },
      },
      requireKnownIdentity: () => true,
      marketplaceAgentNames: () => new Set(['package-agent']),
    });

    // The prompt hook runs before the asynchronous event pump has observed
    // session.created. It must await the deterministic lookup before it
    // admits the prompt; there is no sleep or retry.
    let settled = false;
    const pending = bridge
      .ensurePromptPermission('ses_permission_reviewer_race')
      .then(() => {
        settled = true;
      });
    await Promise.resolve();
    expect(lookupCount).toBe(1);
    expect(settled).toBe(false);

    resolveLookup({
      data: {
        sessionID: 'ses_permission_reviewer_race',
        agent: 'permission-reviewer',
      },
    });
    await expect(pending).resolves.toBeUndefined();
    expect(settled).toBe(true);

    // A late created event must reuse the cached identity, not re-query.
    await bridge.observeEvent({
      type: 'session.created',
      data: {
        sessionID: 'ses_permission_reviewer_race',
        agent: 'permission-reviewer',
      },
    });
    await expect(
      bridge.ensurePromptPermission('ses_permission_reviewer_race'),
    ).resolves.toBeUndefined();
    expect(lookupCount).toBe(1);
    await bridge.dispose();
  });

  test('uses the created event when it arrives during the first-prompt lookup', async () => {
    let lookupCount = 0;
    let resolveLookup!: (value: {
      data: { sessionID: string; agent: string };
    }) => void;
    const bridge = makeBridge({
      session: {
        get: () => {
          lookupCount += 1;
          return new Promise((resolve) => {
            resolveLookup = resolve;
          });
        },
      },
      requireKnownIdentity: () => true,
      marketplaceAgentNames: () => new Set(['package-agent']),
    });

    const pending = bridge.ensurePromptPermission(
      'ses_permission_reviewer_overlap',
    );
    await Promise.resolve();
    expect(lookupCount).toBe(1);

    await bridge.observeEvent({
      type: 'session.created',
      data: {
        sessionID: 'ses_permission_reviewer_overlap',
        agent: 'permission-reviewer',
      },
    });
    resolveLookup({
      data: {
        sessionID: 'ses_permission_reviewer_overlap',
        agent: 'permission-reviewer',
      },
    });
    await expect(pending).resolves.toBeUndefined();
    expect(lookupCount).toBe(1);

    await expect(
      bridge.ensurePromptPermission('ses_permission_reviewer_overlap'),
    ).resolves.toBeUndefined();
    expect(lookupCount).toBe(1);
    await bridge.dispose();
  });

  test('fails closed for a root without an agent when session lookup is unknown', async () => {
    const bridge = makeBridge({
      requireKnownIdentity: () => true,
      marketplaceAgentNames: () => new Set(['package-agent']),
    });
    await bridge.observeEvent({
      type: 'session.created',
      data: { sessionID: 'ses_root_without_agent' },
    });

    await expect(
      bridge.ensurePromptPermission('ses_root_without_agent'),
    ).rejects.toThrow('child session identity is unknown');
    await bridge.dispose();
  });

  test('does not latch the default or admit a root after native execution selects a Marketplace agent', async () => {
    let lookupCount = 0;
    let defaultAgent = 'build';
    const bridge = makeBridge({
      session: {
        get: async ({ sessionID }: { sessionID: string }) => {
          lookupCount += 1;
          // Host session record present, no parentID and no agent field
          return {
            data: {
              id: sessionID,
              directory: '/tmp/project',
            },
          };
        },
      },
      requireKnownIdentity: () => true,
      marketplaceAgentNames: () => new Set(['package-agent']),
      knownAgentNames: () =>
        new Set(['orchestrator', 'probe', 'package-agent']),
      pluginAgents: new Set(['orchestrator', 'probe', 'package-agent']),
      defaultAgent: () => defaultAgent,
    });

    await expect(
      bridge.ensurePromptPermission('ses_cli_run_default_agent'),
    ).resolves.toBeUndefined();
    await expect(
      bridge.verifyRequestAgent('ses_cli_run_default_agent', 'package-agent'),
    ).rejects.toThrow('direct root marketplace agent');
    defaultAgent = 'package-agent';
    await expect(
      bridge.ensurePromptPermission('ses_cli_run_default_agent'),
    ).rejects.toThrow('direct root marketplace agent');
    expect(lookupCount).toBe(1);
    await bridge.dispose();
  });

  test('denies an agentless stored root session when its resolved default agent is a marketplace agent (#1661)', async () => {
    const bridge = makeBridge({
      session: {
        get: async ({ sessionID }: { sessionID: string }) => ({
          data: {
            id: sessionID,
            directory: '/tmp/project',
          },
        }),
      },
      requireKnownIdentity: () => true,
      marketplaceAgentNames: () => new Set(['package-agent']),
      knownAgentNames: () => new Set(['orchestrator', 'package-agent']),
      pluginAgents: new Set(['orchestrator', 'package-agent']),
      defaultAgent: () => 'package-agent',
    });

    await expect(
      bridge.ensurePromptPermission('ses_cli_run_marketplace_default'),
    ).rejects.toThrow(
      "direct root marketplace agent 'package-agent' cannot be admitted",
    );
    await bridge.dispose();
  });

  test('admits identified foreign-agent children without replacing their rules', async () => {
    const updates: RulesCall[] = [];
    const bridge = makeBridge({
      session: makeSession(async (input) => {
        updates.push(input as RulesCall);
        return {};
      }),
      pluginAgents: new Set(['probe']),
      requireKnownIdentity: () => true,
      knownAgentNames: () => new Set(['host-foreign-agent']),
    });
    await bridge.observeEvent(
      makeChildCreatedEvent({ agent: 'host-foreign-agent' }),
    );

    await expect(
      bridge.ensurePromptPermission('ses_child_1'),
    ).resolves.toBeUndefined();
    expect(updates).toEqual([]);
    await bridge.dispose();
  });

  test('(a) applies exact-match rules on a plugin-managed child session', async () => {
    const calls: RulesCall[] = [];
    const bridge = makeBridge({
      session: makeSession(async (input) => {
        calls.push(input as RulesCall);
        return {};
      }),
    });

    await bridge.observeSessionCreated(makeChildCreatedEvent({}));

    expect(calls).toEqual([
      { sessionID: 'ses_child_1', permissions: EXACT_RULES },
    ]);
  });

  test('(a-legacy) reads the legacy `properties` payload spelling', async () => {
    const calls: RulesCall[] = [];
    const bridge = makeBridge({
      session: makeSession(async (input) => {
        calls.push(input as RulesCall);
        return {};
      }),
    });

    await bridge.observeSessionCreated(makeChildCreatedEvent({}, 'properties'));

    expect(calls).toHaveLength(1);
    expect(calls[0].sessionID).toBe('ses_child_1');
  });

  test('(c) duplicate session.created for the same sessionID applies once', async () => {
    const calls: RulesCall[] = [];
    const bridge = makeBridge({
      session: makeSession(async (input) => {
        calls.push(input as RulesCall);
        return {};
      }),
    });

    const event = makeChildCreatedEvent({});
    await bridge.observeSessionCreated(event);
    await bridge.observeSessionCreated(event);
    await bridge.observeSessionCreated(makeChildCreatedEvent({}, 'properties'));

    expect(calls).toHaveLength(1);
  });

  test('(d) emitted rules are host-canonical (whole-tool * resource, no pattern wildcards)', async () => {
    const calls: RulesCall[] = [];
    const bridge = makeBridge({
      session: makeSession(async (input) => {
        calls.push(input as RulesCall);
        return {};
      }),
    });

    await bridge.observeSessionCreated(makeChildCreatedEvent({}));

    expect(calls).toHaveLength(1);
    expect(calls[0].permissions).toHaveLength(EXACT_RULES.length);
    for (const rule of calls[0].permissions) {
      expect(rule.action).not.toMatch(/[*?]/);
      expect(rule.resource === '*' || !rule.resource.match(/[*?]/)).toBe(true);
      expect(['allow', 'deny', 'ask']).toContain(rule.effect);
    }
  });

  test('(e) a throwing update() is absorbed, never thrown into the pump', async () => {
    const bridge = makeBridge({
      session: makeSession(async () => {
        throw new Error('host rejected the ruleset');
      }),
    });

    await expect(
      bridge.observeSessionCreated(makeChildCreatedEvent({})),
    ).resolves.toBeUndefined();
    // Every retry attempt stays fail-soft; the retry itself is covered
    // by (e-retry).
    await expect(
      bridge.observeSessionCreated(makeChildCreatedEvent({})),
    ).resolves.toBeUndefined();
  });

  test('(e-retry) a failed application is retried by a duplicate session.created', async () => {
    // Regression (review on #1194): the applied marker used to be set
    // before the host call, so a rejected update() permanently stranded
    // the child on inherited session rules. Completion must latch only
    // on success; failure releases the slot for the next event.
    let attempts = 0;
    const calls: RulesCall[] = [];
    const bridge = makeBridge({
      session: makeSession(async (input) => {
        attempts += 1;
        if (attempts === 1) throw new Error('transient host failure');
        calls.push(input as RulesCall);
        return {};
      }),
    });

    await expect(
      bridge.observeSessionCreated(makeChildCreatedEvent({})),
    ).resolves.toBeUndefined();
    expect(attempts).toBe(1);

    // A duplicate event retries the failed application and succeeds.
    await bridge.observeSessionCreated(makeChildCreatedEvent({}));
    expect(attempts).toBe(2);
    expect(calls).toHaveLength(1);

    // Success latches: further duplicates do not re-apply.
    await bridge.observeSessionCreated(makeChildCreatedEvent({}));
    expect(attempts).toBe(2);
  });

  test('prompt-side application shares the in-flight update and surfaces failure', async () => {
    let finishUpdate!: () => void;
    const bridge = makeBridge({
      session: makeSession(
        () =>
          new Promise((resolve) => {
            finishUpdate = () => resolve({});
          }),
      ),
    });
    const eventApply = bridge.observeEvent(makeChildCreatedEvent({}));
    let promptDone = false;
    const promptApply = bridge
      .ensurePromptPermission('ses_child_1')
      .then(() => {
        promptDone = true;
      });
    await Promise.resolve();
    expect(promptDone).toBe(false);
    finishUpdate();
    await Promise.all([eventApply, promptApply]);
    expect(promptDone).toBe(true);

    const failed = makeBridge({
      session: makeSession(async () => {
        throw new Error('update failed');
      }),
    });
    await failed.observeEvent(makeChildCreatedEvent({}));
    await expect(failed.ensurePromptPermission('ses_child_1')).rejects.toThrow(
      'update failed',
    );
  });

  test('session.created observation remains pending until its rules update completes', async () => {
    let finishUpdate!: () => void;
    const bridge = makeBridge({
      session: makeSession(
        () =>
          new Promise((resolve) => {
            finishUpdate = () => resolve({});
          }),
      ),
    });
    let downstreamCanContinue = false;
    const dispatch = bridge
      .observeSessionCreated(makeChildCreatedEvent({}))
      .then(() => {
        downstreamCanContinue = true;
      });

    await Promise.resolve();
    expect(downstreamCanContinue).toBe(false);
    finishUpdate();
    await dispatch;
    expect(downstreamCanContinue).toBe(true);
  });

  test('unrelated session events do not stale an outstanding identity lookup', async () => {
    let resolveLookup!: (value: unknown) => void;
    const calls: RulesCall[] = [];
    const getCalls: string[] = [];
    const bridge = makeBridge({
      session: {
        get: async ({ sessionID }: { sessionID: string }) => {
          getCalls.push(sessionID);
          return await new Promise((resolve) => {
            resolveLookup = resolve;
          });
        },
        update: async (input) => {
          calls.push(input as RulesCall);
          return {};
        },
      },
    });

    const admission = bridge.ensurePromptPermission('ses_lookup_a');
    await Promise.resolve();
    expect(getCalls).toEqual(['ses_lookup_a']);
    await bridge.observeEvent({
      type: 'session.created',
      data: {
        sessionID: 'ses_unrelated_b',
        parentID: 'ses_parent',
        agent: 'probe',
      },
    });
    resolveLookup({
      data: { parentID: 'ses_parent', agent: 'probe' },
    });
    await admission;

    expect(calls.map(({ sessionID }) => sessionID)).toEqual([
      'ses_unrelated_b',
      'ses_lookup_a',
    ]);
    await bridge.dispose();
  });

  test.each([
    {
      description: 'changed creation',
      event: {
        type: 'session.created',
        data: {
          sessionID: 'ses_lookup_a',
          parentID: 'ses_parent',
          agent: 'host-agent',
        },
      },
    },
    {
      description: 'agent selection',
      event: {
        type: 'session.agent.selected',
        data: {
          sessionID: 'ses_lookup_a',
          parentID: 'ses_parent',
          agent: 'host-agent',
        },
      },
    },
    {
      description: 'deletion',
      event: {
        type: 'session.deleted',
        data: { sessionID: 'ses_lookup_a' },
      },
    },
  ])(
    'a stale identity lookup cannot overwrite a later $description event',
    async ({ event }) => {
      let resolveLookup!: (value: unknown) => void;
      const calls: RulesCall[] = [];
      const bridge = makeBridge({
        session: {
          get: async () =>
            await new Promise((resolve) => {
              resolveLookup = resolve;
            }),
          update: async (input) => {
            calls.push(input as RulesCall);
            return {};
          },
        },
      });

      const admission = bridge.ensurePromptPermission('ses_lookup_a');
      await Promise.resolve();
      await bridge.observeEvent(event);
      resolveLookup({
        data: { parentID: 'ses_parent', agent: 'probe' },
      });
      await admission;

      expect(calls).toHaveLength(0);
      await bridge.dispose();
    },
  );

  test('duplicate creation events share one in-flight permission update', async () => {
    let finishUpdate!: () => void;
    const calls: RulesCall[] = [];
    const bridge = makeBridge({
      session: makeSession(async (input) => {
        calls.push(input as RulesCall);
        await new Promise<void>((resolve) => {
          finishUpdate = resolve;
        });
        return {};
      }),
    });
    const first = bridge.observeEvent(makeChildCreatedEvent({}));
    await Promise.resolve();
    const duplicate = bridge.observeEvent(makeChildCreatedEvent({}));
    await Promise.resolve();

    expect(calls).toHaveLength(1);
    finishUpdate();
    await Promise.all([first, duplicate]);
    expect(calls).toHaveLength(1);
    await bridge.dispose();
  });

  test('dispose prevents any later permission writes', async () => {
    const calls: RulesCall[] = [];
    const bridge = makeBridge({
      session: makeSession(async (input) => {
        calls.push(input as RulesCall);
        return {};
      }),
    });
    await bridge.dispose();
    await bridge.observeSessionCreated(makeChildCreatedEvent({}));
    await expect(bridge.ensurePromptPermission('ses_child_1')).rejects.toThrow(
      'disposed',
    );
    expect(calls).toHaveLength(0);
  });

  test('malformed events resolve without throwing (fail-soft)', async () => {
    const bridge = makeBridge({
      session: makeSession(async () => {
        throw new Error('must not be called');
      }),
    });
    await expect(
      bridge.observeSessionCreated(undefined as never),
    ).resolves.toBeUndefined();
    await expect(
      bridge.observeSessionCreated({ type: 'session.created' }),
    ).resolves.toBeUndefined();
    await expect(
      bridge.observeSessionCreated({
        type: 'session.execution.started',
        data: { sessionID: 'ses_child_1' },
      }),
    ).resolves.toBeUndefined();
  });

  test('root sessions (no parentID) are never touched', async () => {
    const calls: RulesCall[] = [];
    const bridge = makeBridge({
      session: makeSession(async (input) => {
        calls.push(input as RulesCall);
        return {};
      }),
    });

    await bridge.observeSessionCreated(
      makeChildCreatedEvent({ parentID: undefined }),
    );

    // session.update `permissions` REPLACES the session-scoped list — a
    // root session must never receive a ruleset.
    expect(calls).toHaveLength(0);
  });

  test('child sessions of foreign agents are never touched', async () => {
    const calls: RulesCall[] = [];
    const bridge = makeBridge({
      session: makeSession(async (input) => {
        calls.push(input as RulesCall);
        return {};
      }),
      pluginAgents: new Set(['probe']),
    });

    // agent 'build' is a host/user agent, not plugin-defined
    await bridge.observeSessionCreated(
      makeChildCreatedEvent({ agent: 'build' }),
    );
    // no agent on the event at all — attribution impossible, skip
    await bridge.observeSessionCreated(
      makeChildCreatedEvent({ agent: undefined }),
    );

    expect(calls).toHaveLength(0);
  });

  test('an empty exact-match derivation skips the host call', async () => {
    const calls: RulesCall[] = [];
    const bridge = makeBridge({
      session: makeSession(async (input) => {
        calls.push(input as RulesCall);
        return {};
      }),
      // Wildcard-only shapes are the genuinely underivable case: the
      // catch-all key needs a wildcard on both axes and the MCP-style
      // suffixed key carries one in the action.
      policy: { '*': 'deny', 'github_*': 'allow' },
    });

    await bridge.observeSessionCreated(makeChildCreatedEvent({}));
    await bridge.observeSessionCreated(makeChildCreatedEvent({}));

    expect(calls).toHaveLength(0);
  });

  test('an explicitly compiled empty policy does not replace session permissions', async () => {
    const calls: RulesCall[] = [];
    const bridge = makeBridge({
      session: makeSession(async (input) => {
        calls.push(input as RulesCall);
        return {};
      }),
      policy: [],
    });

    await bridge.observeSessionCreated(makeChildCreatedEvent({}));

    expect(calls).toHaveLength(0);
  });

  test('an unavailable policy fails without latching the child as applied', async () => {
    const calls: RulesCall[] = [];
    const bridge = makeBridge({
      session: makeSession(async (input) => {
        calls.push(input as RulesCall);
        return {};
      }),
      policy: undefined,
    });

    await bridge.observeEvent(
      makeChildCreatedEvent({ sessionID: 'ses_child_missing_policy' }),
    );
    await expect(
      bridge.ensurePromptPermission('ses_child_missing_policy'),
    ).rejects.toThrow('permission policy unavailable');
    await bridge.observeSessionCreated(
      makeChildCreatedEvent({ sessionID: 'ses_child_missing_policy' }),
    );
    expect(calls).toHaveLength(0);
  });

  test('dispose awaits held update and rejects an admission crossing cleanup', async () => {
    let finishUpdate!: () => void;
    const calls: RulesCall[] = [];
    const bridge = makeBridge({
      session: makeSession((input) => {
        calls.push(input as RulesCall);
        return new Promise((resolve) => {
          finishUpdate = () => resolve({});
        });
      }),
    });
    const eventApply = bridge.observeEvent(
      makeChildCreatedEvent({ sessionID: 'ses_child_held' }),
    );
    const admission = bridge.ensurePromptPermission('ses_child_held');
    let admissionSucceeded = false;
    const observedAdmission = admission.then(
      () => {
        admissionSucceeded = true;
      },
      () => {
        // The strict admission promise below is asserted separately; observe
        // its rejection here too so the lifecycle test has no stray rejection.
      },
    );
    await Promise.resolve();

    let disposalFinished = false;
    const disposal = bridge.dispose().then(() => {
      disposalFinished = true;
    });
    await Promise.resolve();
    expect(disposalFinished).toBe(false);
    expect(admissionSucceeded).toBe(false);

    finishUpdate();
    await expect(admission).rejects.toThrow('barrier expired');
    await eventApply;
    await Promise.all([observedAdmission, disposal]);
    expect(disposalFinished).toBe(true);
    expect(admissionSucceeded).toBe(false);
    expect(calls).toHaveLength(1);
    await bridge.dispose();
    expect(calls).toHaveLength(1);
  });
});

describe('createV2Setup permission rules wiring', () => {
  let originalEnv: typeof process.env;
  let fixtureRoot: string;

  beforeEach(async () => {
    originalEnv = { ...process.env };
    fixtureRoot = await mkdtemp(path.join(tmpdir(), 'omo-v2-perm-rules-'));
    const configDir = path.join(fixtureRoot, 'config');
    await Bun.write(
      path.join(configDir, 'oh-my-opencode-slim.json'),
      // Minimal hermetic fixture (mirrors setup-compaction.test.ts) plus
      // one exact-match task-policy entry on a default agent, so the
      // wiring test has a derivable rule waiting for the child event.
      JSON.stringify({
        companion: { enabled: false },
        // Isolate the permission bridge from preset-routing admissions, which
        // also perform native session lookups during prompts.
        sessionPresetRouting: false,
        agents: {
          explorer: {
            permission: {
              // Nested pattern maps are schema-valid on bash (the
              // whole-tool keys like webfetch take plain actions only).
              bash: { 'git push': 'ask' },
            },
          },
        },
      }),
    );
    process.env.OPENCODE_CONFIG_DIR = configDir;
    process.env.XDG_CONFIG_HOME = path.join(fixtureRoot, 'xdg-config');
    process.env.XDG_DATA_HOME = path.join(fixtureRoot, 'xdg-data');
    process.env.XDG_CACHE_HOME = path.join(fixtureRoot, 'xdg-cache');
    process.env.OPENCODE_LOG_DIR = path.join(fixtureRoot, 'logs');
    delete process.env.OH_MY_OPENCODE_SLIM_DISABLE;
    resetV2GenerationWarnings();
  });

  afterEach(async () => {
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
    await rm(fixtureRoot, { recursive: true, force: true });
  });

  test.each([
    {},
    { abortRegistrationFailure: true },
    { neverSettleUpdate: true },
  ])(
    'setup prompt barrier native lifecycle %#',
    async ({ abortRegistrationFailure = false, neverSettleUpdate = false }) => {
      const calls: RulesCall[] = [];
      const projectDir = path.join(fixtureRoot, 'project');
      let transformAgents!: (draft: unknown) => void;
      const nativeAgents: Array<Record<string, unknown>> = [
        {
          id: 'explorer',
          permissions: [
            { action: 'read', resource: 'src/**', effect: 'deny' },
            { action: 'read', resource: 'src/public.ts', effect: 'allow' },
          ],
        },
      ];
      let transformsApplied = false;
      let publishEvent!: (
        event: Record<string, unknown>,
        onProcessed?: () => void,
      ) => void;
      let promptHandler:
        | ((event: V2SessionPromptEvent) => Promise<void>)
        | undefined;
      let holdRulesUpdate = false;
      let heldUpdatePending = false;
      let finishRulesUpdate!: (error?: Error) => void;
      const failedUpdateSessions = new Set<string>();
      const failedLookupSessions = new Set<string>();
      const getCalls: string[] = [];
      let pendingLookupSessionID: string | undefined;
      let rejectPendingLookup!: (error: Error) => void;
      let registrationDisposals = 0;
      let cleanedUp = false;
      const eventQueue: Array<{
        event: Record<string, unknown>;
        onProcessed?: () => void;
      }> = [];
      let acknowledgePreviousEvent: (() => void) | undefined;
      let wakeEvent: (() => void) | undefined;
      let eventStreamStopped = false;
      const requiredRegistrationError = new Error(
        'required context registration failed',
      );
      const stored = new Map<string, unknown>();
      const ctx = {
        app: { name: 'opencode', version: 'v2-perm-rules-test' },
        options: {},
        rpc: { register: async () => ({ dispose: () => {} }) },
        storage: {
          get: async (key: string) => stored.get(key),
          set: async (key: string, value: unknown) => {
            stored.set(key, value);
          },
          remove: async (key: string) => {
            stored.delete(key);
          },
          scan: async () => ({ entries: [] }),
        },
        location: {
          directory: projectDir,
          project: {
            id: 'proj_perm_rules',
            directory: projectDir,
            canonical: projectDir,
          },
        },
        model: { list: async () => ({ data: [] }) },
        skill: {
          list: async () => [],
          transform: async (cb: (draft: unknown) => void) => {
            cb({ add: () => {}, update: () => {}, remove: () => {} });
            return { dispose: () => {} };
          },
        },
        permission: {
          list: async () => [],
          get: async ({
            sessionID,
            requestID,
          }: {
            sessionID: string;
            requestID: string;
          }) => ({
            id: requestID,
            sessionID,
            action: 'read',
            resources: [],
          }),
          reply: async () => ({}),
          assert: async () => {},
        },
        agent: {
          transform: async (cb: (draft: unknown) => void) => {
            transformAgents = cb;
            return {
              dispose: () => {
                registrationDisposals += 1;
              },
            };
          },
          reload: async () => ({}),
          list: async () => {
            return nativeAgents;
          },
        },
        tool: {
          transform: async (cb: (draft: unknown) => void) => {
            cb({ add: () => {}, update: () => {}, get: () => undefined });
            return { dispose: () => {} };
          },
          hook: async () => ({ dispose: () => {} }),
        },
        command: {
          transform: async (cb: (draft: unknown) => void) => {
            cb({ add: () => {} });
            return { dispose: () => {} };
          },
          list: async () => [],
        },
        mcp: {
          transform: async (callback: (draft: unknown) => void) => {
            callback({
              list: () => [],
              get: () => undefined,
              set: () => {},
              update: () => {},
              remove: () => {},
            });
            return { dispose: () => {} };
          },
          reload: async () => {},
        },
        session: {
          hook: async (name: string, callback: unknown) => {
            if (name === 'context' && abortRegistrationFailure) {
              throw requiredRegistrationError;
            }
            if (name === 'prompt') {
              promptHandler = callback as typeof promptHandler;
            }
            return {
              dispose: () => {
                if (name === 'prompt' && abortRegistrationFailure) {
                  return new Promise<void>(() => {});
                }
                registrationDisposals += 1;
              },
            };
          },
          get: async ({ sessionID }: { sessionID: string }) => ({
            data: await (async () => {
              getCalls.push(sessionID);
              if (sessionID === pendingLookupSessionID) {
                return await new Promise<never>((_resolve, reject) => {
                  rejectPendingLookup = reject;
                });
              }
              if (failedLookupSessions.has(sessionID)) {
                throw new Error('session lookup failed');
              }
              return sessionID === 'ses_probe_root'
                ? { agent: 'orchestrator' }
                : sessionID === 'ses_probe_foreign'
                  ? { parentID: 'ses_parent', agent: 'host-agent' }
                  : { parentID: 'ses_parent', agent: 'explorer' };
            })(),
          }),
          wait: async () => {},
          list: async () => ({ data: [], cursor: {} }),
          interrupt: async () => ({}),
          update: async (input: RulesCall) => {
            calls.push(input);
            if (failedUpdateSessions.has(input.sessionID)) {
              throw new Error('held permission update failed');
            }
            if (neverSettleUpdate && input.sessionID === 'ses_probe_child') {
              await new Promise<void>((resolve) => {
                finishRulesUpdate = () => resolve();
              });
            }
            if (holdRulesUpdate && !neverSettleUpdate) {
              heldUpdatePending = true;
              await new Promise<void>((resolve, reject) => {
                finishRulesUpdate = (error) =>
                  error ? reject(error) : resolve();
              });
              heldUpdatePending = false;
            }
            return {};
          },
          switchModel: async () => ({}),
          context: async () => [],
          prompt: async () => ({}),
          synthetic: async () => ({}),
          switchAgent: async () => ({}),
        },
        event: {
          subscribe: () => ({
            [Symbol.asyncIterator]: () => ({
              next: async (): Promise<
                IteratorResult<Record<string, unknown>>
              > => {
                // The pump requests the next event only after it has finished
                // dispatching the previous one through every consumer.
                acknowledgePreviousEvent?.();
                acknowledgePreviousEvent = undefined;
                while (eventQueue.length === 0 && !eventStreamStopped) {
                  await new Promise<void>((resolve) => {
                    wakeEvent = resolve;
                  });
                }
                const queued = eventQueue.shift();
                acknowledgePreviousEvent = queued?.onProcessed;
                return queued
                  ? { value: queued.event, done: false }
                  : { value: undefined, done: true };
              },
              return: async () => {
                eventStreamStopped = true;
                wakeEvent?.();
                return { value: undefined, done: true } as IteratorResult<
                  Record<string, unknown>
                >;
              },
            }),
          }),
        },
      } as unknown as V2Context;
      publishEvent = (event, onProcessed) => {
        eventQueue.push({ event, onProcessed });
        wakeEvent?.();
        wakeEvent = undefined;
      };

      const setupPromise = createV2Setup()(ctx);
      if (abortRegistrationFailure) {
        const startedAt = Date.now();
        await expect(setupPromise).rejects.toBe(requiredRegistrationError);
        expect(Date.now() - startedAt).toBeLessThan(6_000);
        return;
      }
      const cleanup = await setupPromise;

      try {
        // Simulate the host's batch flush after setup returned.
        transformsApplied = true;
        transformAgents({
          list: () => nativeAgents,
          get: () => undefined,
          default: () => {},
          // Like the host, finalized agent reads reflect plugin registration.
          update: (
            id: string,
            mutate: (agent: Record<string, unknown>) => void,
          ) => {
            let agent = nativeAgents.find((entry) => entry.id === id);
            if (!agent) {
              agent = { id };
              nativeAgents.push(agent);
            }
            mutate(agent);
          },
          remove: () => {},
        });
        expect(transformsApplied).toBe(true);
        expect(promptHandler).toBeDefined();
        const prompt = promptHandler as NonNullable<typeof promptHandler>;
        holdRulesUpdate = true;
        if (!neverSettleUpdate) {
          pendingLookupSessionID = 'ses_probe_child';
        }
        let admissionFinished = false;
        let admissionError: unknown;
        const admission = prompt({
          sessionID: 'ses_probe_child',
          messageID: 'msg_before_creation',
          prompt: { text: 'prompt before child creation' },
        }).then(
          () => {
            admissionFinished = true;
          },
          (error: unknown) => {
            admissionError = error;
          },
        );
        await Promise.resolve();
        expect(getCalls).toContain('ses_probe_child');
        publishEvent({
          type: 'session.created',
          data: {
            sessionID: 'ses_probe_child',
            parentID: 'ses_probe_parent',
            agent: 'explorer',
          },
        });
        // The pump dispatches asynchronously; poll briefly for the apply.
        const deadline = Date.now() + 10_000;
        while (calls.length === 0 && Date.now() < deadline) {
          await Bun.sleep(25);
        }
        if (neverSettleUpdate) {
          expect(calls).toHaveLength(1);
          await admission;
          expect(String(admissionError)).toContain('timed out');
          publishEvent({
            type: 'session.created',
            data: {
              sessionID: 'ses_probe_next',
              parentID: 'ses_probe_parent',
              agent: 'explorer',
            },
          });
          const nextEventDeadline = Date.now() + 2_000;
          while (calls.length < 2 && Date.now() < nextEventDeadline) {
            await Bun.sleep(10);
          }
          expect(calls.map(({ sessionID }) => sessionID)).toEqual([
            'ses_probe_child',
            'ses_probe_next',
          ]);
          finishRulesUpdate();
          await cleanup();
          cleanedUp = true;
          expect(registrationDisposals).toBeGreaterThan(0);
          await Bun.sleep(0);
          expect(calls).toHaveLength(2);
          await expect(
            (promptHandler as NonNullable<typeof promptHandler>)({
              sessionID: 'ses_probe_late',
              messageID: 'msg_late',
              prompt: { text: 'late prompt' },
            }),
          ).rejects.toThrow('disposed');
          expect(calls).toHaveLength(2);
          return;
        }
        if (!neverSettleUpdate) {
          expect(calls).toHaveLength(1);
          expect(heldUpdatePending).toBe(true);
          rejectPendingLookup(new Error('creation beat identity lookup'));
          pendingLookupSessionID = undefined;
          await Promise.resolve();
          expect(admissionFinished).toBe(false);
          let knownAdmissionFinished = false;
          const knownAdmission = prompt({
            sessionID: 'ses_probe_child',
            messageID: 'msg_probe_child',
            prompt: { text: 'first child input' },
          }).then(() => {
            knownAdmissionFinished = true;
          });
          await Promise.resolve();
          expect(knownAdmissionFinished).toBe(false);
          finishRulesUpdate();
          await Promise.all([admission, knownAdmission]);
          expect(admissionError).toBeUndefined();
          expect(knownAdmissionFinished).toBe(true);
          expect(admissionFinished).toBe(true);
          holdRulesUpdate = false;
        }

        // Positive root/foreign and managed identities skip session lookup.
        const beforeKnownUnmanagedEvents = calls.length;
        publishEvent({
          type: 'session.created',
          data: { sessionID: 'ses_probe_root', agent: 'orchestrator' },
        });
        publishEvent({
          type: 'session.created',
          data: {
            sessionID: 'ses_probe_foreign',
            parentID: 'ses_parent',
            agent: 'host-agent',
          },
        });
        publishEvent({
          type: 'session.created',
          data: {
            sessionID: 'ses_probe_barrier',
            parentID: 'ses_parent',
            agent: 'explorer',
          },
        });
        const unmanagedDeadline = Date.now() + 2_000;
        while (
          calls.length === beforeKnownUnmanagedEvents &&
          Date.now() < unmanagedDeadline
        ) {
          await Bun.sleep(10);
        }
        expect(calls.at(-1)?.sessionID).toBe('ses_probe_barrier');
        const getCallsAfterKnownManaged = getCalls.length;
        await prompt({
          sessionID: 'ses_probe_root',
          messageID: 'msg_root',
          prompt: { text: 'root prompt' },
        });
        await prompt({
          sessionID: 'ses_probe_foreign',
          messageID: 'msg_foreign',
          prompt: { text: 'foreign prompt' },
        });
        expect(getCalls).toHaveLength(getCallsAfterKnownManaged);

        // Unknown lookup failure degrades this admission, but a later child
        // creation still applies the native projection.
        failedLookupSessions.add('ses_probe_unknown');
        await (promptHandler as NonNullable<typeof promptHandler>)({
          sessionID: 'ses_probe_unknown',
          messageID: 'msg_unknown',
          prompt: { text: 'unknown identity prompt' },
        });
        expect(getCalls).toContain('ses_probe_unknown');
        const priorCalls = calls.length;
        publishEvent({
          type: 'session.created',
          data: {
            sessionID: 'ses_probe_unknown',
            parentID: 'ses_parent',
            agent: 'explorer',
          },
        });
        const unknownDeadline = Date.now() + 2_000;
        while (calls.length === priorCalls && Date.now() < unknownDeadline) {
          await Bun.sleep(10);
        }
        expect(calls).toHaveLength(priorCalls + 1);

        // A known managed identity never consults get, and a failed update
        // rejects prompt admission rather than reporting false success.
        failedUpdateSessions.add('ses_probe_failed');
        publishEvent({
          type: 'session.created',
          data: {
            sessionID: 'ses_probe_failed',
            parentID: 'ses_parent',
            agent: 'explorer',
          },
        });
        await Bun.sleep(10);
        const beforeFailedPromptLookupCount = getCalls.length;
        await expect(
          (promptHandler as NonNullable<typeof promptHandler>)({
            sessionID: 'ses_probe_failed',
            messageID: 'msg_failed',
            prompt: { text: 'must not proceed' },
          }),
        ).rejects.toThrow('held permission update failed');
        expect(getCalls).toHaveLength(beforeFailedPromptLookupCount);

        const updatesBeforeAgentSelection = calls.length;
        publishEvent({
          type: 'session.agent.selected',
          data: { sessionID: 'ses_probe_child', agent: 'host-agent' },
        });
        await Bun.sleep(10);
        const lookupsBeforeForeignPrompt = getCalls.length;
        await (promptHandler as NonNullable<typeof promptHandler>)({
          sessionID: 'ses_probe_child',
          messageID: 'msg_selected_foreign',
          prompt: { text: 'selected foreign agent' },
        });
        expect(getCalls).toHaveLength(lookupsBeforeForeignPrompt);
        expect(calls).toHaveLength(updatesBeforeAgentSelection);

        publishEvent({
          type: 'session.agent.selected',
          data: { sessionID: 'ses_probe_child', agent: 'explorer' },
        });
        const selectedDeadline = Date.now() + 2_000;
        while (
          calls.length === updatesBeforeAgentSelection &&
          Date.now() < selectedDeadline
        ) {
          await Bun.sleep(10);
        }
        expect(calls).toHaveLength(updatesBeforeAgentSelection + 1);
        const lookupsBeforeDeletedPrompt = getCalls.length;
        const deleted = Promise.withResolvers<void>();
        publishEvent(
          {
            type: 'session.deleted',
            data: { sessionID: 'ses_probe_child' },
          },
          deleted.resolve,
        );
        await deleted.promise;
        await (promptHandler as NonNullable<typeof promptHandler>)({
          sessionID: 'ses_probe_child',
          messageID: 'msg_after_delete',
          prompt: { text: 'after deletion' },
        });
        expect(getCalls.length).toBe(lookupsBeforeDeletedPrompt + 1);
        expect(calls[0].sessionID).toBe('ses_probe_child');
        // The fixture's exact-match entry made it through the derivation
        // (v1 `bash` maps to the v2 `shell` + `bash` actions).
        expect(calls[0].permissions).toContainEqual({
          action: 'shell',
          resource: 'git push',
          effect: 'ask',
        });
        expect(calls[0].permissions).toContainEqual({
          action: 'bash',
          resource: 'git push',
          effect: 'ask',
        });
        // Ordered native host rules survive compilation unchanged, including
        // the later exception: the read deny precedes the public.ts allow,
        // and no compiled read rule or ask rule follows (the deny ceiling
        // replays after them — see compileChildPermissions in
        // src/agents/registry.ts — but this fixture's explorer baseline
        // declares no read rules, so the exception is final).
        const compiledPermissions = calls[0].permissions;
        const narrowDenyIndex = compiledPermissions.findIndex(
          (rule) =>
            rule.action === 'read' &&
            rule.resource === 'src/**' &&
            rule.effect === 'deny',
        );
        const publicAllowIndex = compiledPermissions.findIndex(
          (rule) =>
            rule.action === 'read' &&
            rule.resource === 'src/public.ts' &&
            rule.effect === 'allow',
        );
        expect(narrowDenyIndex).toBeGreaterThanOrEqual(0);
        expect(publicAllowIndex).toBeGreaterThan(narrowDenyIndex);
        const afterAllow = compiledPermissions.slice(publicAllowIndex + 1);
        expect(afterAllow.some((rule) => rule.action === 'read')).toBe(false);
        expect(afterAllow.some((rule) => rule.effect === 'ask')).toBe(false);
        expect(
          afterAllow.some(
            (rule) => rule.action !== 'read' && rule.effect === 'deny',
          ),
        ).toBe(true);
        // Exception-level semantics: the public.ts allow survives the
        // ceiling, everything else read-scoped stays denied.
        const decideCompiled = (action: string, resource: string): string => {
          const match = compiledPermissions.findLast(
            (rule) =>
              (rule.action === '*' || rule.action === action) &&
              (rule.resource === '*' ||
                rule.resource === resource ||
                (rule.resource.endsWith('/**') &&
                  resource.startsWith(rule.resource.slice(0, -3)))),
          );
          return match?.effect ?? 'ask';
        };
        expect(decideCompiled('read', 'src/public.ts')).toBe('allow');
        expect(decideCompiled('read', 'src/other.ts')).toBe('deny');
        expect(
          calls[0].permissions.some(
            (rule) =>
              rule.action === 'shell' &&
              rule.resource === 'git push' &&
              rule.effect === 'ask',
          ),
        ).toBe(true);
      } finally {
        if (holdRulesUpdate) finishRulesUpdate();
        if (!cleanedUp) await cleanup();
      }
    },
    20_000,
  );

  test('derives only the exact observer allow from the task pattern', () => {
    // The '*' deny is skipped by the wildcard gate; it keeps living in the
    // static agent registration. Only the exact observer allow survives.
    expect(
      deriveExactPermissionRules({
        task: { '*': 'deny', observer: 'allow' },
      }),
    ).toEqual([{ action: 'subagent', resource: 'observer', effect: 'allow' }]);
  });
});
