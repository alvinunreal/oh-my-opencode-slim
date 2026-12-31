import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyPackagedImportClosure } from './package-imports';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const distDir = path.join(repoRoot, 'dist');

const suspiciousPathPatterns = [
  /\/Users\/[^\s'"`]+(?:node_modules|oh-my-opencode-slim)[^\s'"`]*/,
  /\/home\/[^\s'"`]+(?:node_modules|oh-my-opencode-slim)[^\s'"`]*/,
];
const suspiciousImportPatterns = [
  /from\s+["']vscode-jsonrpc\/node["']/,
  /(?:from\s*|import\s*\()\s*['"]@opencode-ai\/(?:plugin|sdk)(?:\/|['"])/,
];

const packagedRequiredFiles = [
  'package.json',
  'README.md',
  'LICENSE',
  'THIRD_PARTY_NOTICES.md',
  'dist/index.js',
  'dist/plugin.d.ts',
  'dist/server/index.js',
  'dist/tui2.js',
  'dist/v2/tui.d.ts',
  'dist/cli/index.js',
  'dist/marketplace-contract/index.js',
  'dist/marketplace-contract/index.d.ts',
  'oh-my-opencode-slim.schema.json',
  'src/companion/companion-manifest.json',
  'src/skills/simplify/SKILL.md',
  'src/skills/codemap/SKILL.md',
  'src/skills/clonedeps/SKILL.md',
  'src/skills/deepwork/SKILL.md',
  'src/skills/verification-planning/SKILL.md',
  'src/skills/reflect/SKILL.md',
  'src/skills/oh-my-opencode-slim/SKILL.md',
  'src/skills/worktrees/SKILL.md',
];

function fail(message: string): never {
  throw new Error(message);
}

function run(command: string, args: string[], options: { cwd?: string } = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr].filter(Boolean).join('\n');
    fail(
      `Command failed: ${command} ${args.join(' ')}${detail ? `\n${detail}` : ''}`,
    );
  }

  return result.stdout.trim();
}

type PackEntry = {
  filename?: string;
  files?: Array<{ path: string }>;
};

function parsePackJson(output: string): PackEntry[] {
  // npm pack --json historically emitted an array of entries; npm >= 12
  // emits an object keyed by package name. Accept both shapes.
  const arrayStart = output.indexOf('[');
  const objectStart = output.indexOf('{');

  if (arrayStart !== -1 && (objectStart === -1 || arrayStart < objectStart)) {
    const end = output.lastIndexOf(']');
    if (end === -1 || end < arrayStart) {
      fail(`Could not locate npm pack JSON output:\n${output}`);
    }
    return JSON.parse(output.slice(arrayStart, end + 1)) as PackEntry[];
  }

  const end = output.lastIndexOf('}');
  if (objectStart === -1 || end === -1 || end < objectStart) {
    fail(`Could not locate npm pack JSON output:\n${output}`);
  }
  const parsed = JSON.parse(output.slice(objectStart, end + 1)) as Record<
    string,
    PackEntry | PackEntry[]
  >;
  return Object.values(parsed).flat() as PackEntry[];
}

function walkFiles(dir: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) return walkFiles(fullPath);
    return [fullPath];
  });
}

function verifyDistHasNoLeakedPaths() {
  console.log('Checking dist for leaked machine paths...');
  const files = walkFiles(distDir).filter((file) =>
    /\.(?:js|d\.ts|map|json)$/.test(file),
  );

  const leaks: string[] = [];
  for (const file of files) {
    const content = readFileSync(file, 'utf8');
    for (const pattern of suspiciousPathPatterns) {
      const match = content.match(pattern);
      if (!match) continue;
      leaks.push(`${path.relative(repoRoot, file)}: ${match[0]}`);
    }
    for (const pattern of suspiciousImportPatterns) {
      const match = content.match(pattern);
      if (!match) continue;
      leaks.push(`${path.relative(repoRoot, file)}: ${match[0]}`);
    }
  }

  if (leaks.length > 0) {
    fail(
      `Built artifact contains forbidden paths or retired SDK imports:\n${leaks.join('\n')}`,
    );
  }
}

function verifyThirdPartyNoticeVersions() {
  console.log('Checking third-party notice versions against bun.lock...');
  const notices = readFileSync(
    path.join(repoRoot, 'THIRD_PARTY_NOTICES.md'),
    'utf8',
  );
  const lockfile = readFileSync(path.join(repoRoot, 'bun.lock'), 'utf8');

  // Section headings look like `## name (1.2.3; also 1.0.0 ...) - License`.
  const headingPattern = /^## (\S+) \(([^)]*)\) - /gm;
  const stale: string[] = [];
  let sections = 0;
  for (const match of notices.matchAll(headingPattern)) {
    sections++;
    const [, name, versionText] = match;
    const versions = versionText.match(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/g);
    if (!versions) {
      stale.push(`${name}: no version in notice heading`);
      continue;
    }
    for (const version of versions) {
      if (!lockfile.includes(`"${name}@${version}"`)) {
        stale.push(`${name}@${version}`);
      }
    }
  }

  if (sections === 0) {
    fail('THIRD_PARTY_NOTICES.md has no dependency sections');
  }
  if (stale.length > 0) {
    fail(
      `THIRD_PARTY_NOTICES.md lists versions not resolved in bun.lock; regenerate the notices:\n${stale.join('\n')}`,
    );
  }
}

function packArtifact() {
  console.log('Packing npm artifact...');
  const output = run('npm', ['pack', '--json', '--ignore-scripts'], {
    cwd: repoRoot,
  });
  const parsed = parsePackJson(output);
  const tarball = parsed[0]?.filename;

  if (!tarball) {
    fail(`npm pack did not return a tarball filename:\n${output}`);
  }

  const packagedFiles = new Set(
    (parsed[0]?.files ?? []).map((file) => file.path),
  );
  for (const requiredFile of packagedRequiredFiles) {
    if (!packagedFiles.has(requiredFile)) {
      fail(`npm pack artifact is missing required file: ${requiredFile}`);
    }
  }

  for (const file of packagedFiles) {
    if (
      /^dist\/(?:server\/)?(?:tui\.js|chunks\/(?:orchestrator-wake|background-job-terminal-gate|task-revive|admission-runtime)-)/.test(
        file,
      )
    ) {
      fail(`npm pack artifact contains retired OpenCode 1 code: ${file}`);
    }
  }

  verifyPackagedImportClosure(repoRoot, packagedFiles);
  return path.join(repoRoot, tarball);
}

function verifyFreshInstall(tarballPath: string) {
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'omos-release-'));

  try {
    console.log('Installing packed artifact into clean temp project...');
    const installDir = path.join(tempRoot, 'install');
    const tarballTarget = path.join(tempRoot, path.basename(tarballPath));

    copyFileSync(tarballPath, tarballTarget);
    mkdirSync(installDir, { recursive: true });
    writeFileSync(
      path.join(installDir, 'package.json'),
      JSON.stringify(
        { name: 'verify-release-artifact', private: true },
        null,
        2,
      ),
    );
    run('bun', ['add', '--ignore-scripts', tarballTarget], {
      cwd: installDir,
    });

    for (const retired of ['@opencode-ai/plugin', '@opencode-ai/sdk']) {
      if (existsSync(path.join(installDir, 'node_modules', retired))) {
        fail(`Installed runtime still includes the retired SDK: ${retired}`);
      }
    }

    const installedEntry = path.join(
      installDir,
      'node_modules',
      'oh-my-opencode-slim',
      'dist',
      'index.js',
    );
    const installedEntryContent = readFileSync(installedEntry, 'utf8');
    for (const pattern of suspiciousPathPatterns) {
      const match = installedEntryContent.match(pattern);
      if (match) {
        fail(
          `Installed package still contains machine-specific path: ${match[0]}`,
        );
      }
    }

    const smokeScript = [
      "import pkg from 'oh-my-opencode-slim';",
      "if (pkg?.id !== 'oh-my-opencode-slim') throw new Error('default export has an unexpected plugin id');",
      "if (typeof pkg.setup !== 'function' || 'server' in pkg) throw new Error('expected the OpenCode 2 setup contract');",
      "console.log('package loads');",
      'process.exit(0);',
    ].join('\n');
    console.log('Importing installed package entrypoint...');
    run('node', ['--input-type=module', '--eval', smokeScript], {
      cwd: installDir,
    });

    const tuiSmokeScript = [
      "import pkg from 'oh-my-opencode-slim/tui';",
      "if (pkg?.id !== 'oh-my-opencode-slim:tui') throw new Error('TUI export has an unexpected plugin id');",
      "if ('tui' in pkg) throw new Error('TUI export exposes a legacy factory');",
      "if (typeof pkg.setup !== 'function') throw new Error('TUI export is missing its v2 setup factory');",
      "console.log('TUI package loads');",
      'process.exit(0);',
    ].join('\n');
    console.log('Importing installed TUI entrypoint...');
    run('bun', ['--eval', tuiSmokeScript], { cwd: installDir });

    // v2 hosts install this package with `subpaths: ["server", ""]`; the
    // exports map must resolve ./server to the self-contained bundle.
    const serverSmokeScript = [
      "import pkg from 'oh-my-opencode-slim/server';",
      "if (pkg?.id !== 'oh-my-opencode-slim') throw new Error('server export has an unexpected plugin id');",
      "if ('server' in pkg) throw new Error('server export exposes a legacy factory');",
      "if (typeof pkg.setup !== 'function') throw new Error('server export is missing a v2 setup factory');",
      "console.log('server package loads');",
      'process.exit(0);',
    ].join('\n');
    console.log('Importing installed server subpath entrypoint...');
    run('node', ['--input-type=module', '--eval', serverSmokeScript], {
      cwd: installDir,
    });

    const marketplaceContractSmokeScript = [
      'import {',
      '  MarketplacePackageBundleV2Schema,',
      '  createMarketplaceRegistryEntry,',
      '  createMarketplaceRegistryIndex,',
      '  digestMarketplaceBundle,',
      '  parseMarketplaceRegistryIndex,',
      '  validateMarketplaceRegistryEntry,',
      "} from 'oh-my-opencode-slim/marketplace-contract';",
      'const bundle = {',
      '  manifest: {',
      '    schemaVersion: 2,',
      "    id: 'community/contract-agent',",
      "    version: '1.0.0',",
      "    displayName: 'Contract agent',",
      "    description: 'A contract test agent.',",
      "    agentName: 'contract-agent',",
      "    prompt: 'Package prompt.',",
      '    routing: {',
      "      description: 'Contract routing description.',",
      "      when: 'The contract task matches.',",
      "      keywords: ['contract'],",
      '    },',
      '    skills: [],',
      '    mcps: [],',
      '    tools: [],',
      "    author: { name: 'Community' },",
      "    tags: ['contract'],",
      "    license: 'MIT',",
      "    compatibility: { plugin: '>=3.0.0-beta.3 <4.0.0' },",
      "    model: { source: 'explicit', candidates: ['provider/model'] },",
      "    extends: { builtin: 'explorer', promptMode: 'append' },",
      '  },',
      '};',
      'const parsedBundle = MarketplacePackageBundleV2Schema.parse(bundle);',
      'const digest = digestMarketplaceBundle(parsedBundle);',
      'const entry = createMarketplaceRegistryEntry(parsedBundle);',
      "if (entry.digest.value !== digest) throw new Error('registry entry digest does not match the bundle');",
      'validateMarketplaceRegistryEntry(entry, parsedBundle);',
      'const index = createMarketplaceRegistryIndex([entry]);',
      'const parsedIndex = parseMarketplaceRegistryIndex(index);',
      "if (parsedIndex.entries[0]?.id !== entry.id) throw new Error('registry index did not retain the package entry');",
      "console.log('marketplace contract package parses, digests, and validates registry data');",
      'process.exit(0);',
    ].join('\n');
    console.log('Importing installed marketplace contract subpath...');
    run(
      'node',
      ['--input-type=module', '--eval', marketplaceContractSmokeScript],
      { cwd: installDir },
    );

    const marketplaceContractTypesPath = path.join(
      installDir,
      'marketplace-contract-types-smoke.mts',
    );
    writeFileSync(
      marketplaceContractTypesPath,
      [
        "import { MarketplacePackageBundleV2Schema } from 'oh-my-opencode-slim/marketplace-contract';",
        "import type { MarketplacePackageBundle } from 'oh-my-opencode-slim/marketplace-contract';",
        'const bundle: MarketplacePackageBundle = {',
        '  manifest: {',
        '    schemaVersion: 2,',
        "    id: 'community/contract-agent',",
        "    version: '1.0.0',",
        "    displayName: 'Contract agent',",
        "    description: 'A contract test agent.',",
        "    agentName: 'contract-agent',",
        "    prompt: 'Package prompt.',",
        '    routing: {',
        "      description: 'Contract routing description.',",
        "      when: 'The contract task matches.',",
        "      keywords: ['contract'],",
        '    },',
        '    skills: [],',
        '    mcps: [],',
        '    tools: [],',
        "    author: { name: 'Community' },",
        "    tags: ['contract'],",
        "    license: 'MIT',",
        "    compatibility: { plugin: '>=3.0.0-beta.3 <4.0.0' },",
        "    model: { source: 'explicit', candidates: ['provider/model'] },",
        "    extends: { builtin: 'explorer', promptMode: 'append' },",
        '  },',
        '};',
        'MarketplacePackageBundleV2Schema.parse(bundle);',
        '// @ts-expect-error Incomplete manifests are not package bundles.',
        'const invalidBundle: MarketplacePackageBundle = { manifest: {} };',
        'void invalidBundle;',
      ].join('\n'),
    );
    console.log('Checking installed marketplace contract declarations...');
    run(
      process.execPath,
      [
        path.join(repoRoot, 'node_modules/typescript/bin/tsc'),
        '--noEmit',
        '--module',
        'NodeNext',
        '--moduleResolution',
        'NodeNext',
        '--target',
        'ES2022',
        marketplaceContractTypesPath,
      ],
      { cwd: installDir },
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

function cleanupTarball(tarballPath: string) {
  rmSync(tarballPath, { force: true });
}

function main() {
  verifyDistHasNoLeakedPaths();
  verifyThirdPartyNoticeVersions();
  const tarballPath = packArtifact();
  try {
    verifyFreshInstall(tarballPath);
  } finally {
    cleanupTarball(tarballPath);
  }
  console.log('Release artifact verification passed.');
}

main();
