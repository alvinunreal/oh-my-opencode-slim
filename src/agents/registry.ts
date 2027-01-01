import type { AgentConfig as SDKAgentConfig } from '@opencode-ai/sdk/v2';
import { getSkillPermissionsForAgent, setSkillPermission } from '../cli/skills';
import {
  AGENT_ALIASES,
  type AgentOverrideConfig,
  ALL_AGENT_NAMES,
  loadAgentPrompt,
} from '../config';
import { getAgentMcpList, parseList } from '../config/agent-mcps';
import { matchesListFilter, splitListFilter } from '../config/list-filter';
import { resolvePreset } from '../config/presets';
import type { HostConfigSnapshot, RuntimeConfig } from '../config/runtime';
import { hostLegacyAgent } from '../config/runtime';
import { applyOrchestratorModelConfig } from '../config/strip-orchestrator-model';
import { lookupWithAliases } from '../config/utils';
import type { MarketplaceActivationStore } from '../marketplace/activation';
import { MARKETPLACE_TOOL_NAMES } from '../marketplace/capabilities';
import { marketplaceConfigFingerprint } from '../marketplace/config-identity';
import { ambiguousMcpNamespaces } from '../marketplace/mcp-namespaces';
import type {
  MarketplaceAgentMetadata,
  MarketplaceRegistryImplementation,
} from '../marketplace/registry-runtime';
import type { MarketplaceDependencyRequirements } from '../marketplace/skills';
import { normalizeAgentName } from '../utils/agent-variant';
import { adaptPermissions, v1PermKeyToV2 } from '../v2/adapters';
import {
  compilePermissionPolicy,
  type PermissionCeilings,
} from '../v2/permissions';
import type { V2PermissionRule } from '../v2/types';
import { ensureCouncilCompactionException } from './council';
import {
  applyModelInheritanceToConfig,
  createAgents,
  getAgentConfigsFromDefinitions,
  resolveAgentInference,
} from './index';
import { type AgentDefinition, resolvePrompt } from './orchestrator';
import { TASK_OBSERVER_DISPATCH_ONLY } from './permissions';

export interface ResolvedAgentRegistry {
  readonly agentNames: readonly string[];
  readonly marketplaceAgentNames: readonly string[];
  readonly marketplacePackages: readonly MarketplaceLivePackage[];
  readonly marketplaceRequiredDependencies: readonly MarketplaceDependencyRequirements[];
  readonly identities: Readonly<Record<string, string>>;
  readonly modelCandidates: Readonly<
    Record<string, readonly { id: string; variant?: string }[]>
  >;
  /** Marketplace agents' pre-override manifest chains. Owner overrides
   *  rewrite `definition._modelArray`, so these are the only copy of the
   *  package's own chain — a refresh needs them when an override is
   *  removed while the package stays selected. */
  readonly marketplaceManifestChains: Readonly<
    Record<string, readonly { id: string; variant?: string }[]>
  >;
  /** Pure pre-owner inference only; never a resource/activation projection. */
  readonly marketplaceInferenceBase: Readonly<
    Record<
      string,
      {
        model?: string;
        variant?: string;
        temperature?: number;
        options?: Record<string, unknown>;
        inheritModelFrom?: 'session';
        modelFrom?: string;
      }
    >
  >;
  readonly effectiveStartupModels: Readonly<
    Record<string, { model?: string; variant?: string }>
  >;
  readonly tuiAgentModels: Readonly<Record<string, string>>;
  readonly tuiAgentVariants: Readonly<Record<string, string>>;
  readonly nativePolicies: Readonly<
    Record<string, ReturnType<typeof compilePermissionPolicy>>
  >;
  /** Intersect finalized host rules with Marketplace package capabilities.
   * Ordinary agents use the host rules unchanged. */
  compileChildPermissions(
    agent: string,
    rules: readonly V2PermissionRule[],
  ): readonly V2PermissionRule[];
  readonly mcpConfig: Readonly<Record<string, unknown>>;
  readonly managedMcpConfig: Readonly<Record<string, unknown>>;
  readonly finalAgentConfig: Readonly<Record<string, unknown>>;
  readonly managedAgentConfig: Readonly<Record<string, unknown>>;
  getSdkAgentProjection(): Record<string, SDKAgentConfig>;
}

export interface MarketplaceLivePackage {
  readonly id: string;
  readonly runtimeName: string;
  readonly version: string;
  readonly digest: string;
  readonly configFingerprint: string;
}

export interface RegistryHostSnapshot extends HostConfigSnapshot {
  agent?: Record<string, Record<string, unknown>>;
  mcp?: Record<string, unknown>;
}

export interface RegistryBuildOptions {
  readonly hostSnapshot: RegistryHostSnapshot;
  readonly projectDirectory?: string;

  /** Pre-host createAgents output; authored host permissions merge below. */
  readonly definitions?: readonly AgentDefinition[];
  readonly pluginMcps?: Readonly<Record<string, unknown>>;
  readonly nativePermissionsByAgent?: Readonly<
    Record<string, readonly V2PermissionRule[]>
  >;
  readonly onHostModelSelected?: (agentName: string) => void;
  readonly marketplace?: {
    /** Loaded only after the existing marketplace activation gate. */
    readonly implementation: MarketplaceRegistryImplementation;
    readonly selectedPackageIds: readonly string[];
    readonly store: MarketplaceActivationStore;
    readonly pluginVersion: string;
    readonly availableSkillNames?: readonly string[];
  };
}

function ownValue<T>(
  record: Readonly<Record<string, T>> | undefined,
  key: string,
): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

function clone<T>(value: T): T {
  if (Array.isArray(value)) return value.map(clone) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, clone(item)]),
    ) as T;
  }
  return value;
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value as Record<string, unknown>).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function isMcpEnabled(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return true;
  const config = value as { enabled?: unknown; disabled?: unknown };
  return config.enabled !== false && config.disabled !== true;
}

function applyMarketplaceOwnerOverride(
  definition: AgentDefinition,
  override: ReturnType<RuntimeConfig['agents']>[string] | undefined,
): void {
  if (!override) return;
  if (typeof override.prompt === 'string') {
    definition.config.prompt = override.prompt;
  }
  if (typeof override.description === 'string') {
    definition.description = override.description;
  }
  if (typeof override.model === 'string') {
    definition.config.model = override.model;
  } else if (Array.isArray(override.model) && override.model.length > 0) {
    const models = override.model.map((model) =>
      typeof model === 'string' ? { id: model } : { ...model },
    );
    definition._modelArray = models;
    if (definition.name !== 'orchestrator') {
      definition.config.model = models[0]?.id;
      if (models[0]?.variant) definition.config.variant = models[0].variant;
    }
  }
  if (override.inheritModelFrom === 'session') {
    delete definition.config.model;
    if (override.variant === undefined) delete definition.config.variant;
  }
  if (typeof override.variant === 'string') {
    definition.config.variant = override.variant;
  }
  if (typeof override.temperature === 'number') {
    definition.config.temperature = override.temperature;
  }
  if (override.color) definition.config.color = override.color;
  if (override.options) {
    definition.config.options = {
      ...definition.config.options,
      ...clone(override.options),
    };
  }
}

function permissionEffect(
  permission: Record<string, unknown> | string,
  key: string,
): 'allow' | 'ask' | 'deny' {
  if (typeof permission === 'string') {
    return permission === 'allow' || permission === 'ask' ? permission : 'deny';
  }
  const direct = permission[key];
  const wildcard = permission['*'];
  if (direct === 'deny' || direct === 'ask' || direct === 'allow') {
    return direct;
  }
  if (wildcard === 'deny' || wildcard === 'ask' || wildcard === 'allow') {
    return wildcard;
  }
  return 'allow';
}

function normalizePermission(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') return { '*': value };
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return clone(value as Record<string, unknown>);
  }
  return {};
}

function nativeEditPermission(
  existing: Record<string, unknown>,
  tools: readonly string[],
): unknown {
  const rules = [
    existing.edit,
    ...tools
      .filter((tool) => tool === 'write' || tool === 'apply_patch')
      .map((tool) => existing[tool]),
  ].filter((rule) => rule !== undefined);
  if (rules.length === 0) return permissionEffect(existing, 'edit');
  if (rules.some((rule) => rule === 'deny')) return 'deny';
  const maps = rules.filter(
    (rule): rule is Record<string, unknown> =>
      !!rule && typeof rule === 'object' && !Array.isArray(rule),
  );
  // Distinct path maps cannot be safely intersected as one native edit rule.
  if (
    rules.some(
      (rule) =>
        rule !== 'allow' &&
        rule !== 'ask' &&
        !maps.includes(rule as Record<string, unknown>),
    ) ||
    maps.some((rule) => JSON.stringify(rule) !== JSON.stringify(maps[0]))
  ) {
    return 'deny';
  }
  if (maps.length > 0) {
    return Object.fromEntries(
      Object.entries(maps[0]).map(([pattern, effect]) => [
        pattern,
        rules.includes('ask') && effect === 'allow' ? 'ask' : effect,
      ]),
    );
  }
  return rules.includes('ask') ? 'ask' : 'allow';
}

function projectMarketplacePermission(
  existing: Record<string, unknown>,
  tools: readonly string[],
  skills: readonly string[],
  mcps: readonly string[],
  availableMcps: readonly string[],
): Record<string, unknown> {
  const projected: Record<string, unknown> = { '*': 'deny' };
  for (const tool of MARKETPLACE_TOOL_NAMES) projected[tool] = 'deny';
  for (const tool of tools) {
    const existingRule = existing[tool];
    projected[tool] = permissionEffect(existing, tool);
    if (existingRule && typeof existingRule === 'object') {
      projected[tool] = clone(existingRule);
    }
  }
  if (tools.some((tool) => tool === 'write' || tool === 'apply_patch')) {
    projected.edit = nativeEditPermission(existing, tools);
  }
  // `external_directory` is a native safety guard, not a manifest tool
  // capability: it is never in `tools`, never inferred from a tool grant or
  // the wildcard fallback, and never synthesized. Only an explicit owner
  // declaration — a whole-tool effect or a resource map — carries through,
  // verbatim. The `'*': 'deny'` base keeps an absent declaration denied.
  const declaredExternal = existing.external_directory;
  if (typeof declaredExternal === 'string') {
    projected.external_directory =
      declaredExternal === 'allow' || declaredExternal === 'ask'
        ? declaredExternal
        : 'deny';
  } else if (
    declaredExternal &&
    typeof declaredExternal === 'object' &&
    !Array.isArray(declaredExternal)
  ) {
    projected.external_directory = clone(
      declaredExternal as Record<string, unknown>,
    );
  }
  const existingSkills = existing.skill;
  const grants = getSkillPermissionsForAgent('__marketplace__', skills);
  const wildcard = grants['*'] === 'allow';
  const skillPermissions: Record<string, unknown> = {
    '*': wildcard
      ? existingSkills === undefined
        ? permissionEffect(existing, 'skill')
        : permissionEffect(
            existingSkills as Record<string, unknown> | string,
            '*',
          )
      : 'deny',
    ...(wildcard && existingSkills && typeof existingSkills === 'object'
      ? clone(existingSkills as Record<string, unknown>)
      : {}),
  };
  for (const [skill, effect] of Object.entries(grants)) {
    if (skill === '*') continue;
    const resolved =
      effect === 'deny'
        ? 'deny'
        : existingSkills === undefined
          ? permissionEffect(existing, 'skill')
          : permissionEffect(
              existingSkills as Record<string, unknown> | string,
              skill,
            );
    setSkillPermission(skillPermissions, skill, resolved);
  }
  projected.skill = skillPermissions;
  const allowedMcps = new Set(mcps);
  for (const name of availableMcps) {
    const key = `${name.replace(/[^a-zA-Z0-9_-]/g, '_')}_*`;
    projected[key] = allowedMcps.has(name)
      ? permissionEffect(existing, key)
      : 'deny';
  }
  return projected;
}

/**
 * Conservative deny floor for the `external_directory` native safety guard.
 * Emitted as the FIRST baseline rule of every Marketplace policy — ahead of
 * the source and host rules but after the compiler's admission defaults — so
 * the ceiling's `defaultEffect: 'allow'` can never synthesize a grant for an
 * empty policy. Explicit owner declarations and finalized host rules follow
 * in their original order, so last-match-wins still lets a declared allow or
 * a resource map open (and re-restrict) the guard; nothing is ever granted
 * when nothing was declared. It is a policy default, not a declared denial:
 * it never enters the registered `baselineRules` and so never replays in the
 * child-payload deny ceiling behind authoritative host rules.
 */
const EXTERNAL_DIRECTORY_GUARD_FLOOR: readonly V2PermissionRule[] = [
  { action: 'external_directory', resource: '*', effect: 'deny' },
];

function marketplacePermissionCeilings(
  tools: readonly string[],
  skills: readonly string[],
  mcps: readonly string[],
): PermissionCeilings {
  const actions: Record<string, 'allow' | 'deny'> = {
    // The native safety guard is admitted so explicit owner declarations and
    // finalized host rules can reach the policy; the conservative guard floor
    // in `finalizeAgentPolicy` / `compileChildPermissions` keeps it denied
    // until something declares it. It is deliberately not a manifest tool:
    // a package's `tools` list can never open it.
    external_directory: 'allow',
  };
  for (const tool of tools) {
    if (tool === 'write' || tool === 'apply_patch') actions.edit = 'allow';
    if (tool === 'bash') {
      for (const { action } of v1PermKeyToV2(tool)) actions[action] = 'allow';
    } else if ((MARKETPLACE_TOOL_NAMES as readonly string[]).includes(tool)) {
      actions[tool] = 'allow';
    }
  }
  const grants = getSkillPermissionsForAgent('__marketplace__', skills);
  const permitted = Object.values(grants).includes('allow');
  actions.skill = permitted ? 'allow' : 'deny';
  const namespaces = mcps.map(
    (name) => `${name.replace(/[^a-zA-Z0-9_-]/g, '_')}_*`,
  );
  return {
    defaultEffect: 'allow',
    actions,
    namespaces,
    ...(permitted
      ? {
          resources: {
            skill: { ...grants },
          },
        }
      : {}),
  };
}

function marketplaceReadSafeguards(
  tools: readonly string[],
): V2PermissionRule[] {
  if (!tools.includes('read')) return [];
  return [
    { action: 'read', resource: '*.env', effect: 'ask' },
    { action: 'read', resource: '*.env.*', effect: 'ask' },
    { action: 'read', resource: '*.env.example', effect: 'allow' },
  ];
}

/**
 * Shared permission-finalization tail for one agent: adapts the finalized
 * permission map into the v2 baseline, adds the marketplace read safeguards
 * and the owner-read override, and compiles the native policy against the
 * package ceilings.
 *
 * Write-free and projection-free by design. The caller keeps the policy and
 * child-constraint map writes (keyed by canonical name vs display name), the
 * MCP expansion / marketplace projection that produces `permission`, and the
 * host-rule resolution. `sourcePermission` must be the PRISTINE permission the
 * package ceiling was authored against, never the projected map: the
 * projection carries a `'*': 'deny'` base that would silently rewrite the
 * owner-read effect. Non-marketplace callers pass empty capabilities, which
 * yields no ceilings, no read safeguards, and an unwrapped host rule set.
 */
function finalizeAgentPolicy(input: {
  readonly permission: Record<string, unknown>;
  readonly sourcePermission: Record<string, unknown>;
  readonly tools: readonly string[];
  readonly skills: readonly string[];
  readonly mcps: readonly string[];
  readonly hostRules: readonly V2PermissionRule[];
  readonly packageMetadata: MarketplaceAgentMetadata | undefined;
}): {
  baselineRules: V2PermissionRule[];
  ceilings: PermissionCeilings | undefined;
  policy: ReturnType<typeof compilePermissionPolicy>;
} {
  const {
    permission,
    sourcePermission,
    tools,
    skills,
    mcps,
    hostRules,
    packageMetadata,
  } = input;
  const baselineRules = adaptPermissions(permission).filter(
    (rule): rule is V2PermissionRule =>
      rule.effect === 'allow' ||
      rule.effect === 'ask' ||
      rule.effect === 'deny',
  );
  const ownerReadRule: V2PermissionRule[] =
    packageMetadata &&
    Object.hasOwn(sourcePermission, 'read') &&
    permissionEffect(sourcePermission, 'read') !== 'allow'
      ? [
          {
            action: 'read',
            resource: '*',
            effect: permissionEffect(sourcePermission, 'read'),
          },
        ]
      : [];
  const baselineBeforeReadSafeguards = ownerReadRule.length
    ? baselineRules.filter((rule) => rule.action !== 'read')
    : baselineRules;
  const ceilings = packageMetadata
    ? marketplacePermissionCeilings(tools, skills, mcps)
    : undefined;
  return {
    baselineRules,
    ceilings,
    policy: compilePermissionPolicy({
      baselineRules: [
        // Marketplace policies open with the conservative external_directory
        // guard floor; the returned `baselineRules` (deny-ceiling source)
        // deliberately omits it.
        ...(ceilings ? EXTERNAL_DIRECTORY_GUARD_FLOOR : []),
        ...baselineBeforeReadSafeguards,
        ...marketplaceReadSafeguards(tools),
        ...ownerReadRule,
      ],
      // Keep host exceptions intact; the native policy compiler intersects
      // both axes with the package ceiling before applying them.
      hostRules,
      ...(ceilings ? { ceilings } : {}),
    }),
  };
}

function appendMarketplaceRouting(
  config: Record<string, unknown>,
  definitions: readonly AgentDefinition[],
  metadata: ReadonlyMap<string, MarketplaceAgentMetadata>,
  agentName = 'orchestrator',
): void {
  const routes = [...metadata.values()]
    .sort((left, right) => compareText(left.packageId, right.packageId))
    .map((entry) => {
      const definition = definitions.find(
        (candidate) => candidate.name === entry.runtimeName,
      );
      const runtimeName = definition?.displayName
        ? normalizeAgentName(definition.displayName)
        : entry.runtimeName;
      return `- @${runtimeName}`;
    });
  if (routes.length === 0) return;
  const target = ownValue(config, agentName);
  if (!target || typeof target !== 'object') return;
  const promptConfig = target as Record<string, unknown>;
  if (typeof promptConfig.prompt !== 'string') return;
  const block = `<Marketplace agents>\n\n${routes.join('\n\n')}\n\n</Marketplace agents>`;
  if (promptConfig.prompt.includes(block)) return;
  promptConfig.prompt = `${promptConfig.prompt}\n\n${block}`;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function resolvedPreset(runtime: RuntimeConfig) {
  // File presets already participate in RuntimeConfig.agents() and the
  // definitions. Only an explicit runtime selection is reapplied after host
  // merging, matching the historic config-hook precedence.
  const name = runtime.getRuntimePreset();
  if (!name || !runtime.plugin?.presets) return undefined;
  try {
    return resolvePreset(name, runtime.plugin.presets);
  } catch {
    return undefined;
  }
}

function presetForAgent(
  preset: ReturnType<typeof resolvePreset> | undefined,
  name: string,
) {
  if (!preset) return undefined;
  return lookupWithAliases(preset, name);
}

/**
 * Pass-local mirror of `RuntimeConfig.combinedModelInheritanceSource` over a
 * hoisted merged-override record: the `inheritModelFrom` source of an agent
 * whose configured model is a non-empty array chain, or undefined when its
 * model is fully static. The runtime getter stays authoritative everywhere
 * else; the registry's per-definition projection reads the pass-hoisted
 * record so `agents()` is not re-derived once per agent.
 */
function combinedModelInheritanceSource(
  overrides: Record<string, AgentOverrideConfig>,
  name: string,
): 'session' | 'orchestrator' | undefined {
  const override = lookupWithAliases(overrides, name);
  if (
    !Array.isArray(override?.model) ||
    override.model.length === 0 ||
    override.inheritModelFrom === undefined
  ) {
    return undefined;
  }
  return override.inheritModelFrom;
}

function followsSessionWithoutScalar(
  override: AgentOverrideConfig | undefined,
): boolean {
  return (
    override?.inheritModelFrom === 'session' &&
    (override.model === undefined || Array.isArray(override.model))
  );
}

function mcpPermissionKey(mcpName: string): string {
  return `${mcpName.replace(/[^a-zA-Z0-9_-]/g, '_')}_*`;
}

/** Agent MCP defaults (configured `mcps` or role defaults) as native permission
 * namespace keys. */
function agentMcpDefaults(
  agentName: string,
  availableMcpNames: readonly string[],
  runtime: RuntimeConfig,
  runtimeAgentOverrides: Record<string, AgentOverrideConfig>,
): Record<string, 'allow' | 'deny'> {
  const mcps = getAgentMcpList(agentName, runtime, runtimeAgentOverrides);
  const filter = splitListFilter(mcps);
  return Object.fromEntries(
    availableMcpNames.map((name) => [
      mcpPermissionKey(name),
      matchesListFilter(name, filter) ? 'allow' : 'deny',
    ]),
  );
}

/** Append missing agent MCP defaults after existing permission entries so
 * read-only factories' opening `'*': 'deny'` does not swallow configured MCP
 * allows, while preserving any explicitly authored `<mcp>_*` key. */
function applyAgentMcpDefaults(
  permission: Record<string, unknown>,
  agentName: string,
  availableMcpNames: readonly string[],
  runtime: RuntimeConfig,
  runtimeAgentOverrides: Record<string, AgentOverrideConfig>,
): void {
  for (const [key, effect] of Object.entries(
    agentMcpDefaults(
      agentName,
      availableMcpNames,
      runtime,
      runtimeAgentOverrides,
    ),
  )) {
    if (!Object.hasOwn(permission, key)) permission[key] = effect;
  }
}

function effectiveScalars(config: Record<string, unknown>): {
  model?: string;
  variant?: string;
} {
  const model = typeof config.model === 'string' ? config.model : undefined;
  const variant =
    typeof config.variant === 'string' ? config.variant : undefined;
  return {
    ...(model ? { model } : {}),
    ...(variant ? { variant } : {}),
  };
}

/** Finalize existing agents from the actual, pre-mutation host config. */
export function buildResolvedAgentRegistry(
  runtime: RuntimeConfig,
  options: RegistryBuildOptions,
): ResolvedAgentRegistry {
  const host = clone(options.hostSnapshot);
  const nativeRules = clone(options.nativePermissionsByAgent ?? {});
  // Populated when marketplace agents are constructed (before line-order
  // declarations below); owner overrides rewrite `_modelArray` on the
  // admitted definitions afterwards, so this pre-override snapshot is the
  // only copy of each package's own chain.
  const marketplaceManifestChains: Record<
    string,
    readonly { id: string; variant?: string }[]
  > = {};
  const marketplaceInferenceBase: Record<
    string,
    ResolvedAgentRegistry['marketplaceInferenceBase'][string]
  > = {};

  const pluginMcps = clone(options.pluginMcps ?? {});
  // Pass-local derived inputs: the merged plugin-layer overrides and the
  // configured model arrays are pure derivations of the frozen plugin config
  // that cannot change during a single build, so every projection below
  // reads these hoisted copies instead of re-deriving per agent.
  const runtimeAgentOverrides = runtime.agents();
  const modelArrays = runtime.modelArrays;
  let definitions = options.definitions
    ? clone(options.definitions)
    : createAgents(runtime, {
        projectDirectory: options.projectDirectory,
      });
  for (const definition of definitions) {
    const hostDisplayName = ownValue(host.agent, definition.name)?.displayName;
    if (typeof hostDisplayName === 'string') {
      definition.displayName = hostDisplayName;
    }
  }
  // Validate against the finalized aliases, never a partial host-override pass.
  const observer = definitions.find(({ name }) => name === 'observer');
  const hostObserverDisplayName = ownValue(host.agent, 'observer')?.displayName;
  if (observer && typeof hostObserverDisplayName === 'string') {
    const normalized = normalizeAgentName(hostObserverDisplayName);
    const key = normalized.toLowerCase();
    const conflictsWithIdentity =
      (ALL_AGENT_NAMES as readonly string[]).some(
        (name) => name.toLowerCase() === key,
      ) ||
      Object.entries(AGENT_ALIASES).some(
        ([alias, canonical]) =>
          alias.toLowerCase() === key || canonical.toLowerCase() === key,
      ) ||
      Object.entries(host.agent ?? {}).some(([name, config]) => {
        if (name === 'observer') return false;
        return (
          normalizeAgentName(name).toLowerCase() === key ||
          (typeof config.displayName === 'string' &&
            normalizeAgentName(config.displayName).toLowerCase() === key)
        );
      }) ||
      definitions.some(
        (other) =>
          other !== observer &&
          (normalizeAgentName(other.name).toLowerCase() === key ||
            (typeof other.displayName === 'string' &&
              normalizeAgentName(other.displayName).toLowerCase() === key)),
      );
    if (!/^[a-z][a-z0-9_-]*$/i.test(normalized) || conflictsWithIdentity) {
      throw new Error(
        `displayName '${normalized}' conflicts with an agent name or alias`,
      );
    }
    observer.displayName = normalized;
  }
  const marketplaceMetadata = new Map<string, MarketplaceAgentMetadata>();
  let marketplacePackages: MarketplaceLivePackage[] = [];
  let marketplaceRequiredDependencies: MarketplaceDependencyRequirements[] = [];
  if (options.marketplace?.selectedPackageIds.length) {
    const customOwnerNames = new Set(runtime.customAgentNames);
    const reservedAgentNames = new Set<string>([
      ...(ALL_AGENT_NAMES as readonly string[]),
      ...Object.keys(AGENT_ALIASES),
      ...Object.values(AGENT_ALIASES),
      ...definitions.flatMap((definition) => [
        ...(customOwnerNames.has(definition.name)
          ? []
          : [
              definition.name,
              ...(definition.displayName ? [definition.displayName] : []),
            ]),
      ]),
      ...Object.keys(runtime.acpAgents),
    ]);
    const mcpNames = new Set([
      ...Object.entries(host.mcp ?? {})
        .filter(([, config]) => isMcpEnabled(config))
        .map(([name]) => name),
      ...Object.keys(pluginMcps),
    ]);
    const plan =
      options.marketplace.implementation.resolveMarketplaceActivation({
        selectedPackageIds: options.marketplace.selectedPackageIds,
        store: options.marketplace.store,
        pluginVersion: options.marketplace.pluginVersion,
        availableSkillNames: options.marketplace.availableSkillNames,
        availableMcpNames: [...mcpNames],
        reservedAgentNames,
      });
    marketplaceRequiredDependencies = plan.agents.map((admission) => ({
      packageId: admission.packageId,
      skills: [...admission.requiredSkills],
      mcps: [...admission.requiredMcps],
    }));
    marketplacePackages = plan.agents.map((admission) => ({
      id: admission.packageId,
      runtimeName: admission.agentName,
      version: admission.version,
      digest: admission.digest,
      configFingerprint: '',
    }));
    const constructed =
      options.marketplace.implementation.createMarketplaceAgentDefinitions(
        plan,
      );
    const admittedNames = new Set(
      constructed.agents.map((agent) => agent.name),
    );
    // Snapshot the manifest chains BEFORE owner overrides rewrite
    // `_modelArray` on the admitted definitions (see
    // applyMarketplaceOwnerOverride) — the merged modelCandidates cannot
    // serve a refresh that removes an override.
    const sessionInherited = new Set(
      plan.agents
        .filter(({ manifest }) => manifest.model.source === 'session')
        .map(({ agentName }) => agentName),
    );
    const modelSources = new Map(
      plan.agents.flatMap(({ agentName, manifest }) => {
        const source =
          manifest.model.source === 'orchestrator'
            ? 'orchestrator'
            : manifest.model.source === 'builtin'
              ? manifest.extends?.builtin
              : undefined;
        return source ? [[agentName, source] as const] : [];
      }),
    );
    for (const sourceAgent of constructed.agents) {
      const config = sourceAgent.config;
      marketplaceInferenceBase[sourceAgent.name] = {
        ...(modelSources.has(sourceAgent.name)
          ? { modelFrom: modelSources.get(sourceAgent.name) }
          : {}),
        ...(typeof config.model === 'string' ? { model: config.model } : {}),
        ...(typeof config.variant === 'string'
          ? { variant: config.variant }
          : {}),
        ...(typeof config.temperature === 'number'
          ? { temperature: config.temperature }
          : {}),
        ...(config.options ? { options: clone(config.options) } : {}),
        ...(sessionInherited.has(sourceAgent.name)
          ? { inheritModelFrom: 'session' as const }
          : {}),
      };
      const manifest = sourceAgent._modelArray;
      marketplaceManifestChains[sourceAgent.name] = (manifest ?? []).map(
        (entry) => (typeof entry === 'string' ? { id: entry } : { ...entry }),
      );
    }
    const marketplaceAgents = constructed.agents.map((sourceAgent) => {
      const agent = clone(sourceAgent);
      const owner = ownValue(runtimeAgentOverrides, agent.name);
      const hostOwner = ownValue(host.agent, agent.name);
      const displayName =
        (typeof hostOwner?.displayName === 'string'
          ? hostOwner.displayName
          : undefined) ??
        (typeof owner?.displayName === 'string'
          ? owner.displayName
          : undefined);
      applyMarketplaceOwnerOverride(agent, owner);
      const prompts = loadAgentPrompt(agent.name, {
        preset: runtime.preset,
        projectDirectory: options.projectDirectory,
      });
      agent.config.prompt = resolvePrompt(
        agent.name,
        owner?.prompt,
        prompts.prompt,
        sourceAgent.config.prompt ?? '',
        prompts.appendPrompt,
      );
      if (displayName) agent.displayName = displayName;
      return agent;
    });
    const reservedIdentityEntries: Array<{ name: string; owner?: string }> = [
      ...(ALL_AGENT_NAMES as readonly string[]).map((name) => ({ name })),
      ...[...Object.keys(AGENT_ALIASES), ...Object.values(AGENT_ALIASES)].map(
        (name) => ({ name }),
      ),
      ...definitions.flatMap((definition) => [
        {
          name: definition.name,
          owner: customOwnerNames.has(definition.name)
            ? definition.name
            : undefined,
        },
        ...(definition.displayName
          ? [
              {
                name: definition.displayName,
                owner: definition.name,
              },
            ]
          : []),
      ]),
      ...Object.keys(runtime.acpAgents).map((name) => ({ name })),
      ...Object.entries(host.agent ?? {}).flatMap(([name, config]) => {
        // Only the actual configured custom-agent key establishes package
        // ownership. A displayName collision never transfers ownership to a
        // different host key (e.g. host key `PackageAlias`).
        const owner = customOwnerNames.has(name) ? name : undefined;
        return [
          { name, owner },
          ...(typeof config.displayName === 'string'
            ? [{ name: config.displayName, owner }]
            : []),
        ];
      }),
    ];
    const reservedIdentities = reservedIdentityEntries.map(
      ({ name, owner }) => ({
        name: normalizeAgentName(name).toLowerCase(),
        owner,
      }),
    );
    const packageIdentities = new Set<string>();
    for (const agent of marketplaceAgents) {
      const identities = [agent.name, agent.displayName]
        .filter((name): name is string => Boolean(name))
        .map((name) => normalizeAgentName(name).toLowerCase());
      for (const identity of identities) {
        if (
          reservedIdentities.some(
            (reserved) =>
              reserved.name === identity && reserved.owner !== agent.name,
          ) ||
          packageIdentities.has(identity)
        ) {
          throw new Error(
            `Marketplace agent identity '${identity}' collides with a reserved agent identity`,
          );
        }
      }
      identities.forEach((identity) => {
        packageIdentities.add(identity);
      });
    }
    constructed.metadata.forEach((metadata) => {
      marketplaceMetadata.set(metadata.runtimeName, {
        ...metadata,
        capabilities: {
          ...metadata.capabilities,
          mcps: metadata.capabilities.mcps.filter((name) => mcpNames.has(name)),
        },
      });
    });
    definitions = [
      ...definitions.filter(
        (definition) =>
          !(
            customOwnerNames.has(definition.name) &&
            admittedNames.has(definition.name)
          ),
      ),
      ...marketplaceAgents,
    ];
  }
  const identities: Record<string, string> = {};
  for (const definition of definitions) {
    identities[definition.name] = definition.displayName
      ? normalizeAgentName(definition.displayName)
      : definition.name;
  }
  // Definitions are pre-host factory output. Resolve only the exact generated
  // Observer grant on these owned copies; authored legacy maps replace it in
  // the host merge below, and native rules keep their final precedence.
  const observerTaskEntries = Object.entries(TASK_OBSERVER_DISPATCH_ONLY);
  for (const definition of definitions) {
    const permission = definition.config.permission;
    if (!permission || typeof permission !== 'object') continue;
    const task = permission.task;
    if (!task || typeof task !== 'object') continue;
    const entries = Object.entries(task);
    if (
      entries.length === observerTaskEntries.length &&
      entries.every(
        ([key, effect], index) =>
          key === observerTaskEntries[index][0] &&
          effect === observerTaskEntries[index][1],
      )
    ) {
      permission.task = identities.observer
        ? { '*': 'deny', [identities.observer]: 'allow' }
        : { '*': 'deny' };
    }
  }
  const baseline = getAgentConfigsFromDefinitions(definitions);
  const sdk = clone(baseline) as Record<
    string,
    SDKAgentConfig & Record<string, unknown>
  >;
  const candidateMap: Record<string, { id: string; variant?: string }[]> = {};
  const effective: Record<string, { model?: string; variant?: string }> = {};
  const tuiModels: Record<string, string> = {};
  const tuiVariants: Record<string, string> = {};
  const policyMap: Record<
    string,
    ReturnType<typeof compilePermissionPolicy>
  > = {};
  const childPolicyConstraints: Record<string, PermissionCeilings | undefined> =
    {};

  // User/host entries win over plugin-injected built-ins on a key
  // collision (issue #1290).
  const mcpConfig = { ...pluginMcps, ...(host.mcp ?? {}) };
  const availableMcpNames = Object.keys(mcpConfig);
  const selectableMcpNames = availableMcpNames.filter((name) =>
    isMcpEnabled(mcpConfig[name]),
  );
  const selectableMcpSet = new Set(selectableMcpNames);
  const recordPolicy = (
    key: string,
    result: ReturnType<typeof finalizeAgentPolicy>,
  ) => {
    policyMap[key] = result.policy;
    childPolicyConstraints[key] = result.ceilings;
  };
  const preset = resolvedPreset(runtime);
  const overrideFor = (name: string) =>
    lookupWithAliases(runtimeAgentOverrides, name);
  const hostEntries = host.agent ?? {};
  const finalAgentConfig: Record<string, unknown> = clone(hostEntries);

  for (const definition of definitions) {
    const name = definition.name;
    const displayName = definition.displayName
      ? normalizeAgentName(definition.displayName)
      : name;
    // Host-config boundary: resolve host overrides by canonical name,
    // explicit displayName, then pre-rename plugin names (e.g. host
    // `agent.librarian` feeds the merged `explorer`). Host-native alias
    // namespaces (e.g. host `explore`) belong to the host's native agent
    // namespace and must never map onto the plugin agent. Plugin-own alias
    // support (runtime overrides, presets, identity mirroring) is handled
    // separately.
    const hostEntry =
      ownValue(hostEntries, name) ??
      ownValue(hostEntries, displayName) ??
      hostLegacyAgent(hostEntries, name);
    let entry = ownValue(sdk, name) as
      | (SDKAgentConfig & Record<string, unknown>)
      | undefined;
    if (!entry) throw new Error(`Missing SDK projection for agent '${name}'`);
    const configuredScalarModel =
      typeof entry.model === 'string' ? entry.model : undefined;
    const configuredScalarVariant =
      typeof entry.variant === 'string' ? entry.variant : undefined;
    if (hostEntry) {
      Object.assign(entry, clone(hostEntry));
    }

    const configured =
      ownValue(modelArrays, name) ?? definition._modelArray ?? [];
    if (configured.length === 0 && configuredScalarModel) {
      candidateMap[name] = [
        {
          id: configuredScalarModel,
          ...(configuredScalarVariant
            ? { variant: configuredScalarVariant }
            : {}),
        },
      ];
    } else candidateMap[name] = clone(configured);
    const hostModel =
      typeof hostEntry?.model === 'string' ? hostEntry.model : undefined;
    if (
      hostModel &&
      configured[0]?.id &&
      hostModel !== configured[0].id &&
      combinedModelInheritanceSource(runtimeAgentOverrides, name) === undefined
    ) {
      options.onHostModelSelected?.(name);
    }
    const override = presetForAgent(preset, name);
    entry = resolveAgentInference(
      entry,
      configured,
      override && clone(override),
    );
    const packageMetadata = marketplaceMetadata.get(name);
    if (packageMetadata?.modelPolicy.source === 'orchestrator') {
      const orchestratorDefinition = definitions.find(
        (candidate) => candidate.name === 'orchestrator',
      );
      const visibleName = orchestratorDefinition?.displayName
        ? normalizeAgentName(orchestratorDefinition.displayName)
        : 'orchestrator';
      const orchestratorConfig =
        (ownValue(hostEntries, visibleName) as
          | Record<string, unknown>
          | undefined) ??
        (finalAgentConfig.orchestrator as Record<string, unknown> | undefined);
      const canonicalOrchestrator = finalAgentConfig.orchestrator as
        | Record<string, unknown>
        | undefined;
      if (typeof entry.model !== 'string') {
        if (typeof orchestratorConfig?.model === 'string') {
          entry.model = orchestratorConfig.model;
        } else if (typeof canonicalOrchestrator?.model === 'string') {
          entry.model = canonicalOrchestrator.model;
        } else if (candidateMap.orchestrator?.[0]) {
          entry.model = candidateMap.orchestrator[0].id;
        }
      }
      if (
        typeof entry.variant !== 'string' &&
        typeof orchestratorConfig?.variant === 'string'
      ) {
        entry.variant = orchestratorConfig.variant;
      } else if (
        typeof entry.variant !== 'string' &&
        typeof canonicalOrchestrator?.variant === 'string'
      ) {
        entry.variant = canonicalOrchestrator.variant;
      } else if (
        typeof entry.variant !== 'string' &&
        candidateMap.orchestrator?.[0]?.variant
      ) {
        entry.variant = candidateMap.orchestrator[0].variant;
      }
      if (typeof entry.model !== 'string') {
        delete entry.model;
        delete entry.variant;
      }
    } else if (packageMetadata?.modelPolicy.source === 'builtin') {
      if (!packageMetadata.extension) {
        throw new Error(
          `Marketplace agent '${name}' declares builtin model policy without a builtin role`,
        );
      }
      const roleName = packageMetadata.extension.builtin;
      const roleConfig = ownValue(finalAgentConfig, roleName) as
        | Record<string, unknown>
        | undefined;
      const roleDefinition = definitions.find(
        (candidate) => candidate.name === roleName,
      );
      const roleVisibleName = roleDefinition?.displayName
        ? normalizeAgentName(roleDefinition.displayName)
        : roleName;
      const visibleRoleConfig = ownValue(hostEntries, roleVisibleName) as
        | Record<string, unknown>
        | undefined;
      if (typeof entry.model !== 'string') {
        if (typeof visibleRoleConfig?.model === 'string') {
          entry.model = visibleRoleConfig.model;
        } else if (typeof roleConfig?.model === 'string')
          entry.model = roleConfig.model;
        else if (ownValue(candidateMap, roleName)?.[0]) {
          entry.model = ownValue(candidateMap, roleName)?.[0].id;
        }
      }
      const roleVariant =
        typeof visibleRoleConfig?.variant === 'string'
          ? visibleRoleConfig.variant
          : typeof roleConfig?.variant === 'string'
            ? roleConfig.variant
            : ownValue(candidateMap, roleName)?.[0]?.variant;
      if (
        typeof entry.variant !== 'string' &&
        typeof roleVariant === 'string'
      ) {
        entry.variant = roleVariant;
      }
      if (typeof entry.model !== 'string') {
        delete entry.model;
        delete entry.variant;
      }
    }
    finalAgentConfig[name] = entry;
  }

  appendMarketplaceRouting(finalAgentConfig, definitions, marketplaceMetadata);

  applyModelInheritanceToConfig(
    finalAgentConfig,
    runtime,
    runtimeAgentOverrides,
  );

  for (const definition of definitions) {
    const name = definition.name;
    const entry = ownValue(finalAgentConfig, name) as Record<string, unknown>;
    const modelOverride = overrideFor(name);
    const followsSession = followsSessionWithoutScalar(modelOverride);
    if (followsSession) {
      if (modelOverride?.variant === undefined) delete entry.variant;
    }
    if (name === 'council' && typeof entry.prompt === 'string')
      entry.prompt = ensureCouncilCompactionException(entry.prompt);
    const scalars = effectiveScalars(entry);
    effective[name] = scalars;
    const displayModel = followsSession
      ? undefined
      : ((typeof entry.model === 'string' ? entry.model : undefined) ??
        ownValue(candidateMap, name)?.[0]?.id ??
        (typeof definition.config.model === 'string'
          ? definition.config.model
          : undefined));
    tuiModels[name] = displayModel ?? 'default';
    if (scalars.variant) tuiVariants[name] = scalars.variant;
  }

  applyOrchestratorModelConfig({
    agents: finalAgentConfig,
    enabled: runtime.stripOrchestratorModel,
    presets: runtime.plugin?.presets,
    configPreset: runtime.preset,
    runtimePreset: runtime.getRuntimePreset(),
  });
  for (const definition of definitions) {
    const finalized = ownValue(finalAgentConfig, definition.name);
    if (finalized) {
      sdk[definition.name] = clone(finalized) as SDKAgentConfig &
        Record<string, unknown>;
    }
  }

  const marketplaceAgentOverrides =
    marketplaceMetadata.size > 0
      ? runtime.agents(
          Object.fromEntries(
            [...marketplaceMetadata.entries()].map(([runtimeName, meta]) => [
              runtimeName,
              meta.capabilities.skills,
            ]),
          ),
        )
      : runtimeAgentOverrides;

  for (const definition of definitions) {
    const name = definition.name;
    const finalEntry = ownValue(finalAgentConfig, name) as Record<
      string,
      unknown
    >;
    const packageMetadata = marketplaceMetadata.get(name);
    let permission = normalizePermission(finalEntry.permission);
    const sourcePermission = clone(permission);
    if (!packageMetadata) {
      applyAgentMcpDefaults(
        permission,
        name,
        availableMcpNames,
        runtime,
        runtimeAgentOverrides,
      );
    }
    // Finalized package capabilities (empty for non-marketplace agents); they
    // feed the marketplace metadata, the projected permission map, and the
    // policy ceilings below.
    let packageTools: readonly string[] = [];
    let packageSkills: readonly string[] = [];
    let packageMcps: readonly string[] = [];
    if (packageMetadata) {
      const requestedTools = finalEntry.tools as
        | Record<string, boolean>
        | undefined;
      packageTools = packageMetadata.capabilities.tools.filter(
        (tool) => requestedTools?.[tool] !== false,
      );
      const ownerOverride = ownValue(marketplaceAgentOverrides, name);
      packageSkills =
        ownerOverride?.skills ?? packageMetadata.capabilities.skills;
      const requestedMcps =
        ownerOverride?.mcps ?? packageMetadata.capabilities.mcps;
      const requestedAllow = new Set(splitListFilter(requestedMcps).allow);
      packageMcps = parseList(requestedMcps, selectableMcpNames).filter(
        // A `*` expansion must not brick the registry over an MCP the user
        // never named: drop wildcard-only picks with ambiguous namespaces
        // (fail closed). Explicitly named ones still throw below.
        (mcp) =>
          requestedAllow.has(mcp) ||
          ambiguousMcpNamespaces([mcp], selectableMcpSet).length === 0,
      );
      const ambiguous = ambiguousMcpNamespaces(packageMcps, selectableMcpSet);
      if (ambiguous.length > 0) {
        throw new Error(
          `Marketplace agent '${name}' has ambiguous MCP namespaces: ` +
            ambiguous.join(', '),
        );
      }
      marketplaceMetadata.set(name, {
        ...packageMetadata,
        capabilities: {
          ...packageMetadata.capabilities,
          tools: packageTools,
          skills: packageSkills,
          mcps: packageMcps,
        },
      });
      finalEntry.tools = Object.fromEntries(
        packageTools.map((tool) => [tool, true]),
      );
      permission = projectMarketplacePermission(
        sourcePermission,
        packageTools,
        packageSkills,
        packageMcps,
        availableMcpNames,
      );
    }
    finalEntry.permission = permission;
    const visibleNativeRules = definition.displayName
      ? Object.entries(nativeRules).find(
          ([agentName]) =>
            normalizeAgentName(agentName).toLowerCase() ===
            normalizeAgentName(definition.displayName as string).toLowerCase(),
        )?.[1]
      : undefined;
    // Same host-config boundary as above: host native rules keyed by a
    // legacy alias (e.g. `explore`) must not apply to the plugin agent.
    const hostRuleSet = ownValue(nativeRules, name) ?? visibleNativeRules ?? [];
    const finalizedPolicy = finalizeAgentPolicy({
      permission,
      sourcePermission,
      tools: packageTools,
      skills: packageSkills,
      mcps: packageMcps,
      hostRules: hostRuleSet,
      packageMetadata,
    });
    recordPolicy(name, finalizedPolicy);
    finalAgentConfig[name] = clone(finalEntry);
    sdk[name] = clone(finalEntry) as SDKAgentConfig & Record<string, unknown>;
  }

  for (const [alias, canonical] of Object.entries(AGENT_ALIASES)) {
    if (!ownValue(finalAgentConfig, canonical)) continue;
    identities[alias] = ownValue(identities, canonical) ?? canonical;
    candidateMap[alias] = clone(ownValue(candidateMap, canonical) ?? []);
    effective[alias] = clone(ownValue(effective, canonical) ?? {});
    const canonicalPolicy = ownValue(policyMap, canonical);
    if (canonicalPolicy) policyMap[alias] = canonicalPolicy;
    if (Object.hasOwn(childPolicyConstraints, canonical))
      childPolicyConstraints[alias] = childPolicyConstraints[canonical];
  }
  for (const definition of definitions) {
    const display = ownValue(identities, definition.name);
    if (display && display !== definition.name) {
      const canonicalConfig = ownValue(
        finalAgentConfig,
        definition.name,
      ) as Record<string, unknown>;
      const aliasHost = ownValue(hostEntries, display);
      identities[display] = display;
      const visibleConfig: Record<string, unknown> = {
        ...clone(canonicalConfig),
        ...(aliasHost ? clone(aliasHost) : {}),
        permission: {
          ...normalizePermission(canonicalConfig.permission),
          ...normalizePermission(aliasHost?.permission),
        },
      };
      const modelOverride = overrideFor(definition.name);
      if (followsSessionWithoutScalar(modelOverride)) {
        delete visibleConfig.model;
        if (modelOverride?.variant === undefined) delete visibleConfig.variant;
      }
      if (!aliasHost || !('hidden' in aliasHost)) delete visibleConfig.hidden;
      if (
        definition.name === 'council' &&
        typeof visibleConfig.prompt === 'string'
      ) {
        visibleConfig.prompt = ensureCouncilCompactionException(
          visibleConfig.prompt,
        );
      }
      let visiblePermission = normalizePermission(visibleConfig.permission);
      const packageMetadata = marketplaceMetadata.get(definition.name);
      const sourceVisiblePermission = {
        ...normalizePermission(
          ownValue(hostEntries, definition.name)?.permission ??
            ownValue(
              hostEntries,
              ownValue(identities, definition.name) ?? definition.name,
            )?.permission ??
            definition.config.permission,
        ),
        ...normalizePermission(aliasHost?.permission),
      };
      const visibleTools = packageMetadata
        ? packageMetadata.capabilities.tools.filter(
            (tool) =>
              (visibleConfig.tools as Record<string, boolean> | undefined)?.[
                tool
              ] !== false,
          )
        : [];
      const visibleSkills = packageMetadata
        ? packageMetadata.capabilities.skills
        : [];
      const cappedMcps = packageMetadata
        ? packageMetadata.capabilities.mcps
        : [];
      if (!packageMetadata) {
        applyAgentMcpDefaults(
          visiblePermission,
          definition.name,
          availableMcpNames,
          runtime,
          runtimeAgentOverrides,
        );
      }
      if (packageMetadata) {
        marketplaceMetadata.set(definition.name, {
          ...packageMetadata,
          capabilities: {
            ...packageMetadata.capabilities,
            tools: visibleTools,
            skills: visibleSkills,
            mcps: cappedMcps,
          },
        });
        visibleConfig.tools = Object.fromEntries(
          visibleTools.map((tool) => [tool, true]),
        );
        visiblePermission = projectMarketplacePermission(
          visiblePermission,
          visibleTools,
          visibleSkills,
          cappedMcps,
          availableMcpNames,
        );
      }
      visibleConfig.permission = visiblePermission;
      finalAgentConfig[display] = visibleConfig;
      sdk[display] = clone(visibleConfig) as SDKAgentConfig &
        Record<string, unknown>;
      if (!aliasHost || !('hidden' in aliasHost)) {
        delete (sdk[display] as Record<string, unknown>).hidden;
      }
      candidateMap[display] = clone(
        ownValue(candidateMap, definition.name) ?? [],
      );
      effective[display] = effectiveScalars(visibleConfig);
      const visibleRules =
        ownValue(nativeRules, display) ??
        ownValue(nativeRules, definition.name) ??
        [];
      const visiblePolicy = finalizeAgentPolicy({
        permission: visiblePermission,
        sourcePermission: sourceVisiblePermission,
        tools: visibleTools,
        skills: visibleSkills,
        mcps: cappedMcps,
        hostRules: visibleRules,
        packageMetadata,
      });
      recordPolicy(display, visiblePolicy);
      if (definition.name === 'orchestrator') {
        appendMarketplaceRouting(
          { orchestrator: visibleConfig },
          definitions,
          marketplaceMetadata,
        );
      }
    }
  }

  const ownedSdk = freeze(clone(sdk));
  const frozenFinal = freeze(clone(finalAgentConfig));
  const frozenCandidates = freeze(clone(candidateMap));
  const frozenEffective = freeze(clone(effective));
  const frozenTuiModels = freeze(clone(tuiModels));
  const frozenTuiVariants = freeze(clone(tuiVariants));
  const frozenIdentities = freeze(clone(identities));
  const frozenPolicies = Object.freeze({ ...policyMap });
  const frozenChildConstraints = freeze(clone(childPolicyConstraints));
  const frozenMcps = freeze(clone(mcpConfig));
  const frozenPluginMcps = freeze(clone(pluginMcps));
  const managedAgentConfig: Record<string, unknown> = {};
  for (const definition of definitions) {
    const display = ownValue(identities, definition.name) ?? definition.name;
    for (const key of new Set([definition.name, display])) {
      const entry = ownValue(finalAgentConfig, key);
      if (entry !== undefined) {
        managedAgentConfig[key] = clone(entry);
      }
    }
  }
  const frozenManagedAgents = freeze(managedAgentConfig);
  const frozenMarketplacePackages = marketplacePackages.map((item) => {
    const visibleName = ownValue(identities, item.runtimeName);
    return {
      ...item,
      configFingerprint: marketplaceConfigFingerprint({
        id: item.id,
        runtimeName: item.runtimeName,
        identity: visibleName,
        canonicalConfig: ownValue(finalAgentConfig, item.runtimeName),
        visibleConfig:
          visibleName && visibleName !== item.runtimeName
            ? ownValue(finalAgentConfig, visibleName)
            : undefined,
        canonicalPolicy: ownValue(policyMap, item.runtimeName),
        visiblePolicy:
          visibleName && visibleName !== item.runtimeName
            ? ownValue(policyMap, visibleName)
            : undefined,
        canonicalModelCandidates: ownValue(candidateMap, item.runtimeName),
        visibleModelCandidates:
          visibleName && visibleName !== item.runtimeName
            ? ownValue(candidateMap, visibleName)
            : undefined,
      }),
    };
  });
  return Object.freeze({
    agentNames: Object.freeze(definitions.map((definition) => definition.name)),
    marketplaceAgentNames: Object.freeze([...marketplaceMetadata.keys()]),
    marketplacePackages: freeze(clone(frozenMarketplacePackages)),
    marketplaceRequiredDependencies: freeze(
      clone(marketplaceRequiredDependencies),
    ),
    identities: frozenIdentities,
    modelCandidates: frozenCandidates,
    marketplaceManifestChains: freeze(marketplaceManifestChains),
    marketplaceInferenceBase: freeze(marketplaceInferenceBase),
    effectiveStartupModels: frozenEffective,
    tuiAgentModels: frozenTuiModels,
    tuiAgentVariants: frozenTuiVariants,
    nativePolicies: frozenPolicies,
    compileChildPermissions: (
      agent: string,
      rules: readonly V2PermissionRule[],
    ) => {
      if (!Object.hasOwn(frozenChildConstraints, agent)) {
        throw new Error(
          `child permission constraints unavailable for '${agent}'`,
        );
      }
      const ceilings = frozenChildConstraints[agent];
      return ceilings
        ? compilePermissionPolicy({
            baselineRules: EXTERNAL_DIRECTORY_GUARD_FLOOR,
            hostRules: rules,
            ceilings,
          }).rules
        : rules;
    },
    mcpConfig: frozenMcps,
    managedMcpConfig: frozenPluginMcps,
    finalAgentConfig: frozenFinal,
    managedAgentConfig: frozenManagedAgents,
    getSdkAgentProjection: () => clone(ownedSdk),
  });
}
