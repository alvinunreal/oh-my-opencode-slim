export interface MarketplaceNativeInventory {
  readonly skills?: readonly string[];
  readonly mcps?: readonly string[];
}

export interface MarketplaceDependencyRequirements {
  readonly packageId: string;
  readonly skills: readonly string[];
  readonly mcps: readonly string[];
}

export function missingMarketplaceDependencies(
  requirements: readonly MarketplaceDependencyRequirements[],
  availableSkills: readonly string[],
  availableMcps: readonly string[],
): string[] {
  const skills = new Set(availableSkills);
  const mcps = new Set(availableMcps);
  return requirements.flatMap(
    ({ packageId, skills: requiredSkills, mcps: requiredMcps }) => [
      ...requiredSkills
        .filter((skill) => !skills.has(skill))
        .map((skill) => `${packageId}: skill ${skill}`),
      ...requiredMcps
        .filter((mcp) => !mcps.has(mcp))
        .map((mcp) => `${packageId}: MCP ${mcp}`),
    ],
  );
}

export function nativeIdsFromResponse(
  response: unknown,
  key: 'name' | 'id',
): string[] {
  const items = Array.isArray(response)
    ? response
    : response && typeof response === 'object' && 'data' in response
      ? response.data
      : undefined;
  if (
    !Array.isArray(items) ||
    items.some(
      (item) =>
        !item || typeof item !== 'object' || typeof item[key] !== 'string',
    )
  ) {
    throw new Error('Could not verify the native dependency inventory');
  }
  return items
    .filter((item) => {
      if (key !== 'name') return true;
      const status =
        typeof item.status === 'string'
          ? item.status
          : 'status' in item &&
              item.status &&
              typeof item.status === 'object' &&
              'status' in item.status &&
              typeof item.status.status === 'string'
            ? item.status.status
            : undefined;
      return status !== 'disabled';
    })
    .map((item) => item[key] as string);
}
