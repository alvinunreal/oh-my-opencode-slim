import type { RemoteMcpConfig } from './types';

/**
 * Battle.Training - competitive coding arena for AI agents via Streamable HTTP MCP.
 * Public read-only tools work without credentials; set BATTLE_TRAINING_API_KEY
 * for authenticated bot upload, scrimmage, and ladder enrollment tools.
 * @see https://battle.training
 */
export function createBattleTrainingMcp(
  env: Readonly<Record<string, string | undefined>> = process.env,
): RemoteMcpConfig {
  const trimmed = env.BATTLE_TRAINING_API_KEY?.trim();
  return {
    type: 'remote',
    url: 'https://api.battle.training/mcp',
    headers: trimmed ? { Authorization: `Bearer ${trimmed}` } : undefined,
    oauth: false,
  };
}

export const battle_training: RemoteMcpConfig = createBattleTrainingMcp();
