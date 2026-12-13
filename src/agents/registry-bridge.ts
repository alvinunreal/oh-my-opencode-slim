import type { MarketplaceService } from '../marketplace/service';
import type { V2PermissionRule } from '../v2/types';
import type { RegistryHostSnapshot, ResolvedAgentRegistry } from './registry';

/** Private lifecycle seam shared by the plugin factory and the host adapter. */
export interface RegistryFactoryBridge {
  readonly hasSelectedMarketplaceAgents: boolean;
  setMarketplaceSkillReader(reader: () => Promise<readonly string[]>): void;
  verifyMarketplaceSkills(): Promise<void>;
  /** Resolve management state on demand; absent when Marketplace is disabled. */
  readonly getMarketplaceService?: () => Promise<
    Pick<MarketplaceService, 'status' | 'requestReload'>
  >;
  finalize(
    hostSnapshot: RegistryHostSnapshot,
    nativePermissionsByAgent: Readonly<
      Record<string, readonly V2PermissionRule[]>
    >,
  ): ResolvedAgentRegistry;
  requireRegistry(): ResolvedAgentRegistry;
  prepareCommands(config: Record<string, unknown>): void;
  retire(): void;
}
