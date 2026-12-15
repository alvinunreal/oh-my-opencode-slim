import { afterAll, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  collectBundledPackages,
  THIRD_PARTY_NOTICES_FILE,
  verifyThirdPartyNotices,
} from '../../scripts/third-party-notices';

const repoRoot = path.resolve(import.meta.dir, '../..');

const fixtures: string[] = [];
afterAll(() => {
  for (const root of fixtures) rmSync(root, { recursive: true, force: true });
});

function createFixture(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), 'omos-third-party-notices-'));
  fixtures.push(root);
  for (const [relativePath, source] of Object.entries(files)) {
    const target = path.join(root, relativePath);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, source);
  }
  return { root, packaged: new Set(Object.keys(files)) };
}

const bundle = [
  "import { z } from 'zod';",
  '// node_modules/.pnpm/@mixmark-io+domino@2.2.0/node_modules/@mixmark-io/domino/lib/Node.js',
  'var Node = {};',
  '// node_modules/.pnpm/turndown@7.2.4/node_modules/turndown/lib/turndown.cjs.js',
  'var TurndownService = {};',
  '// node_modules/@opencode-ai/plugin/node_modules/zod/v4/core/core.js',
  'var core = {};',
  '// node_modules/semver/classes/comparator.js',
  'var Comparator = {};',
  '// src/tools/webfetch.ts',
  'export { Node, TurndownService, core, Comparator, z };',
].join('\n');

const notices = (names: string[]) =>
  [
    '# Third-party notices',
    '',
    ...names.flatMap((name) => [
      `## ${name}`,
      '',
      '```text',
      '## Purpose',
      'license text',
      '```',
      '',
    ]),
  ].join('\n');

describe('third-party notices', () => {
  test('collects the packages inlined into packaged dist bundles', () => {
    const { root, packaged } = createFixture({
      'dist/server/chunks/index-abc123.js': bundle,
      'src/skills/notes.js': '// node_modules/not-packaged-dist/index.js',
    });

    expect(collectBundledPackages(root, packaged)).toEqual([
      '@mixmark-io/domino',
      'semver',
      'turndown',
      'zod',
    ]);
  });

  test('fails when a bundled package has no notice section', () => {
    const { root, packaged } = createFixture({
      'dist/server/chunks/index-abc123.js': bundle,
      [THIRD_PARTY_NOTICES_FILE]: notices(['semver', 'zod']),
    });

    expect(() => verifyThirdPartyNotices(root, packaged)).toThrow(
      'no section for bundled package(s): @mixmark-io/domino, turndown',
    );
  });

  test('does not count headings inside license text as sections', () => {
    const { root, packaged } = createFixture({
      'dist/index.js': '// node_modules/Purpose/index.js\nvar p = 1;',
      [THIRD_PARTY_NOTICES_FILE]: notices(['zod']),
    });

    expect(() => verifyThirdPartyNotices(root, packaged)).toThrow(
      'no section for bundled package(s): Purpose',
    );
  });

  test('collects packages inlined into .mjs and .cjs bundles', () => {
    const { root, packaged } = createFixture({
      'dist/esm/index.mjs': '// node_modules/turndown/lib/turndown.js\nvar t;',
      'dist/cjs/index.cjs': '// node_modules/@scope/pkg/index.js\nvar p;',
      'dist/index.d.ts': '// node_modules/types-only/index.d.ts',
    });

    expect(collectBundledPackages(root, packaged)).toEqual([
      '@scope/pkg',
      'turndown',
    ]);
  });

  test('fails when a bundled package has an empty notice section', () => {
    const { root, packaged } = createFixture({
      'dist/index.js':
        '// node_modules/zod/index.js\n// node_modules/semver/index.js',
      [THIRD_PARTY_NOTICES_FILE]:
        '# Third-party notices\n\n## zod\n\n## semver\n',
    });

    expect(() => verifyThirdPartyNotices(root, packaged)).toThrow(
      'no license text for bundled package(s): semver, zod',
    );
  });

  test('fails when a section has a license line but no license text', () => {
    const { root, packaged } = createFixture({
      'dist/index.js':
        '// node_modules/zod/index.js\n// node_modules/semver/index.js',
      [THIRD_PARTY_NOTICES_FILE]: [
        notices(['semver']),
        '## zod',
        '',
        'License: MIT',
        '',
        '```text',
        '',
        '```',
        '',
      ].join('\n'),
    });

    expect(() => verifyThirdPartyNotices(root, packaged)).toThrow(
      'no license text for bundled package(s): zod',
    );
  });

  test('fails when the notices file is not packaged', () => {
    const { root, packaged } = createFixture({
      'dist/index.js': bundle,
    });

    expect(() => verifyThirdPartyNotices(root, packaged)).toThrow(
      `npm pack artifact is missing ${THIRD_PARTY_NOTICES_FILE}`,
    );
  });

  test('passes when every bundled package has a section', () => {
    const { root, packaged } = createFixture({
      'dist/server/chunks/index-abc123.js': bundle,
      [THIRD_PARTY_NOTICES_FILE]: notices([
        '@mixmark-io/domino',
        'semver',
        'turndown',
        'zod',
      ]),
    });

    expect(() => verifyThirdPartyNotices(root, packaged)).not.toThrow();
  });

  test('the package ships its third-party notices', () => {
    const pkg = JSON.parse(
      readFileSync(path.join(repoRoot, 'package.json'), 'utf8'),
    ) as { files: string[] };

    expect(pkg.files).toContain(THIRD_PARTY_NOTICES_FILE);
    expect(existsSync(path.join(repoRoot, THIRD_PARTY_NOTICES_FILE))).toBe(
      true,
    );
  });
});
