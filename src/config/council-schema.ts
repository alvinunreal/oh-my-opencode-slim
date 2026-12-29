import { z } from 'zod';
import { normalizeCouncillorModels } from '../utils/councillor-models';
import { ProviderModelIdSchema } from './model-id-schema';

const CouncillorModelEntrySchema = z.object({
  id: ProviderModelIdSchema,
  variant: z.string().optional(),
});

/**
 * A councillor's model: either a single "provider/model" string, or an
 * ordered fallback chain (array of strings and/or { id, variant } entries)
 * tried in order until one responds.
 */
const CouncillorModelSchema = z
  .union([
    ProviderModelIdSchema,
    z
      .array(z.union([ProviderModelIdSchema, CouncillorModelEntrySchema]))
      .min(1),
  ])
  .describe(
    'Model ID in provider/model format (e.g. "openai/gpt-6-luna"), or an ' +
      'ordered fallback chain (array of model IDs or { id, variant } entries) ' +
      'tried in order until one responds.',
  );

/**
 * Configuration for a single councillor within a preset.
 * Each councillor is an independent LLM that processes the same prompt.
 *
 * Councillors run as agent sessions with read-only codebase access
 * (read, glob, grep, lsp, list). They can examine the codebase but
 * cannot modify files or spawn subagents.
 *
 * `model` accepts a single ID or an ordered fallback chain. The parsed config
 * exposes `models` (the normalized chain) plus `model` (the primary, for
 * backward compatibility).
 */
export const CouncillorConfigSchema = z
  .object({
    model: CouncillorModelSchema,
    variant: z.string().optional(),
    prompt: z
      .string()
      .optional()
      .describe(
        'Optional role/guidance appended to the councillor system prompt',
      ),
  })
  .transform((c) => {
    const models = normalizeCouncillorModels(c.model, c.variant);
    return {
      model: models[0].id,
      variant: c.variant,
      prompt: c.prompt,
      models,
    };
  });

export type CouncillorConfig = z.infer<typeof CouncillorConfigSchema>;

/**
 * A named preset grouping several councillors.
 *
 * All keys are treated as councillor names mapping to councillor configs.
 * The legacy `master` key and `__proto__` are rejected at the key level, so
 * the restriction is visible in the published JSON schema
 * (propertyNames.pattern) too. `__proto__` must fail loudly: zod records
 * skip it, so accepting it would silently drop that councillor.
 */
const CouncilPresetRecordSchema = z
  .record(
    z
      .string()
      .regex(/^(?!(master|__proto__)$)/)
      .describe(
        'Councillor name; the legacy "master" key was removed and "__proto__" is not allowed',
      ),
    z.record(z.string(), z.unknown()),
    {
      error: (iss) =>
        iss.code === 'invalid_key'
          ? 'councillor name must not be "master" (removed) or "__proto__"'
          : undefined,
    },
  )
  .transform((entries, ctx) => {
    const councillors: Array<[string, CouncillorConfig]> = [];

    for (const [key, raw] of Object.entries(entries)) {
      const parsed = CouncillorConfigSchema.safeParse(raw);
      if (!parsed.success) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Invalid councillor "${key}": ${parsed.error.issues
            .map((i) => i.message)
            .join(', ')}`,
        });
        return z.NEVER;
      }
      councillors.push([key, parsed.data]);
    }

    // fromEntries creates own properties even for `__proto__`, where
    // index assignment would set the prototype and drop the councillor.
    return Object.fromEntries(councillors) as Record<string, CouncillorConfig>;
  });

// Zod records skip an own `__proto__` key before key validation runs, so
// the key-level regex alone cannot reject it; check the raw input first.
export const CouncilPresetSchema = z.preprocess((raw, ctx) => {
  if (raw && typeof raw === 'object' && Object.hasOwn(raw, '__proto__')) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'councillor name must not be "__proto__"',
    });
  }
  return raw;
}, CouncilPresetRecordSchema);

/** Declared council keys; anything else is reported and dropped. */
export const COUNCIL_CONFIG_KEYS: readonly string[] = [
  'presets',
  'default_preset',
  'master',
  'master_timeout',
  'master_fallback',
];

/**
 * Top-level council configuration.
 *
 * Example JSONC:
 * ```jsonc
 * {
 *   "council": {
 *     "presets": {
 *       "default": {
 *         "alpha": { "model": "openai/gpt-6-luna" },
 *         "beta":  { "model": "openai/gpt-5.3-codex" },
 *         "gamma": { "model": "google/gemini-3-pro" }
 *       }
 *     }
 *   }
 * }
 * ```
 */
export const CouncilConfigSchema = z
  .object({
    presets: z.record(z.string(), CouncilPresetSchema),
    default_preset: z.string().default('default'),
    master: z.never({ error: 'council.master was removed' }).optional(),
    master_timeout: z
      .never({ error: 'council.master_timeout was removed' })
      .optional(),
    master_fallback: z
      .never({ error: 'council.master_fallback was removed' })
      .optional(),
  })
  // Keep a typo non-fatal; the silence-aware loader reports dropped keys.
  .passthrough()
  .transform((data) => ({
    presets: data.presets,
    default_preset: data.default_preset,
  }));

export type CouncilConfig = z.infer<typeof CouncilConfigSchema>;
