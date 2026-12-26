import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const BREAKING_HEADER_RE = /^[a-zA-Z0-9_-]+(?:\([^)]+\))?!:/;
const BREAKING_FOOTER_RE = /^BREAKING[ -]CHANGE:/m;
const SEMVER_CORE_RE = /^v?(\d+)\.(\d+)\.(\d+)(-.+)?$/;
const STABLE_RELEASE_TAG_RE = /^v\d+\.\d+\.\d+$/;
const VERSION_FILES = [
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
];

/**
 * Pick the first stable `vX.Y.Z` tag (excluding prerelease tags like
 * `v4.0.0-beta.0`) from a version-descending tag list.
 *
 * @param {readonly string[]} tags
 * @returns {string | null}
 */
export function selectLatestStableTag(tags) {
  for (const tag of tags) {
    const trimmed = tag.trim();
    if (STABLE_RELEASE_TAG_RE.test(trimmed)) return trimmed;
  }
  return null;
}

/**
 * Classify a semver transition from `previousVersion` to `nextVersion`.
 * Returns `'patch'`, `'minor'`, `'major'`, or `'prerelease'`, or `null` when
 * either string is unparseable or versions did not advance.
 *
 * @param {string} previousVersion
 * @param {string} nextVersion
 * @returns {'patch' | 'minor' | 'major' | 'prerelease' | null}
 */
export function detectBumpKind(previousVersion, nextVersion) {
  const prev = SEMVER_CORE_RE.exec(previousVersion.trim());
  const next = SEMVER_CORE_RE.exec(nextVersion.trim());
  if (!prev || !next) return null;
  if (next[4]) return 'prerelease';
  const [prevMaj, prevMin, prevPat] = [
    Number(prev[1]),
    Number(prev[2]),
    Number(prev[3]),
  ];
  const [nextMaj, nextMin, nextPat] = [
    Number(next[1]),
    Number(next[2]),
    Number(next[3]),
  ];
  if (nextMaj > prevMaj) return 'major';
  if (nextMaj === prevMaj && nextMin > prevMin) return 'minor';
  if (nextMaj === prevMaj && nextMin === prevMin && nextPat > prevPat) {
    return 'patch';
  }
  return null;
}

/**
 * Parse `git log --format=%H%x1f%s%x1f%b%x1e` output into commit objects.
 *
 * @param {string} raw
 * @returns {Array<{ hash: string; subject: string; body: string }>}
 */
export function parseGitLogRecords(raw) {
  return raw
    .split('\x1e')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [hash = '', subject = '', body = ''] = entry.split('\x1f');
      return {
        hash: hash.trim(),
        subject: subject.trim(),
        body: body.trim(),
      };
    })
    .filter((commit) => commit.hash.length > 0);
}

/**
 * Return commits carrying Conventional Commit breaking markers (`!:` or a
 * `BREAKING CHANGE:` / `BREAKING-CHANGE:` footer).
 *
 * @param {Array<{ hash: string; subject: string; body: string }>} commits
 */
export function findBreakingCommits(commits) {
  return commits.filter(
    (commit) =>
      BREAKING_HEADER_RE.test(commit.subject) ||
      BREAKING_FOOTER_RE.test(commit.body),
  );
}

/**
 * Validate whether the chosen semver bump is safe for the commits since the
 * previous release tag.
 *
 * @param {{
 *   bump: 'patch' | 'minor' | 'major';
 *   commits: Array<{ hash: string; subject: string; body: string }>;
 *   sinceTag?: string | null;
 *   allowBreakingPatch?: boolean;
 * }} input
 */
export function checkReleaseBump({
  bump,
  commits,
  sinceTag = null,
  allowBreakingPatch = false,
}) {
  const breakingCommits = findBreakingCommits(commits);
  if (breakingCommits.length === 0) {
    return { ok: true, breakingCommits: [], warning: null, error: null };
  }

  const list = breakingCommits
    .map((commit) => `  - ${commit.hash.slice(0, 8)} ${commit.subject}`)
    .join('\n');
  const rangeLabel = sinceTag ? `since ${sinceTag}` : 'in this release';
  const notesReminder =
    'Include a "Breaking Changes" section linking to docs/installation.md#upgrading in the GitHub release notes.';

  if (bump === 'patch' && !allowBreakingPatch) {
    return {
      ok: false,
      breakingCommits,
      warning: null,
      error: [
        `Refusing patch release: found ${breakingCommits.length} breaking commit(s) ${rangeLabel}:`,
        list,
        'Use `bun run release:minor` or `bun run release:major` (or set ALLOW_BREAKING_PATCH=1 only if intentional).',
        notesReminder,
      ].join('\n'),
    };
  }

  return {
    ok: true,
    breakingCommits,
    error: null,
    warning: [
      `Breaking commit(s) detected ${rangeLabel}:`,
      list,
      notesReminder,
    ].join('\n'),
  };
}

function latestStableReleaseTag() {
  const raw = execFileSync(
    'git',
    ['tag', '--merged', 'HEAD', '--sort=-v:refname', 'v*'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  return selectLatestStableTag(raw.split(/\r?\n/));
}

function restoreTrackedVersionFiles() {
  const dirty = execFileSync(
    'git',
    ['diff', '--name-only', '--', ...VERSION_FILES],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  )
    .split(/\r?\n/)
    .map((file) => file.trim())
    .filter(Boolean);
  if (dirty.length > 0) {
    execFileSync('git', ['checkout', '--', ...dirty], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
  }
  return dirty;
}

function readCommitsSince(tag) {
  const range = tag ? `${tag}..HEAD` : 'HEAD';
  const raw = execFileSync(
    'git',
    ['log', range, '--format=%H%x1f%s%x1f%b%x1e'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  return parseGitLogRecords(raw);
}

function readPackageVersion() {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  return typeof pkg.version === 'string' ? pkg.version : '';
}

function main() {
  const bumpArg = process.argv.find((arg) => arg.startsWith('--bump='));
  const rawBump = bumpArg ? bumpArg.slice('--bump='.length) : 'patch';
  const restoreOnFail = process.argv.includes('--restore-version-files');
  if (
    rawBump !== 'auto' &&
    rawBump !== 'patch' &&
    rawBump !== 'minor' &&
    rawBump !== 'major'
  ) {
    console.error(
      `Invalid --bump value "${rawBump}". Expected auto, patch, minor, or major.`,
    );
    process.exit(2);
  }

  const sinceTag = latestStableReleaseTag();
  let bump = rawBump;
  if (rawBump === 'auto') {
    const detected = sinceTag
      ? detectBumpKind(sinceTag, readPackageVersion())
      : null;
    if (detected === 'prerelease') {
      return;
    }
    bump = detected ?? 'patch';
  }

  const commits = readCommitsSince(sinceTag);
  const allowBreakingPatch = process.env.ALLOW_BREAKING_PATCH === '1';
  const result = checkReleaseBump({
    bump,
    commits,
    sinceTag,
    allowBreakingPatch,
  });

  if (!result.ok) {
    console.error(result.error);
    if (restoreOnFail) {
      try {
        const restored = restoreTrackedVersionFiles();
        if (restored.length > 0) {
          console.error(
            `Restored ${restored.join(', ')} so the working tree stays clean for a minor/major retry.`,
          );
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        console.error(
          `Failed to restore version files automatically (${detail}). Run \`git checkout -- package.json\` before retrying.`,
        );
      }
    }
    process.exit(1);
  }
  if (result.warning) {
    console.warn(result.warning);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
