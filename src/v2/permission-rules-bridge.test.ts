import { describe, expect, mock, test } from 'bun:test';
import { createPermissionRulesBridge } from './setup';
import type { V2PermissionRule, V2Session } from './types';

const KEY = 'oh-my-opencode-slim.marketplace-permissions';
const DENY: V2PermissionRule = {
  action: 'read',
  resource: 'private/*',
  effect: 'deny',
};
const PACKAGE: V2PermissionRule[] = [
  { action: '*', resource: '*', effect: 'deny' },
  { action: 'read', resource: '*', effect: 'allow' },
];

function harness() {
  const stored: Record<string, unknown> = {
    id: 'child',
    parentID: 'parent',
    agent: 'oracle',
    permissions: [DENY],
    metadata: { other: 'preserved' },
  };
  const writes: Record<string, unknown>[] = [];
  const session = {
    get: mock(async ({ sessionID }: { sessionID: string }) =>
      sessionID === stored.id ? structuredClone(stored) : undefined,
    ),
    update: mock(
      async ({ sessionID: _id, ...fields }: Record<string, unknown>) => {
        writes.push(structuredClone(fields));
        Object.assign(stored, structuredClone(fields));
      },
    ),
  } as unknown as V2Session;
  const update = session.update;
  if (!update) throw new Error('Expected session update fixture');
  const names = new Set(['package', 'PackageAlias']);
  const policy = mock(
    async (_agent: string, rules: readonly V2PermissionRule[]) => [
      ...PACKAGE,
      ...rules,
    ],
  );
  const create = () =>
    createPermissionRulesBridge(session, {
      marketplaceAgentNames: () => names,
      permissionForAgent: policy,
    });
  return { stored, writes, session, update, names, policy, create };
}

describe('native permission ownership', () => {
  test.each(['allow', 'ask', 'deny'] as const)(
    'ordinary agent and explicit session %s rules receive zero writes',
    async (effect) => {
      const h = harness();
      h.stored.permissions = [{ action: '*', resource: '*', effect }];
      const bridge = h.create();
      await bridge.ensurePromptPermission('child');
      await bridge.ensurePromptPermission('child');
      expect(h.writes).toEqual([]);
      expect(h.policy).not.toHaveBeenCalled();
      await bridge.verifyRequestAgent('child', 'oracle');
      expect(await bridge.parentOf('child')).toBe('parent');
      await bridge.dispose();
    },
  );

  test('package admission keeps native session restrictions, then restores them across restart', async () => {
    const h = harness();
    const bridge = h.create();
    h.stored.agent = 'package';
    await bridge.ensurePromptPermission('child');
    expect(h.writes).toEqual([
      {
        metadata: {
          other: 'preserved',
          [KEY]: { sessionID: 'child', permissions: [DENY] },
        },
      },
      { permissions: [...PACKAGE, DENY] },
    ]);
    await bridge.verifyRequestAgent('child', 'package');
    await bridge.ensurePromptPermission('child');
    expect(h.writes).toHaveLength(2);
    await bridge.dispose();

    h.stored.agent = 'oracle';
    h.names.clear(); // The package can be disabled in the new generation.
    const reloaded = h.create();
    await reloaded.ensurePromptPermission('child');
    expect(h.stored.permissions).toEqual([DENY]);
    expect(h.stored.metadata).toEqual({ other: 'preserved' });
    expect(h.writes.slice(2)).toEqual([
      { permissions: [DENY] },
      { metadata: { other: 'preserved' } },
    ]);
    await reloaded.dispose();
  });

  test('actual request identity cannot reuse an ordinary or another package admission', async () => {
    const h = harness();
    const bridge = h.create();
    await bridge.ensurePromptPermission('child');
    h.stored.agent = 'package';
    await expect(bridge.verifyRequestAgent('child', 'package')).rejects.toThrow(
      'not admitted',
    );
    expect(h.writes).toHaveLength(0);
    await bridge.ensurePromptPermission('child');
    h.stored.agent = 'PackageAlias';
    await expect(
      bridge.verifyRequestAgent('child', 'PackageAlias'),
    ).rejects.toThrow('not admitted');
    await expect(bridge.verifyRequestAgent('child', 'oracle')).rejects.toThrow(
      'not admitted',
    );
    await bridge.ensurePromptPermission('child');
    await bridge.verifyRequestAgent('child', 'PackageAlias');
    h.stored.agent = 'oracle';
    await bridge.ensurePromptPermission('child');
    await bridge.verifyRequestAgent('child', 'oracle');
    await bridge.dispose();
  });

  test('restart recovery verifies a durable package ceiling without another permission write', async () => {
    const h = harness();
    h.stored.agent = 'package';
    const first = h.create();
    await first.ensurePromptPermission('child');
    await first.dispose();
    const restarted = h.create();
    await restarted.verifyRequestAgent('child', 'package');
    expect(h.writes).toHaveLength(2);
    await restarted.dispose();
    h.stored.permissions = [];
    const changed = h.create();
    await expect(
      changed.verifyRequestAgent('child', 'package'),
    ).rejects.toThrow('not admitted');
    expect(h.writes).toHaveLength(2);
    await changed.dispose();
  });

  test('native child inheritance never restores an ancestor baseline over inherited restrictions', async () => {
    const h = harness();
    h.stored.permissions = PACKAGE;
    h.stored.metadata = {
      other: 'keep',
      [KEY]: { sessionID: 'parent', permissions: [] },
    };
    const bridge = h.create();
    await bridge.ensurePromptPermission('child');
    expect(h.writes).toEqual([]);
    expect(h.stored.permissions).toEqual(PACKAGE);
    h.stored.agent = 'package';
    await bridge.ensurePromptPermission('child');
    expect(h.policy).toHaveBeenCalledWith('package', PACKAGE);
    expect(h.stored.metadata).toEqual({
      other: 'keep',
      [KEY]: { sessionID: 'child', permissions: PACKAGE },
    });
    await bridge.dispose();
  });

  test('failed policy or original-metadata write never installs stale package rules', async () => {
    const h = harness();
    h.stored.agent = 'package';
    const bridge = h.create();
    h.policy.mockRejectedValueOnce(new Error('finalized host unavailable'));
    await expect(bridge.ensurePromptPermission('child')).rejects.toThrow(
      'host unavailable',
    );
    expect(h.writes).toEqual([]);
    const update = h.update as ReturnType<typeof mock>;
    update.mockRejectedValueOnce(new Error('metadata unavailable'));
    await expect(bridge.ensurePromptPermission('child')).rejects.toThrow(
      'metadata unavailable',
    );
    expect(h.writes).toEqual([]);
    await bridge.ensurePromptPermission('child');
    expect(h.stored.permissions).toEqual([...PACKAGE, DENY]);
    await bridge.dispose();
  });

  test('failed replacing write retains the original baseline for retry and restore', async () => {
    const h = harness();
    h.stored.agent = 'package';
    const update = h.update;
    h.session.update = async (input) => {
      if (input.permissions) throw new Error('permission write rejected');
      return update(input);
    };
    const bridge = h.create();
    await expect(bridge.ensurePromptPermission('child')).rejects.toThrow(
      'write rejected',
    );
    expect(h.stored.permissions).toEqual([DENY]);
    expect((h.stored.metadata as Record<string, unknown>)[KEY]).toBeDefined();
    h.session.update = update;
    await bridge.ensurePromptPermission('child');
    h.stored.agent = 'oracle';
    await bridge.ensurePromptPermission('child');
    expect(h.stored.permissions).toEqual([DENY]);
    await bridge.dispose();
  });

  test('malformed stored rules, unknown identity and direct package roots block admission', async () => {
    const h = harness();
    h.stored.agent = 'package';
    const bridge = h.create();
    delete h.stored.parentID;
    await expect(bridge.ensurePromptPermission('child')).rejects.toThrow(
      'direct root',
    );
    await expect(bridge.ensurePromptPermission('missing')).rejects.toThrow(
      'identity unavailable',
    );
    h.stored.parentID = 'parent';
    h.stored.metadata = {
      [KEY]: { sessionID: 'child', permissions: 'invalid' },
    };
    await expect(bridge.ensurePromptPermission('child')).rejects.toThrow(
      'Malformed',
    );
    expect(h.writes).toHaveLength(0);
    await bridge.dispose();
  });

  test('duplicate admissions share a pending write, and disposal stops subsequent writes', async () => {
    const h = harness();
    h.stored.agent = 'package';
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const update = h.update;
    h.session.update = async (input) => {
      if (input.metadata) {
        entered.resolve();
        await gate.promise;
      }
      return update(input);
    };
    const bridge = h.create();
    const a = bridge.ensurePromptPermission('child');
    const b = bridge.ensurePromptPermission('child');
    await entered.promise;
    const disposal = bridge.dispose();
    const observed = Promise.allSettled([a, b]);
    gate.resolve();
    expect(
      (await observed).every((result) => result.status === 'rejected'),
    ).toBe(true);
    await disposal;
    expect(h.writes).toHaveLength(1);
    expect(h.stored.permissions).toEqual([DENY]);
  });
});
