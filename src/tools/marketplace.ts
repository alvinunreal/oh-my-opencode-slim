import { resolve } from 'node:path';
import { z } from 'zod';
import { retryMarketplaceLeases } from '../marketplace/lease';
import type { MarketplaceService } from '../marketplace/service';
import type { MarketplaceNativeInventory } from '../marketplace/skills';
import type { StoredMarketplacePackage } from '../marketplace/store';
import { normalizeAgentName } from '../utils/agent-variant';
import type { ToolDefinition } from './types';

const INSPECT_ACTIONS = [
  'list',
  'show',
  'verify',
  'status',
  'request_reload',
] as const;
const MANAGE_ACTIONS = [
  'install',
  'import',
  'update',
  'update_file',
  'uninstall',
  'enable',
  'disable',
] as const;

function summarizePackage(stored: StoredMarketplacePackage) {
  return {
    id: stored.manifest.id,
    version: stored.manifest.version,
    name: stored.manifest.displayName,
    source: stored.source,
    digest: stored.digest,
  };
}

export interface MarketplaceToolOptions {
  readonly service: () => Promise<MarketplaceService>;
  readonly orchestratorIdentities?: ReadonlySet<string>;
  readonly getOrchestratorIdentities?: () => ReadonlySet<string>;
  readonly cwd?: string;
  readonly readSkillIds?: () => Promise<readonly string[]>;
  readonly readMcpIds?: () => Promise<readonly string[]>;
}

export function resolveFinalizedOrchestratorIdentities(input: {
  readonly agentNames: readonly string[];
  readonly identities: Readonly<Record<string, string>>;
}): ReadonlySet<string> {
  const ownersByIdentity = new Map<string, Set<string>>();
  const addOwner = (identity: string, owner: string) => {
    const normalizedIdentity = normalizeAgentName(identity);
    const owners =
      ownersByIdentity.get(normalizedIdentity) ?? new Set<string>();
    owners.add(owner);
    ownersByIdentity.set(normalizedIdentity, owners);
  };

  for (const agentName of input.agentNames) {
    const displayIdentity = input.identities[agentName] ?? agentName;
    addOwner(agentName, agentName);
    addOwner(displayIdentity, agentName);
  }

  return new Set(
    [...ownersByIdentity]
      .filter(([, owners]) => {
        const [owner] = owners;
        return owners.size === 1 && owner === 'orchestrator';
      })
      .map(([identity]) => identity),
  );
}

function assertOrchestrator(
  agent: string | undefined,
  identities: ReadonlySet<string>,
  getOrchestratorIdentities?: () => ReadonlySet<string>,
): void {
  let allowedIdentities = identities;
  try {
    if (getOrchestratorIdentities) {
      allowedIdentities = getOrchestratorIdentities();
    }
  } catch {
    throw new Error(
      'Marketplace tools are unavailable until the agent registry is finalized',
    );
  }
  if (!agent || !allowedIdentities.has(normalizeAgentName(agent))) {
    throw new Error('Marketplace tools are available only to the orchestrator');
  }
}

function targetSchema() {
  return z
    .string()
    .trim()
    .min(1)
    .describe('Nonblank package ID, selector, or bundle path');
}

const MARKETPLACE_INSPECT_ARGS = {
  action: z.enum(INSPECT_ACTIONS).describe('Inspection action'),
  target: z.string().optional().describe('Package ID for show/verify'),
};

const MARKETPLACE_MANAGE_ARGS = {
  action: z.enum(MANAGE_ACTIONS).describe('Management action'),
  target: targetSchema(),
  acknowledge_other_projects: z
    .boolean()
    .optional()
    .describe(
      'Must be true for global uninstall; confirms other projects are not inspected',
    ),
  scope: z
    .enum(['project', 'user'])
    .optional()
    .describe('Activation scope; defaults to project'),
};

export function createMarketplaceTools(options: MarketplaceToolOptions): {
  marketplace_inspect: ToolDefinition;
  marketplace_manage: ToolDefinition;
} {
  const identities = options.getOrchestratorIdentities
    ? new Set<string>()
    : new Set([
        'orchestrator',
        ...[...(options.orchestratorIdentities ?? [])].map(normalizeAgentName),
      ]);
  const marketplace_inspect = {
    description:
      'Inspect marketplace packages and runtime status. request_reload reports whether a host reload is required; it never reloads the host.',
    args: MARKETPLACE_INSPECT_ARGS,
    async execute(args, context) {
      assertOrchestrator(
        context?.agent,
        identities,
        options.getOrchestratorIdentities,
      );
      if (args.action === 'show' && !args.target?.trim()) {
        throw new Error('show requires a nonblank target');
      }
      if (
        args.action !== 'show' &&
        args.action !== 'verify' &&
        args.target !== undefined
      ) {
        throw new Error(`${args.action} does not accept a target`);
      }
      context?.abort?.throwIfAborted();
      const service = await options.service();
      let inventory: MarketplaceNativeInventory | undefined;
      if (args.action === 'status' || args.action === 'request_reload') {
        const [skills, mcps] = await Promise.all([
          options.readSkillIds?.().catch(() => undefined),
          options.readMcpIds?.().catch(() => undefined),
        ]);
        inventory = {
          ...(skills === undefined ? {} : { skills }),
          ...(mcps === undefined ? {} : { mcps }),
        };
      }
      return retryMarketplaceLeases(() => {
        switch (args.action) {
          case 'list':
            return JSON.stringify(
              service.list().map(summarizePackage),
              null,
              2,
            );
          case 'show':
            return JSON.stringify(
              service.show(args.target?.trim() ?? ''),
              null,
              2,
            );
          case 'verify':
            return JSON.stringify(service.verify(args.target?.trim()), null, 2);
          case 'status':
            return JSON.stringify(service.status(inventory), null, 2);
          case 'request_reload':
            return JSON.stringify(service.requestReload(inventory), null, 2);
        }
      }, context?.abort);
    },
  } satisfies ToolDefinition<typeof MARKETPLACE_INSPECT_ARGS>;

  const marketplace_manage = {
    description:
      'Manage marketplace desired disk state. Mutations never change the live agent registry; use request_reload to learn whether the host must be restarted.',
    args: MARKETPLACE_MANAGE_ARGS,
    async execute(args, context) {
      assertOrchestrator(
        context?.agent,
        identities,
        options.getOrchestratorIdentities,
      );
      const target = args.target.trim();
      if (!target)
        throw new Error('marketplace_manage requires a nonblank target');
      if (
        args.scope !== undefined &&
        args.action !== 'enable' &&
        args.action !== 'disable'
      ) {
        throw new Error('scope is only supported by enable and disable');
      }
      const acknowledgeOtherProjects = args.acknowledge_other_projects === true;
      if (args.action === 'uninstall' && !acknowledgeOtherProjects) {
        throw new Error(
          'uninstall requires acknowledge_other_projects: true because other projects are not inspected',
        );
      }
      context?.abort?.throwIfAborted();
      const service = await options.service();
      const cwd = options.cwd ?? service.projectDir;
      const executeAction = async () => {
        let result: unknown;
        switch (args.action) {
          case 'install':
            result = summarizePackage(
              await service.installRemote(target, context?.abort),
            );
            break;
          case 'import':
            result = summarizePackage(service.importFile(resolve(cwd, target)));
            break;
          case 'update':
            result = summarizePackage(
              await service.updateRemote(target, context?.abort),
            );
            break;
          case 'update_file':
            result = summarizePackage(service.updateFile(resolve(cwd, target)));
            break;
          case 'uninstall':
            result = service.uninstallGlobal(target, acknowledgeOtherProjects);
            break;
          case 'enable':
            service.enable(target, args.scope ?? 'project');
            result = { enabled: true };
            break;
          case 'disable':
            service.disable(target, args.scope ?? 'project');
            result = { enabled: false };
            break;
        }
        return JSON.stringify(result, null, 2);
      };
      return args.action === 'install' || args.action === 'update'
        ? executeAction()
        : retryMarketplaceLeases(executeAction, context?.abort);
    },
  } satisfies ToolDefinition<typeof MARKETPLACE_MANAGE_ARGS>;
  return { marketplace_inspect, marketplace_manage };
}
