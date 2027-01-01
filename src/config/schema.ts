import { z } from 'zod';
import { MarketplacePackageIdSchema } from '../marketplace/id-schema';
import { AGENT_THEME_COLORS } from './constants';
import { CouncilConfigSchema } from './council-schema';
import { ProviderModelIdSchema } from './model-id-schema';

export { ProviderModelIdSchema } from './model-id-schema';

const AgentColorSchema = z.union([
  z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Expected a six-digit hex color (#RRGGBB)'),
  z.enum(AGENT_THEME_COLORS),
]);

const SIDEBAR_COLOR_TOKENS = [
  'agent',
  'text',
  'muted',
  ...AGENT_THEME_COLORS,
] as const;

const SidebarColorSchema = z.union([
  z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Expected a six-digit hex color (#RRGGBB)'),
  z.enum(SIDEBAR_COLOR_TOKENS),
]);

export type SidebarColor = z.infer<typeof SidebarColorSchema>;

const SidebarConfigSchema = z
  .object({
    enabled: z
      .boolean()
      .optional()
      .describe(
        'Master switch for the OMOS TUI sidebar surface (the agent list it renders and its state file). When false, the plugin never registers or renders the sidebar and writes no sidebar state; the other OMOS TUI surfaces (/preset, /killall, /subagent, update notice) are unaffected, and the native host sidebar is untouched. Defaults to true.',
      ),
    agentNameColor: SidebarColorSchema.optional().describe(
      'Override color for agent names in the OMOS TUI sidebar independently of model labels and OpenCode prompt styling. Accepts #RRGGBB, "agent" (follow each agent\'s resolved color), "text", "muted", or a theme token (primary, secondary, accent, success, warning, error, info). Unset keeps each agent\'s resolved color.',
    ),
    modelColor: SidebarColorSchema.optional().describe(
      'Override color for model labels in the OMOS TUI sidebar (both compact rows and expanded model detail rows) independently of agent names. Accepts #RRGGBB, "agent" (follow each agent\'s resolved color), "text", "muted", or a theme token (primary, secondary, accent, success, warning, error, info). Unset keeps each agent\'s resolved color.',
    ),
  })
  .strict();

// Agent override configuration (distinct from SDK's AgentConfig)
const ModelInheritanceSourceSchema = z.enum(['session', 'orchestrator']);
export const AgentModelCandidateSchema = z.union([
  ProviderModelIdSchema,
  z.object({
    id: ProviderModelIdSchema,
    variant: z.string().optional(),
  }),
]);

export const AgentOverrideConfigSchema = z
  .object({
    model: z
      .union([z.string(), z.array(AgentModelCandidateSchema).min(1)])
      .optional(),
    inheritModelFrom: ModelInheritanceSourceSchema.optional(),
    temperature: z.number().min(0).max(2).optional(),
    variant: z.string().optional().catch(undefined),
    skills: z
      .array(z.string())
      .optional()
      .describe(
        'Skills granted to this agent at registration using the shared "*" / "!name" / "!*" syntax (e.g. ["*"], ["simplify"], ["*", "!deepwork"], or []). For Marketplace agents, explicitly overrides the package manifest skill list as an owner grant. Native opencode.json[c] rules still run after registration.',
      ),
    skills_add: z
      .array(z.string())
      .optional()
      .describe(
        'Skill names to add on top of the agent defaults (or manifest skills for Marketplace agents) and any base skills list. Removal and "!name" exclusions win over additions.',
      ),
    skills_remove: z
      .array(z.string())
      .optional()
      .describe(
        'Skill names or "!name" tokens to remove from the working skill list; removal wins over skills_add. Removing a plain name from a wildcard list emits an explicit "!name" exclusion.',
      ),
    skills_include_local: z
      .boolean()
      .optional()
      .describe(
        'Include valid project-local skills discovered under .opencode/skills and .agents/skills in the current and ancestor project directories. Honored with OPENCODE_DISABLE_PROJECT_CONFIG.',
      ),
    mcps: z
      .array(z.string())
      .optional()
      .describe(
        'MCP servers granted to this agent at registration using the shared "*" / "!name" / "!*" syntax (e.g. ["*", "!context7"] or ["context7", "gh_grep"]). For Marketplace agents, explicitly overrides the package manifest MCP list as an owner grant without expanding core tools. Native opencode.json[c] rules still run after registration.',
      ),
    prompt: z.string().min(1).optional(),
    orchestratorPrompt: z.string().min(1).optional(),
    options: z.record(z.string(), z.unknown()).optional(), // provider-specific model options (e.g., textVerbosity, thinking budget)
    displayName: z.string().min(1).optional(),
    color: AgentColorSchema.optional().describe(
      'Agent display color as #RRGGBB or an OpenCode theme color',
    ),
    description: z.string().min(1).optional(),
  })
  .strict();

// Multiplexer type options
export const MultiplexerTypeSchema = z.enum([
  'auto',
  'tmux',
  'zellij',
  'herdr',
  'rex',
  'kitty',
  'wezterm',
  'orca',
  'cmux-tui',
  'none',
]);
export type MultiplexerType = z.infer<typeof MultiplexerTypeSchema>;

// Layout options (shared across multiplexers)
const MultiplexerLayoutSchema = z.enum([
  'main-horizontal', // Main pane on top, agents stacked below
  'main-vertical', // Main pane on left, agents stacked on right
  'tiled', // All panes equal size grid
  'even-horizontal', // All panes side by side
  'even-vertical', // All panes stacked vertically
]);

export type MultiplexerLayout = z.infer<typeof MultiplexerLayoutSchema>;

const MULTIPLEXER_MAIN_PANE_SIZE_MIN = 20;
const MULTIPLEXER_MAIN_PANE_SIZE_MAX = 80;
const MULTIPLEXER_MAIN_PANE_SIZE_DEFAULT = 60;

const MultiplexerMainPaneSizeSchema = z
  .number()
  .min(MULTIPLEXER_MAIN_PANE_SIZE_MIN)
  .max(MULTIPLEXER_MAIN_PANE_SIZE_MAX);

/**
 * Explicit cmux-tui binary path. Shared by `MultiplexerConfigStrictSchema`
 * and the sanitizer's per-key check so validation and sanitization can never
 * drift apart (a drift here let an invalid value reject the whole config
 * layer instead of dropping the one bad key).
 */
const MultiplexerCmuxTuiBinarySchema = z.string().min(1);

/** Gates Herdr's agent-pane equalization after each spawn/close. */
const MultiplexerEqualizePanesSchema = z.boolean();

/**
 * Subagent pane surface: the full `tui` or the lightweight
 * `mini` interface (default). The host wiring resolves an omitted value.
 */
const MultiplexerViewerSchema = z.enum(['tui', 'mini']);

export type MultiplexerViewer = z.infer<typeof MultiplexerViewerSchema>;

/**
 * Which subagents get a pane, in the shared `"*"` / `"!name"` list syntax.
 * `["*"]` (default) opens a pane for every child, `["*", "!explorer"]` skips
 * the excluded ones, and `["oracle", "fixer"]` opens panes only for the
 * listed names. The filtered-out child still runs; only its pane is skipped.
 */
const MultiplexerAgentsSchema = z.array(z.string());

/**
 * Invalid `type` / `layout` / `main_pane_size` / `cmux_tui_binary` / `viewer` /
 * `equalize_panes` / `agents` values disable pane management with one
 * diagnostic.
 */
export const MULTIPLEXER_INVALID_VALUE_MESSAGE =
  'Invalid multiplexer config value; pane management is disabled. Expected ' +
  'type (auto|tmux|zellij|herdr|rex|kitty|wezterm|orca|cmux-tui|none), layout ' +
  '(main-horizontal|main-vertical|tiled|even-horizontal|even-vertical), ' +
  'main_pane_size (20-80), cmux_tui_binary (non-empty string), ' +
  'viewer (tui|mini), equalize_panes (boolean), agents (string array).';

export const MULTIPLEXER_RENAMED_TYPE_MESSAGE =
  'multiplexer.type "cmux" was renamed to "cmux-tui"; update your config.';

/** Multiplexer diagnostics are emitted at most once per process. */
type MultiplexerDiagnosticKind = 'invalid-value' | 'renamed-type';

const emittedMultiplexerDiagnostics = new Set<MultiplexerDiagnosticKind>();

/**
 * Test seam: clears the once-per-process multiplexer diagnostic gate.
 * Production code never calls this.
 */
export function resetMultiplexerDiagnostics(): void {
  emittedMultiplexerDiagnostics.clear();
}

function emitMultiplexerDiagnostic(
  kind: MultiplexerDiagnosticKind,
  message: string,
): void {
  if (emittedMultiplexerDiagnostics.has(kind)) {
    return;
  }
  emittedMultiplexerDiagnostics.add(kind);
  console.warn(`[oh-my-opencode-slim] ${message}`);
}

function isPlainConfigObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidMultiplexerKeys(config: Record<string, unknown>): string[] {
  const invalid: string[] = [];
  if (
    'type' in config &&
    !MultiplexerTypeSchema.safeParse(config.type).success
  ) {
    invalid.push('type');
  }
  if (
    'layout' in config &&
    !MultiplexerLayoutSchema.safeParse(config.layout).success
  ) {
    invalid.push('layout');
  }
  if (
    'main_pane_size' in config &&
    !MultiplexerMainPaneSizeSchema.safeParse(config.main_pane_size).success
  ) {
    invalid.push('main_pane_size');
  }
  if (
    'cmux_tui_binary' in config &&
    !MultiplexerCmuxTuiBinarySchema.optional().safeParse(config.cmux_tui_binary)
      .success
  ) {
    invalid.push('cmux_tui_binary');
  }
  if (
    'viewer' in config &&
    !MultiplexerViewerSchema.safeParse(config.viewer).success
  ) {
    invalid.push('viewer');
  }
  if (
    'equalize_panes' in config &&
    !MultiplexerEqualizePanesSchema.safeParse(config.equalize_panes).success
  ) {
    invalid.push('equalize_panes');
  }
  if (
    'agents' in config &&
    !MultiplexerAgentsSchema.safeParse(config.agents).success
  ) {
    invalid.push('agents');
  }
  return invalid;
}

/**
 * Pre-parse normalization for the raw `multiplexer` block.
 *
 * Semantics (spec "配置面"):
 * - an invalid `type` / `layout` / `main_pane_size` / `cmux_tui_binary` /
 *   `viewer` / `equalize_panes` / `agents` value (or a non-object
 *   `multiplexer` value) disables pane management (`type: "none"`) with a
 *   once-per-process diagnostic instead of failing the whole plugin config;
 * - the old `cmux` type value is a hard rename to `cmux-tui` (no alias): it
 *   goes through the same invalid-value path, plus a specific
 *   once-per-process diagnostic naming the replacement.
 */
export function sanitizeMultiplexerConfig(value: unknown): unknown {
  if (value === undefined) {
    return value;
  }
  if (!isPlainConfigObject(value)) {
    emitMultiplexerDiagnostic(
      'invalid-value',
      `${MULTIPLEXER_INVALID_VALUE_MESSAGE} (multiplexer)`,
    );
    return { type: 'none' };
  }

  let sanitized: Record<string, unknown> = value;
  if (sanitized.type === 'cmux') {
    // Hard rename, no alias: `cmux` stays invalid, but the user gets a
    // specific hint instead of only the generic invalid-value message.
    emitMultiplexerDiagnostic('renamed-type', MULTIPLEXER_RENAMED_TYPE_MESSAGE);
  }

  const invalid = invalidMultiplexerKeys(sanitized);
  if (invalid.length > 0) {
    emitMultiplexerDiagnostic(
      'invalid-value',
      `${MULTIPLEXER_INVALID_VALUE_MESSAGE} (invalid: ${invalid.join(', ')})`,
    );
    sanitized = { ...sanitized };
    for (const key of invalid) {
      delete sanitized[key];
    }
    sanitized.type = 'none';
  }

  return sanitized;
}

/**
 * Unsanitized multiplexer object schema. `MultiplexerConfigSchema` is the
 * runtime entry point and wraps this with `sanitizeMultiplexerConfig`, which
 * rewrites invalid values to `type: "none"` before validation. Diagnostic
 * surfaces (doctor) validate with this schema instead, so invalid
 * `multiplexer.*` values stay visible rather than being silently sanitized
 * away. "Strict" here means "not sanitized" — unknown keys are still
 * stripped.
 */
export const MultiplexerConfigStrictSchema = z.object({
  type: MultiplexerTypeSchema.default('none'),
  layout: MultiplexerLayoutSchema.default('main-vertical'),
  main_pane_size: MultiplexerMainPaneSizeSchema.default(
    MULTIPLEXER_MAIN_PANE_SIZE_DEFAULT,
  ), // percentage
  cmux_tui_binary: MultiplexerCmuxTuiBinarySchema.optional().describe(
    'Explicit path to the cmux-tui binary. When unset, the adapter probes ' +
      'PATH for `cmux-tui` first and falls back to `cmux`.',
  ),
  viewer: MultiplexerViewerSchema.optional().describe(
    'Subagent panes run `opencode mini` by default. Choose "tui" for the full interface.',
  ),
  equalize_panes: MultiplexerEqualizePanesSchema.default(true).describe(
    'Herdr only: re-equalize the agent panes after each spawn and ' +
      'agent-pane close. Set false to keep manual pane sizes.',
  ),
  agents: MultiplexerAgentsSchema.default(['*']).describe(
    'Which subagents get a pane: ["*"] (default) opens one for every child, ' +
      '["*", "!explorer"] opens one for every child except the excluded ' +
      'names, and ["oracle", "fixer"] opens one only for the listed names. A ' +
      'filtered-out subagent still runs; only its pane is skipped.',
  ),
  zellij_pane_mode: z
    .never({ error: 'multiplexer.zellij_pane_mode was removed' })
    .optional(),
});

// Multiplexer integration configuration (new unified config)
export const MultiplexerConfigSchema = z.preprocess(
  sanitizeMultiplexerConfig,
  MultiplexerConfigStrictSchema,
);

export type MultiplexerConfig = z.infer<typeof MultiplexerConfigSchema>;

export type AgentOverrideConfig = z.infer<typeof AgentOverrideConfigSchema>;

/** Normalized model entry with optional per-model variant. */
export type ModelEntry = { id: string; variant?: string };

/** The agent entries in a preset after inheritance has been resolved. */
export const PresetAgentsSchema = z.record(
  z.string(),
  AgentOverrideConfigSchema,
);

export type Preset = z.infer<typeof PresetAgentsSchema>;

const MarketplacePackageIdsSchema = z
  .array(MarketplacePackageIdSchema)
  .superRefine((ids, ctx) => {
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: 'custom', message: 'Package IDs must be unique' });
    }
  });

export const MarketplaceActivationSchema = z
  .object({
    agents: MarketplacePackageIdsSchema.optional(),
    agents_add: MarketplacePackageIdsSchema.optional().describe(
      'Package IDs to add to the inherited marketplace agents list after optional agents replacement.',
    ),
    agents_remove: MarketplacePackageIdsSchema.optional().describe(
      'Package IDs to remove after additions; removal wins over addition.',
    ),
  })
  .strict();

export type MarketplaceActivation = z.infer<typeof MarketplaceActivationSchema>;

/**
 * Root-level marketplace switch. Distinct from the per-preset
 * `marketplace` activation list (`MarketplaceActivationSchema`): the root
 * block historically accepted (and silently ignored) activation-shaped
 * values — package selection only ever took effect at
 * `presets.<name>.marketplace`. The schema keeps accepting that shape so a
 * misplaced activation list degrades to the same inert no-op as before,
 * while `enabled: false` is the kill switch: selected package IDs are
 * ignored and the marketplace manager, store, and tools are not
 * initialized. An empty preset activation list keeps its existing meaning
 * (no agents activated, service/store and tool factories still initialize).
 */
export const MarketplaceConfigSchema = z
  .object({
    enabled: z
      .boolean()
      .optional()
      .describe(
        'Master switch for the marketplace subsystem (manager, store, and the marketplace_inspect/marketplace_manage tools). When false, any selected package IDs (per-preset marketplace activation) are ignored and the subsystem is not initialized; the native host is untouched. Default true.',
      ),
  })
  .passthrough();

const MARKETPLACE_ACTIVATION_KEYS = [
  'agents',
  'agents_add',
  'agents_remove',
] as const;

/**
 * Flat presets historically allowed an agent named `marketplace`. Treat the
 * value as activation only when it contains an explicit activation directive;
 * an empty object remains a valid empty agent override.
 */
export function hasMarketplaceActivationDirectives(
  value: unknown,
): value is Record<(typeof MARKETPLACE_ACTIVATION_KEYS)[number], unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    MARKETPLACE_ACTIVATION_KEYS.some((key) => Object.hasOwn(value, key))
  );
}

const FlatMarketplaceValueSchema = z.union([
  MarketplaceActivationSchema,
  AgentOverrideConfigSchema,
]);

/**
 * Structured preset syntax. The `agents` wrapper is the preferred syntax for
 * new presets; the loader also accepts the inline form below so adding an
 * `extends` key does not require moving existing agent entries.
 */
const PresetDefinitionSchema = z
  .object({
    extends: z.string().min(1).optional(),
    agents: PresetAgentsSchema,
    marketplace: MarketplaceActivationSchema.optional(),
  })
  .strict();

const InlinePresetDefinitionSchema = z
  .object({
    extends: z.string().min(1),
    marketplace: FlatMarketplaceValueSchema.optional(),
  })
  .catchall(AgentOverrideConfigSchema);

const FlatPresetSchema = z
  .object({
    marketplace: FlatMarketplaceValueSchema.optional(),
  })
  .catchall(AgentOverrideConfigSchema);

/** Raw preset syntax accepted in configuration files. */
export const PresetSchema = z.xor(
  [PresetDefinitionSchema, InlinePresetDefinitionSchema, FlatPresetSchema],
  {
    error:
      'Preset syntax is ambiguous: use a non-colliding custom agent name instead of an agents wrapper collision.',
  },
);

export type PresetDefinition = z.infer<typeof PresetDefinitionSchema>;
export type PresetInput = z.infer<typeof PresetSchema>;

// MCP names
export type McpName = 'context7' | 'gh_grep';

export const InterviewOutputFolderSchema = z
  .string()
  .trim()
  .min(1)
  .regex(
    /^(?![\\/])(?![A-Za-z]:[\\/])(?!.*(?:^|[\\/])\.\.(?:[\\/]|$)).+$/,
    'outputFolder must be a relative path without parent-directory traversal',
  );

export const InterviewConfigSchema = z.object({
  enabled: z
    .boolean()
    .default(true)
    .describe(
      'When false, the interview subsystem is not wired up at all: the /interview command is not intercepted, the interview server and dashboard never start, and no interview state or output machinery runs. The native host is untouched. Default true.',
    ),
  maxQuestions: z.number().int().min(1).max(10).default(2),
  outputFolder: InterviewOutputFolderSchema.default('interview'),
  autoOpenBrowser: z
    .boolean()
    .default(true)
    .describe(
      'Automatically open the interview UI in your default browser during interactive runs. Disabled automatically in tests and CI.',
    ),
  port: z.number().int().min(0).max(65535).default(0),
  dashboard: z.boolean().default(false),
  printState: z
    .boolean()
    .default(false)
    .describe(
      'When true, the interview model prints the full <interview_state> block in the TUI instead of submitting state through the interview_submit_state tool.',
    ),
});

export type InterviewConfig = z.infer<typeof InterviewConfigSchema>;

const BackgroundJobsConfigStrictSchema = z.object({
  strategy: z
    .never({
      error:
        'backgroundJobs.strategy was removed; board placement is change-only with frozen replay',
    })
    .optional(),
  mode: z
    .enum(['native', 'off'])
    .optional()
    .describe(
      'Slim task controls: "native" (default) exposes task_status, task_cancel, task_reply and task_report; "off" registers none. Both use the native OpenCode lifecycle. Session preset routing defaults to on in native and off in off; sessionPresetRouting overrides that default.',
    ),
  enabled: z
    .never({
      error: 'backgroundJobs.enabled was removed; use backgroundJobs.mode',
    })
    .optional(),
  maxSessionsPerAgent: z
    .never({
      error:
        'backgroundJobs.maxSessionsPerAgent was removed with the managed lifecycle',
    })
    .optional(),
  maxContextLines: z
    .never({
      error:
        'backgroundJobs.maxContextLines was removed; reusability is state-based',
    })
    .optional(),
  readContextMinLines: z
    .never({
      error:
        'backgroundJobs.readContextMinLines was removed; the read-context list is path-only',
    })
    .optional(),
  readContextMaxFiles: z
    .never({
      error:
        'backgroundJobs.readContextMaxFiles was removed; the display cap is internal',
    })
    .optional(),
  maxRetainedSnapshots: z
    .never({
      error:
        'backgroundJobs.maxRetainedSnapshots was removed; the frozen-replay map is session-bounded',
    })
    .optional(),
  boardInjection: z
    .never({
      error:
        'backgroundJobs.boardInjection was removed; the job board is never rendered — terminal results arrive as one-shot pushes and task_status is the pull channel',
    })
    .optional(),
  abortGraceMs: z
    .never({
      error:
        'backgroundJobs.abortGraceMs was removed; the wall-clock watchdog no longer fabricates a terminal: it aborts the child and the host reports the real outcome',
    })
    .optional(),
  wallClockTimeoutMs: z
    .never({
      error:
        'backgroundJobs.wallClockTimeoutMs was removed with the managed lifecycle',
    })
    .optional(),
  stopConfirmationMs: z
    .never({
      error:
        'backgroundJobs.stopConfirmationMs was removed with the managed lifecycle',
    })
    .optional(),
  concurrency: z
    .never({
      error:
        'backgroundJobs.concurrency was removed with the managed lifecycle',
    })
    .optional(),
  sameProviderPolicy: z
    .never({
      error:
        'backgroundJobs.sameProviderPolicy was removed with the managed lifecycle',
    })
    .optional(),
  waitForUserGuard: z
    .never({
      error:
        'backgroundJobs.waitForUserGuard was removed with the managed lifecycle',
    })
    .optional(),
  childInputWake: z
    .never({
      error:
        'backgroundJobs.childInputWake was removed with the managed lifecycle',
    })
    .optional(),
  childInputWakeKinds: z
    .never({
      error:
        'backgroundJobs.childInputWakeKinds was removed with the managed lifecycle',
    })
    .optional(),
  pruneEvictedSessions: z
    .never({
      error:
        'backgroundJobs.pruneEvictedSessions was removed with the managed lifecycle',
    })
    .optional(),
  continueOnIdle: z
    .never({
      error: 'backgroundJobs.continueOnIdle was removed',
    })
    .optional(),
});

const BACKGROUND_JOBS_INVALID_VALUE_MESSAGE =
  'Invalid backgroundJobs config value; offending keys are dropped and defaults apply.';

/** BackgroundJobs diagnostics are emitted at most once per process. */
let backgroundJobsDiagnosticEmitted = false;

/** Test seam: clears the once-per-process diagnostic gate. */
export function resetBackgroundJobsDiagnostics(): void {
  backgroundJobsDiagnosticEmitted = false;
}

function emitBackgroundJobsDiagnostic(message: string): void {
  if (backgroundJobsDiagnosticEmitted) return;
  backgroundJobsDiagnosticEmitted = true;
  console.warn(`[oh-my-opencode-slim] ${message}`);
}

/** Issue #1291: drop invalid `backgroundJobs` keys instead of rejecting the whole config layer. */
function sanitizeBackgroundJobsConfig(value: unknown): unknown {
  if (value === undefined) return value;
  if (!isPlainConfigObject(value)) {
    emitBackgroundJobsDiagnostic(
      `${BACKGROUND_JOBS_INVALID_VALUE_MESSAGE} (backgroundJobs)`,
    );
    return {};
  }
  if (
    !Object.hasOwn(value, 'mode') ||
    BackgroundJobsConfigStrictSchema.shape.mode.safeParse(value.mode).success
  )
    return value;
  emitBackgroundJobsDiagnostic(
    `${BACKGROUND_JOBS_INVALID_VALUE_MESSAGE} (dropped backgroundJobs keys: mode)`,
  );
  const result = { ...value };
  delete result.mode;
  return result;
}

export const BackgroundJobsConfigSchema = z.preprocess(
  sanitizeBackgroundJobsConfig,
  BackgroundJobsConfigStrictSchema,
);

/** Resolved background-task lifecycle mode. */
export type BackgroundJobsMode = 'managed' | 'native' | 'off';

export const FailoverConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    maxRetries: z
      .number()
      .int()
      .min(0)
      .default(3)
      .describe(
        'Host retries tolerated before a model switch. Shared across the ' +
          'fallback chain and user turns; successful execution or response, ' +
          'session deletion, or fresh descent from the configured primary ' +
          're-arms it. 0 switches immediately.',
      ),
    retryDelayMs: z
      .number()
      .int()
      .min(0)
      .default(500)
      .describe(
        'Delay in milliseconds for the native retry decision when Slim ' +
          'switches or reconciles fallback. 0 disables that delay.',
      ),
    reprobe: z
      .object({
        afterHours: z
          .number()
          .finite()
          .positive()
          .describe(
            'Hours to hold a confirmed v2 fallback before an internal ' +
              'continuation may try the original model again.',
          ),
      })
      .strict()
      .optional(),
    timeoutMs: z.never({ error: 'fallback.timeoutMs was removed' }).optional(),
    retry_on_empty: z
      .never({ error: 'fallback.retry_on_empty was removed' })
      .optional(),
    runtimeOverride: z
      .never({ error: 'fallback.runtimeOverride was removed' })
      .optional(),
  })
  .strict();

export type FailoverConfig = z.infer<typeof FailoverConfigSchema>;

const CompanionConfigSchema = z.object({
  enabled: z.boolean().optional(),
  binaryPath: z
    .string()
    .min(1)
    .optional()
    .describe('Path to a custom companion binary to launch.'),
  position: z
    .enum(['bottom-right', 'bottom-left', 'top-right', 'top-left'])
    .optional(),
  size: z.enum(['small', 'medium', 'large']).optional(),
  gifPack: z
    .enum(['default'])
    .optional()
    .describe('Bundled companion animation pack to use.'),
  loopStyle: z
    .enum(['classic', 'smooth'])
    .optional()
    .describe(
      'Companion animation playback style: classic loops or smooth ping-pong playback.',
    ),
  speed: z
    .number()
    .min(0.25)
    .max(4)
    .optional()
    .describe('Companion animation playback speed multiplier. Defaults to 1.'),
  debug: z
    .boolean()
    .optional()
    .describe('Enable verbose native companion debug logs.'),
});

export type CompanionConfig = z.infer<typeof CompanionConfigSchema>;

const AcpAgentPermissionModeSchema = z.enum(['ask', 'allow', 'reject']);

export const MAX_ACP_TIMEOUT_MS = 2_147_483_647;

export const AcpAgentConfigSchema = z
  .object({
    command: z.string().min(1),
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.string()).default({}),
    cwd: z.string().min(1).optional(),
    description: z.string().min(1).optional(),
    prompt: z.string().min(1).optional(),
    orchestratorPrompt: z
      .union([z.string().min(1), z.literal(false)])
      .optional()
      .describe(
        'Orchestrator routing guidance for this ACP wrapper. Omitted appends the generated lane block; a string replaces it; false appends nothing. The wrapper agent and its tools are unchanged.',
      ),
    wrapperModel: ProviderModelIdSchema.optional(),
    timeoutMs: z
      .number()
      .int()
      .min(0)
      .max(MAX_ACP_TIMEOUT_MS)
      .default(0)
      .describe(
        'Timeout for a single ACP run in milliseconds. Set to 0 to disable the timeout.',
      ),
    permissionMode: AcpAgentPermissionModeSchema.default('ask'),
  })
  .strict();

export const AcpAgentsConfigSchema = z.record(z.string(), AcpAgentConfigSchema);

export type AcpAgentConfig = z.infer<typeof AcpAgentConfigSchema>;
export type AcpAgentsConfig = z.infer<typeof AcpAgentsConfigSchema>;

const ClaudeMemConfigSchema = z
  .object({
    enabled: z
      .boolean()
      .optional()
      .describe(
        'Enable optional Claude-Mem persistent memory MCP server and worker tool. Defaults to false (zero prompt/tool overhead when unset).',
      ),
    mcp: z
      .union([z.boolean(), z.enum(['local', 'remote', 'off'])])
      .optional()
      .describe(
        'Claude-Mem MCP transport when enabled: "local" (npx -y claude-mem@17.18.1 mcp, default), "remote" (https://cmem.ai/api/mcp), or false/"off" for HTTP worker tool only.',
      ),
    workerUrl: z
      .string()
      .url()
      .refine(
        (raw) => {
          try {
            const parsed = new URL(raw);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
              return false;
            }
            if (parsed.username || parsed.password) {
              return false;
            }
            const host = parsed.hostname.toLowerCase();
            return (
              host === '127.0.0.1' ||
              host === 'localhost' ||
              host === '::1' ||
              host === '[::1]'
            );
          } catch {
            return false;
          }
        },
        {
          message:
            'claudeMem.workerUrl must be a loopback http(s) URL (127.0.0.1, localhost, or ::1)',
        },
      )
      .optional()
      .describe(
        'Local Claude-Mem worker loopback HTTP base URL (default: http://127.0.0.1:37777; ignored in project-local .opencode configs).',
      ),
    project: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Explicit Claude-Mem project namespace. Defaults to a workspace-scoped name derived from the directory.',
      ),
    allowSave: z
      .boolean()
      .optional()
      .describe(
        'Allow explicit opt-in memory saves via POST /api/memory/save. Set false for strict read-only recall. Defaults to true when claudeMem is enabled.',
      ),
    timeoutMs: z
      .number()
      .int()
      .min(100)
      .max(30_000)
      .optional()
      .describe('Timeout in milliseconds for local worker HTTP requests.'),
  })
  .strict();

export type ClaudeMemConfig = z.infer<typeof ClaudeMemConfigSchema>;

function rejectOrchestratorPromptOnOrchestrator(
  overrides: Record<string, z.infer<typeof AgentOverrideConfigSchema>>,
  ctx: z.RefinementCtx,
  pathPrefix: Array<string | number>,
): void {
  for (const [name, override] of Object.entries(overrides)) {
    if (name === 'orchestrator' && override.orchestratorPrompt !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [...pathPrefix, name, 'orchestratorPrompt'],
        message:
          'orchestratorPrompt is not supported for the orchestrator agent',
      });
    }
  }
}

/** Valid `disabled_hooks` entries; single source for the enum and the loader. */
export const DISABLED_HOOKS_VALUES = [
  'phase-reminder',
  'foreground-fallback',
  'deepwork-goal',
  'chat-headers',
  'cache-monitor',
  'tool-loop-guard',
  'search-path-guard',
  'absolute-path-rescue',
  'apply-patch',
  'council-inject',
] as const;

/** Valid `disabled_commands` entries; single source for the enum and the loader. */
export const DISABLED_COMMANDS_VALUES = [
  'implement',
  'interview',
  'deepwork',
  'reflect',
  'preset',
  'killall',
  'subagent',
] as const;

const RawPluginConfigSchema = z
  .object({
    preset: z.string().optional(),
    setDefaultAgent: z.boolean().optional(),
    sessionPresetRouting: z
      .boolean()
      .optional()
      .describe(
        'Enable per-session preset binding and inference routing independently of Slim task controls. When absent, follows backgroundJobs.mode (native enables routing, off disables it). The static preset still applies at startup.',
      ),
    replaceBuiltinSubagents: z
      .boolean()
      .optional()
      .describe(
        'Hide undeclared OpenCode general and explore subagents in favor of Slim specialists. Set false to leave the host roster untouched. Default true.',
      ),
    freshForIndependentWork: z
      .boolean()
      .optional()
      .describe(
        'Opt-in native v2 subagent policy: omit sessionID for a new deliverable, investigation, or verification scope, and keep it for same-deliverable follow-ups and explicit resumes. Defaults to false.',
      ),
    questionTimeoutMs: z
      .union([z.literal(0), z.number().int().min(60_000).max(2_147_483_647)])
      .optional()
      .describe(
        'Opt-in question auto-answer timeout in milliseconds. Unset or 0 disables it; otherwise 60,000–2,147,483,647. Permission and closed-choice requests are never answered. On v2, requires an attached OMOS TUI with tui enabled.',
      ),
    tui: z
      .boolean()
      .optional()
      .describe(
        'Master switch for all OMOS TUI surfaces (sidebar, /preset, /killall, /subagent, update notice). When false, the TUI entry registers nothing and the server records no sidebar state; other server-side features are untouched. Defaults to true.',
      ),
    compactSidebar: z
      .boolean()
      .optional()
      .describe(
        'Use the compact TUI sidebar layout. Defaults to true; set false to use the expanded layout.',
      ),
    sidebarShowHiddenAgents: z
      .boolean()
      .optional()
      .describe(
        'Render internal Council agents (council, councillor, and the dynamic councillor-<seat> agents) as rows in the OMOS TUI sidebar. Defaults to false: those agents stay hidden from the sidebar because their seats are internal orchestration surfaces. When true, each row shows its model and status dot like any other agent; agent registration, availability, and the host agent picker are unchanged.',
      ),
    sidebar: z
      .union([z.boolean(), SidebarConfigSchema])
      .optional()
      .describe(
        'Master switch or styling options for the OMOS TUI sidebar surface (the agent list it renders and its state file). Pass false (or { enabled: false }) to never register or render the sidebar and write no sidebar state; the other OMOS TUI surfaces (/preset, /killall, /subagent, update notice) are unaffected, and the native host sidebar is untouched. Pass an object with agentNameColor and/or modelColor to style sidebar agent names and model labels independently. Defaults to true.',
      ),
    liveConfigRefresh: z
      .boolean()
      .optional()
      .describe(
        'Master switch for the config-file watcher that reloads model/preset profiles. With no session-preset, sidebar, or retry consumer, no watcher or profile seed is constructed. Set false to apply file edits only after restart; explicit preset applications remain available.',
      ),
    stripOrchestratorModel: z
      .boolean()
      .optional()
      .describe(
        'When true, omit the orchestrator model and variant from agent registration unless the selected resolved preset defines orchestrator.model. This does not clear session selections or remove configured fallback entries. Defaults to false.',
      ),
    autoUpdate: z
      .boolean()
      .optional()
      .describe(
        'Master switch for OMOS plugin updates: when false, all update checks, update notices, and automatic installation stay off. Defaults to true.',
      ),
    presets: z.record(z.string(), PresetSchema).optional(),
    agents: z.record(z.string(), AgentOverrideConfigSchema).optional(),
    disabled_agents: z
      .array(z.string())
      .optional()
      .describe(
        'Slim agent names to omit from registration. Native agent definitions are unaffected. ' +
          'Disabling orchestrator removes the Slim primary. OpenCode selects the default. ' +
          "By default, 'observer' is disabled. Remove it from this list and configure a vision-capable model to enable.",
      ),
    image_routing: z
      .enum(['auto', 'direct'])
      .optional()
      .describe(
        'How image attachments are handled. ' +
          'When omitted, preserves legacy conditional behavior: intercept ' +
          'attachments only when observer is enabled. "auto": requires ' +
          'observer to be enabled and saves attachments to disk before ' +
          'nudging delegation to @observer. "direct": always passes ' +
          'attachments to the orchestrator untouched.',
      ),
    disabled_tools: z
      .array(z.string())
      .optional()
      .describe(
        'Tool names to disable completely. Disabled tools are not registered with OpenCode and cannot be used by agents.',
      ),
    autoinvoke_skills: z
      .union([
        z.boolean(),
        z.array(z.string()),
        z.record(z.string(), z.boolean()),
      ])
      .optional()
      .describe(
        'Control whether registered bundled skills are advertised in the model\'s <available_skills> system prompt list (OpenCode Skill.Info.autoinvoke). Accepts a boolean for all bundled skills, a list using the shared "*" / "!name" filter syntax (e.g. ["*", "!deepwork"] or ["codemap"]), or a map of skill names (or "*") to booleans. Skills with autoinvoke set to false remain registered and manually invocable.',
      ),
    disabled_hooks: z
      .array(z.enum(DISABLED_HOOKS_VALUES))
      .optional()
      .describe(
        'Hook names to disable completely. Valid values: ' +
          DISABLED_HOOKS_VALUES.join(', ') +
          '. "phase-reminder" is not registered, so orchestrator phase reminders are never injected; "foreground-fallback" prevents the fallback manager and its retry hook from being constructed at all, so no automatic intervention runs on any host (fallback.enabled = false still leaves the retry bookkeeping registered on v2 hosts, where a live per-session enable can switch it back on); "chat-headers" is not registered, so the Copilot x-initiator header is never stamped (model.request bridge); "cache-monitor" stops the prompt-cache bust watchdog, so cache warnings are never logged; the on-demand tool guards ("tool-loop-guard", "search-path-guard", "absolute-path-rescue", "apply-patch") stop intercepting tool calls entirely, so repeated identical calls and invalid or guessed paths surface raw to the model; "council-inject" is not registered, so the keyword-triggered Council Mode injection is never appended to orchestrator messages. Unknown values are stripped with a warning when the config loads. A value consisting only of unknown names is treated as unset, so a lower config layer\'s list still applies.',
      ),
    disabled_commands: z
      .array(z.enum(DISABLED_COMMANDS_VALUES))
      .optional()
      .describe(
        'Slash-command names to disable completely. Valid values: ' +
          DISABLED_COMMANDS_VALUES.join(', ') +
          ". Disabled commands are neither registered nor intercepted at execution time, so a user-defined command with the same name is left untouched. Unknown values are stripped with a warning when the config loads. A value consisting only of unknown names is treated as unset, so a lower config layer's list still applies.",
      ),
    // Multiplexer config
    multiplexer: MultiplexerConfigSchema.optional(),
    interview: InterviewConfigSchema.optional(),
    backgroundJobs: BackgroundJobsConfigSchema.optional(),
    fallback: FailoverConfigSchema.optional(),
    council: CouncilConfigSchema.optional(),
    companion: CompanionConfigSchema.optional(),
    webfetch: z
      .never({
        error:
          'webfetch config was removed; use disabled_tools: ["webfetch"] to use the native host tool',
      })
      .optional(),
    acpAgents: AcpAgentsConfigSchema.optional(),
    claudeMem: z
      .union([
        z.boolean().transform((enabled) => ({ enabled })),
        ClaudeMemConfigSchema,
      ])
      .optional()
      .describe(
        'Opt-in Claude-Mem persistent memory integration (false/omitted by default for zero token overhead). Pass true or an object to enable.',
      ),
    // `marketplace: false` is the natural guess for the kill switch; read
    // it as `{ enabled: false }` instead of rejecting the whole file.
    marketplace: z
      .union([
        z.boolean().transform((enabled) => ({ enabled })),
        MarketplaceConfigSchema,
      ])
      .optional(),
    tmux: z
      .never({ error: 'tmux config was removed; use multiplexer.*' })
      .optional(),
  })
  .superRefine((value, ctx) => {
    if (value.agents) {
      rejectOrchestratorPromptOnOrchestrator(value.agents, ctx, ['agents']);
    }

    if (value.presets) {
      for (const [presetName, preset] of Object.entries(value.presets)) {
        const presetRecord = preset as Record<string, unknown>;
        const overrides =
          typeof presetRecord.agents === 'object' &&
          presetRecord.agents !== null &&
          !Array.isArray(presetRecord.agents)
            ? presetRecord.agents
            : Object.fromEntries(
                Object.entries(presetRecord).filter(
                  ([name, entry]) =>
                    name !== 'extends' &&
                    !(
                      name === 'marketplace' &&
                      hasMarketplaceActivationDirectives(entry)
                    ),
                ),
              );
        rejectOrchestratorPromptOnOrchestrator(
          overrides as Record<
            string,
            z.infer<typeof AgentOverrideConfigSchema>
          >,
          ctx,
          ['presets', presetName],
        );
      }
    }
  });

/** Configuration shape returned by the schema before preset resolution. */
export type RawPluginConfig = z.infer<typeof RawPluginConfigSchema>;

/**
 * Public parsed-file type. Presets intentionally remain raw here: the schema
 * validates file syntax, while the loader resolves inheritance separately.
 */
export type PluginConfig = RawPluginConfig;

/** Configuration shape consumed by RuntimeConfig after preset resolution. */
export type ResolvedPluginConfig = Omit<RawPluginConfig, 'presets'> & {
  presets?: Record<string, Preset>;
  /** Fully inherited marketplace activation data retained for status reads. */
  marketplacePresets?: Record<string, MarketplaceActivation>;
};

// PluginConfigSchema describes the parsed file shape. It must not claim to
// return resolved presets: doing so would make the schema output unsound.
export const PluginConfigSchema = RawPluginConfigSchema;

// Agent names - re-exported from constants for convenience
export type { AgentName } from './constants';
