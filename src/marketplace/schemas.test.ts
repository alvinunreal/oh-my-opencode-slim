import { describe, expect, spyOn, test } from 'bun:test';
import {
  ActivatedMarketplaceBuiltinSchema,
  MARKETPLACE_ROUTING_LINE_MAX_LENGTH,
  MARKETPLACE_TOOL_NAMES,
  MarketplaceAgentManifestSchema,
  MarketplaceAgentManifestSummaryV2Schema,
  MarketplaceAgentManifestSummaryV3Schema,
  MarketplaceBuiltinSchema,
  MarketplaceModelCandidateSchema,
  MarketplacePackageManifestSchema,
  MarketplacePackageManifestV3Schema,
  MarketplaceVersionSchema,
  resolveMarketplaceBuiltin,
} from './schemas';

const common = {
  schemaVersion: 2 as const,
  id: 'community/example',
  version: '1.0.0',
  displayName: 'Example',
  description: 'An example package',
  agentName: 'example',
  prompt: 'Follow these instructions.',
  author: { name: 'Example Community' },
  tags: ['example'],
  license: 'MIT',
  compatibility: { plugin: '>=3.0.0-beta.3 <4.0.0' },
  routing: {
    description: 'Explore example code.',
    when: 'When exploration is needed.',
    keywords: ['example'],
  },
  skills: [],
  mcps: [],
  tools: [],
  model: { source: 'explicit' as const, candidates: ['provider/model'] },
};

const commonV3 = {
  ...common,
  schemaVersion: 3 as const,
  routing: {
    lane: 'Bounded implementation work.',
    stats: ['Fast execution', 'Low context overhead'],
    delegateWhen: ['The task has a clear implementation boundary.'],
    avoid: ['Architecture decisions'],
    additionalInstructions: ['Report changed files and validation.'],
  },
};

function withoutPrompt<T extends { prompt: string }>(manifest: T) {
  const { prompt, ...summary } = manifest;
  void prompt;
  return summary;
}

describe('agents-only marketplace manifest schemas', () => {
  test('accepts explicit execute and the complete tool list in V2 and V3', () => {
    for (const base of [common, commonV3]) {
      for (const tools of [['execute'], [...MARKETPLACE_TOOL_NAMES]]) {
        expect(
          MarketplacePackageManifestSchema.parse({ ...base, tools }).tools,
        ).toEqual(tools);
      }
      for (const tools of [['execute', 'execute'], ['unknown-tool']]) {
        expect(
          MarketplacePackageManifestSchema.safeParse({ ...base, tools })
            .success,
        ).toBe(false);
      }
    }
  });

  test('rejects non-canonical semantic-version aliases', () => {
    expect(MarketplaceVersionSchema.safeParse('v1.0.0').success).toBe(false);
    expect(
      MarketplacePackageManifestSchema.safeParse({
        ...common,
        version: 'v1.0.0',
      }).success,
    ).toBe(false);
  });

  test('validates explicit provider/model IDs while preserving model-name spaces', () => {
    for (const candidate of [
      'missing-provider',
      '/model',
      'provider/',
      'provider name/model',
    ]) {
      expect(MarketplaceModelCandidateSchema.safeParse(candidate).success).toBe(
        false,
      );
      expect(
        MarketplaceModelCandidateSchema.safeParse({ id: candidate }).success,
      ).toBe(false);
    }
    for (const candidate of [
      'provider/model name',
      'provider/nested/model name',
      { id: 'provider/model name with spaces' },
      { id: 'provider/nested/model name', variant: 'fast' },
    ]) {
      expect(MarketplaceModelCandidateSchema.safeParse(candidate).success).toBe(
        true,
      );
    }
  });

  test('rejects line breaks in rendered descriptions, skills, and MCP names', () => {
    const cases = [
      {
        schema: MarketplacePackageManifestSchema,
        value: common,
      },
      {
        schema: MarketplacePackageManifestV3Schema,
        value: commonV3,
      },
    ];
    const invalidChanges = [
      { description: 'first\r\nsecond' },
      { skills: ['skill\nname'] },
      { mcps: ['mcp\rname'] },
    ];

    for (const { schema, value } of cases) {
      for (const change of invalidChanges) {
        expect(schema.safeParse({ ...value, ...change }).success).toBe(false);
      }
    }

    for (const [field, text] of [
      ['description', 'first\nsecond'],
      ['when', 'first\rsecond'],
    ] as const) {
      expect(
        MarketplacePackageManifestSchema.safeParse({
          ...common,
          routing: { ...common.routing, [field]: text },
        }).success,
      ).toBe(false);
      expect(
        MarketplaceAgentManifestSummaryV2Schema.safeParse({
          ...withoutPrompt(common),
          routing: { ...common.routing, [field]: text },
        }).success,
      ).toBe(false);
    }
  });

  test('accepts valid single-line rendered values and multiline prompt/metadata', () => {
    const manifest = {
      ...common,
      prompt: 'First line.\nSecond line.',
      tags: ['tag\nmetadata'],
      author: { name: 'Author\nmetadata' },
      model: {
        source: 'explicit' as const,
        candidates: [
          'provider/model name with spaces',
          { id: 'provider/nested/model name', variant: 'fast' },
        ],
      },
    };
    expect(MarketplacePackageManifestSchema.safeParse(manifest).success).toBe(
      true,
    );
    expect(
      MarketplaceAgentManifestSummaryV2Schema.safeParse(withoutPrompt(manifest))
        .success,
    ).toBe(true);
    const manifestV3 = {
      ...manifest,
      schemaVersion: 3 as const,
      routing: commonV3.routing,
    };
    expect(
      MarketplacePackageManifestV3Schema.safeParse(manifestV3).success,
    ).toBe(true);
    expect(
      MarketplaceAgentManifestSummaryV3Schema.safeParse(
        withoutPrompt(manifestV3),
      ).success,
    ).toBe(true);
  });

  test('preserves prompt bytes in V2/V3 and rejects whitespace-only prompts', () => {
    const prompts = [
      '  first line\r\n    indented line\r\n',
      '\tstart\nend  \n',
    ];
    const variants = [
      {
        schema: MarketplacePackageManifestSchema,
        value: common,
      },
      {
        schema: MarketplacePackageManifestV3Schema,
        value: commonV3,
      },
    ];

    for (const prompt of prompts) {
      for (const { schema, value } of variants) {
        const parsed = schema.parse({ ...value, prompt });
        expect(parsed.prompt).toBe(prompt);
      }
    }
    for (const { schema, value } of variants) {
      expect(schema.safeParse({ ...value, prompt: ' \t\r\n ' }).success).toBe(
        false,
      );
    }
  });

  test('accepts standalone and single-builtin extension agents', () => {
    expect(MarketplaceAgentManifestSchema.safeParse(common).success).toBe(true);
    expect(
      MarketplaceAgentManifestSchema.safeParse({
        ...common,
        extends: { builtin: 'explorer', promptMode: 'append' },
        model: { source: 'builtin' },
      }).success,
    ).toBe(true);
    expect(
      MarketplacePackageManifestSchema.safeParse({
        ...common,
        extends: {
          builtin: 'explorer',
          promptMode: 'append',
          extra: true,
        },
      }).success,
    ).toBe(false);
  });

  test('accepts v3 routing and keeps the manifest union version-aware', () => {
    expect(MarketplacePackageManifestV3Schema.safeParse(commonV3).success).toBe(
      true,
    );
    expect(MarketplaceAgentManifestSchema.safeParse(commonV3).success).toBe(
      true,
    );
    expect(
      MarketplacePackageManifestSchema.safeParse({
        ...common,
        schemaVersion: 3,
        routing: commonV3.routing,
      }).success,
    ).toBe(true);
  });

  test('allows live routing text up to the exported 256-character limit', () => {
    expect(MARKETPLACE_ROUTING_LINE_MAX_LENGTH).toBe(256);
    expect(
      MarketplacePackageManifestV3Schema.safeParse({
        ...commonV3,
        routing: {
          ...commonV3.routing,
          delegateWhen: ['x'.repeat(170)],
        },
      }).success,
    ).toBe(true);
    expect(
      MarketplacePackageManifestV3Schema.safeParse({
        ...commonV3,
        routing: {
          ...commonV3.routing,
          delegateWhen: ['x'.repeat(MARKETPLACE_ROUTING_LINE_MAX_LENGTH + 1)],
        },
      }).success,
    ).toBe(false);
  });

  test('rejects invalid v3 routing values and publisher-authored policy fields', () => {
    const invalidCases = [
      { routing: { ...commonV3.routing, lane: 'line\nwrapped' } },
      {
        routing: {
          ...commonV3.routing,
          lane: 'x'.repeat(MARKETPLACE_ROUTING_LINE_MAX_LENGTH + 1),
        },
      },
      {
        routing: { ...commonV3.routing, stats: ['duplicate', 'duplicate'] },
      },
      { routing: { ...commonV3.routing, stats: [] } },
      { routing: { ...commonV3.routing, delegateWhen: [] } },
      { routing: { ...commonV3.routing, avoid: [] } },
      {
        routing: {
          ...commonV3.routing,
          additionalInstructions: Array.from({ length: 9 }, () => 'x'),
        },
      },
      {
        extends: { builtin: 'explorer', promptMode: 'replace' },
      },
      { permission: { read: 'allow' } },
      { capabilities: ['read'] },
    ];

    for (const invalid of invalidCases) {
      expect(
        MarketplacePackageManifestV3Schema.safeParse({
          ...commonV3,
          ...invalid,
        }).success,
      ).toBe(false);
    }
  });

  test('rejects extension-only builtin model policy for standalone agents', () => {
    expect(
      MarketplaceAgentManifestSchema.safeParse({
        ...common,
        model: { source: 'builtin' },
      }).success,
    ).toBe(false);
  });

  test('requires extends for builtin model policy in both summary schemas', () => {
    const { prompt: _prompt, ...summary } = common;
    const { prompt: _promptV3, ...summaryV3 } = commonV3;
    void _prompt;
    void _promptV3;
    expect(
      MarketplaceAgentManifestSummaryV2Schema.safeParse({
        ...summary,
        model: { source: 'builtin' },
      }).success,
    ).toBe(false);
    expect(
      MarketplaceAgentManifestSummaryV2Schema.safeParse({
        ...summary,
        model: { source: 'builtin' },
        extends: { builtin: 'explorer', promptMode: 'append' },
      }).success,
    ).toBe(true);
    expect(
      MarketplaceAgentManifestSummaryV3Schema.safeParse({
        ...summaryV3,
        model: { source: 'builtin' },
      }).success,
    ).toBe(false);
    expect(
      MarketplaceAgentManifestSummaryV3Schema.safeParse({
        ...summaryV3,
        model: { source: 'builtin' },
        extends: { builtin: 'explorer', promptMode: 'append' },
      }).success,
    ).toBe(true);
  });

  test('rejects executable, duplicate, and unknown manifest fields', () => {
    expect(
      MarketplacePackageManifestSchema.safeParse({
        ...common,
        scripts: { install: 'rm -rf /' },
      }).success,
    ).toBe(false);
    expect(
      MarketplacePackageManifestSchema.safeParse({
        ...common,
        id: 'Community/Example',
      }).success,
    ).toBe(false);
    expect(
      MarketplacePackageManifestSchema.safeParse({
        ...common,
        tools: ['read', 'read'],
      }).success,
    ).toBe(false);
    expect(
      MarketplacePackageManifestSchema.safeParse({
        ...common,
        unknownField: true,
      }).success,
    ).toBe(false);
  });
});

let dynamicImportCounter = 0;

describe('legacy marketplace builtin names', () => {
  test('stored manifests stay byte-faithful; activation maps to the merged role', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // Store layer: byte-faithful, so bundle digests stay stable.
      expect(MarketplaceBuiltinSchema.parse('librarian')).toBe('librarian');
      expect(MarketplaceBuiltinSchema.parse('explorer')).toBe('explorer');
      expect(MarketplaceBuiltinSchema.safeParse('unknown-role').success).toBe(
        false,
      );
      // Activation layer: legacy names resolve to the merged role.
      expect(ActivatedMarketplaceBuiltinSchema.parse('librarian')).toBe(
        'explorer',
      );
      expect(ActivatedMarketplaceBuiltinSchema.parse('explorer')).toBe(
        'explorer',
      );
      expect(
        ActivatedMarketplaceBuiltinSchema.safeParse('unknown-role').success,
      ).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  test('warns exactly once per process when the rename applies', async () => {
    // The once-per-process guard is module state shared across the whole
    // test process; a cache-busted import observes it from a fresh start.
    const fresh = (await import(
      `./schemas.js?librarian-rename=${dynamicImportCounter++}`
    )) as typeof import('./schemas.js');
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(fresh.MarketplaceBuiltinSchema.parse('librarian')).toBe(
        'librarian',
      );
      expect(warn).not.toHaveBeenCalled();
      expect(fresh.ActivatedMarketplaceBuiltinSchema.parse('librarian')).toBe(
        'explorer',
      );
      expect(fresh.ActivatedMarketplaceBuiltinSchema.parse('librarian')).toBe(
        'explorer',
      );
      expect(fresh.ActivatedMarketplaceBuiltinSchema.parse('explorer')).toBe(
        'explorer',
      );
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain(
        "'librarian' was merged into 'explorer'",
      );
    } finally {
      warn.mockRestore();
    }
  });

  test('prototype-named builtins pass through unchanged, without a rename warning', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const name of [
        'toString',
        'constructor',
        '__proto__',
        'hasOwnProperty',
      ]) {
        expect(resolveMarketplaceBuiltin(name)).toBe(name);
        expect(ActivatedMarketplaceBuiltinSchema.safeParse(name).success).toBe(
          false,
        );
      }
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
