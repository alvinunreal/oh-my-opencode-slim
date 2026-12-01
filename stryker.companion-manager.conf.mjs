// @ts-check
// Report-only target: the companion manager has no mutation baseline yet, so
// this sweep records the score instead of failing on it. Never merge into
// stryker.foreground-fallback.conf.mjs — that config carries a break
// threshold and scripts/check-mutation-targets.mjs verifies its ledger
// against reports/mutation/mutation.json. See docs/mutation-testing.md.
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  appendPlugins: ['@hughescr/stryker-bun-runner'],
  testRunner: 'bun',
  coverageAnalysis: 'perTest',
  mutate: ['src/companion/manager.ts'],
  // Non-file path skips Stryker's TS 7-incompatible tsconfig preprocessor.
  tsconfigFile: 'tsconfig.stryker-unused.json',
  ignorePatterns: ['/.slim', '/dist'],
  // No break threshold: no baseline has been established for this target.
  thresholds: { high: 90, low: 85, break: null },
  reporters: ['clear-text', 'json'],
  // Separate file: the default name is the foreground-fallback gate report.
  jsonReporter: { fileName: 'reports/mutation/companion-manager.json' },
  concurrency: 2,
  bun: {
    bunPath: 'bun',
    timeout: 30000,
    testFiles: ['src/companion/manager.test.ts'],
  },
};
