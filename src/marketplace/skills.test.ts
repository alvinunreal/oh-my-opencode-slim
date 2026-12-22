import { describe, expect, test } from 'bun:test';
import {
  missingMarketplaceDependencies,
  nativeIdsFromResponse,
} from './skills';

describe('native marketplace inventory', () => {
  test('reads wrapped and bare native inventories', () => {
    expect(nativeIdsFromResponse({ data: [{ id: 'simplify' }] }, 'id')).toEqual(
      ['simplify'],
    );
    expect(nativeIdsFromResponse([{ name: 'context7' }], 'name')).toEqual([
      'context7',
    ]);
  });

  test('omits disabled MCP servers but retains configured non-disabled states', () => {
    expect(
      nativeIdsFromResponse(
        [
          { name: 'enabled', status: { status: 'connected' } },
          { name: 'pending', status: { status: 'pending' } },
          { name: 'legacy-disabled', status: 'disabled' },
          { name: 'disabled', status: { status: 'disabled' } },
        ],
        'name',
      ),
    ).toEqual(['enabled', 'pending']);
  });

  test('rejects malformed inventories instead of treating them as empty', () => {
    expect(() => nativeIdsFromResponse({ data: [{ id: 1 }] }, 'id')).toThrow(
      'native dependency inventory',
    );
    expect(() => nativeIdsFromResponse({}, 'name')).toThrow(
      'native dependency inventory',
    );
  });

  test('reports missing skills and MCPs with package and dependency type', () => {
    expect(
      missingMarketplaceDependencies(
        [
          {
            packageId: 'team/example',
            skills: ['missing-skill'],
            mcps: ['missing-mcp'],
          },
        ],
        ['installed-skill'],
        ['installed-mcp'],
      ),
    ).toEqual([
      'team/example: skill missing-skill',
      'team/example: MCP missing-mcp',
    ]);
  });
});
