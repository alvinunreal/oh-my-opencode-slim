/**
 * Third-party notice verification (build-contract, scripts-only).
 *
 * The bundles in `dist/` inline every dependency that a build does not mark
 * `--external` (readability, turndown and domino for webfetch, zod in the v2
 * server bundle, semver, lru-cache, ...). Their licenses require the
 * copyright and permission notices to travel with the copies, so the package
 * ships THIRD_PARTY_NOTICES.md with one `## <package>` section per inlined
 * package.
 *
 * Bun marks each inlined module with a `// node_modules/<package>/<file>`
 * comment (pnpm layouts nest it as `node_modules/.pnpm/<id>/node_modules/
 * <package>/...`). This check reads those markers from the packaged dist
 * files and fails when a bundled package has no section, so a new or newly
 * inlined dependency cannot ship without its notice.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

export const THIRD_PARTY_NOTICES_FILE = 'THIRD_PARTY_NOTICES.md';

// Greedy `(?:.*\/)?` makes the capture start after the last `node_modules/`,
// which is the package that owns the file in both flat and pnpm layouts.
const MODULE_MARKER =
  /^\/\/ (?:.*\/)?node_modules\/((?:@[^/\s]+\/)?[^/\s]+)\//gm;

/** Package names inlined into the packaged `dist/**.js` files. */
export function collectBundledPackages(
  repoRoot: string,
  packagedFiles: Set<string>,
): string[] {
  const names = new Set<string>();
  for (const file of packagedFiles) {
    if (!file.startsWith('dist/') || !file.endsWith('.js')) continue;
    const source = readFileSync(path.join(repoRoot, file), 'utf8');
    for (const match of source.matchAll(MODULE_MARKER)) {
      const name = match[1];
      if (name && !name.startsWith('.')) names.add(name);
    }
  }
  return [...names].sort();
}

/** `## <package>` headings outside fenced blocks (license texts use `##`). */
function listNoticeSections(notices: string): Set<string> {
  const sections = new Set<string>();
  let inFence = false;
  for (const line of notices.split('\n')) {
    if (line.startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const heading = /^## (\S+)\s*$/.exec(line);
    if (heading?.[1]) sections.add(heading[1]);
  }
  return sections;
}

/**
 * Fail when the package does not ship THIRD_PARTY_NOTICES.md or when the file
 * has no section for a package that the dist bundles inline.
 *
 * @param repoRoot absolute repository root (the files are read from disk)
 * @param packagedFiles npm pack file list (POSIX paths relative to repoRoot)
 */
export function verifyThirdPartyNotices(
  repoRoot: string,
  packagedFiles: Set<string>,
): void {
  if (!packagedFiles.has(THIRD_PARTY_NOTICES_FILE)) {
    throw new Error(
      `npm pack artifact is missing ${THIRD_PARTY_NOTICES_FILE}; add it to package.json "files"`,
    );
  }

  const sections = listNoticeSections(
    readFileSync(path.join(repoRoot, THIRD_PARTY_NOTICES_FILE), 'utf8'),
  );
  const missing = collectBundledPackages(repoRoot, packagedFiles).filter(
    (name) => !sections.has(name),
  );
  if (missing.length > 0) {
    throw new Error(
      `${THIRD_PARTY_NOTICES_FILE} has no section for bundled package(s): ${missing.join(', ')}. Add each package's license text under a "## <package>" heading.`,
    );
  }
}
