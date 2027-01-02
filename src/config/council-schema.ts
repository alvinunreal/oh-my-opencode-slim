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
    // Omit absent fields instead of emitting explicit `undefined` keys:
    // layered config merging (deepMerge) would otherwise read them as
    // clearing overrides and drop a lower layer's prompt/variant when a
    // higher layer changes only the model.
    return {
      model: models[0].id,
      ...(c.variant !== undefined ? { variant: c.variant } : {}),
      ...(c.prompt !== undefined ? { prompt: c.prompt } : {}),
      models,
    };
  });

export type CouncillorConfig = z.infer<typeof CouncillorConfigSchema>;

/**
 * A named preset grouping several councillors.
 *
 * All keys are treated as councillor names mapping to councillor configs.
 * The legacy `master` key is rejected at the key level, so the restriction
 * is visible in the published JSON schema (propertyNames.pattern) too.
 */
export const CouncilPresetSchema = z
  .record(
    z
      .string()
      .regex(/^(?!master$)/)
      .describe('Councillor name; the legacy "master" key was removed'),
    z.record(z.string(), z.unknown()),
    {
      error: (iss) =>
        iss.code === 'invalid_key'
          ? 'the legacy "master" preset key was removed'
          : undefined,
    },
  )
  .transform((entries, ctx) => {
    const councillors: Record<string, CouncillorConfig> = {};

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
      councillors[key] = parsed.data;
    }

    return councillors;
  });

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

/**
 * Re-normalize every councillor's model chain after layered merging.
 *
 * Each layer is schema-parsed before merging, so a higher layer's model
 * array is normalized without the shared `variant` it inherits from a
 * lower layer. The runtime fallback chain consumes `models` entries
 * directly, so bake the merged shared variant into entries that carry
 * no explicit per-model variant of their own.
 */
export function normalizeMergedCouncil(
  council: CouncilConfig | undefined,
): CouncilConfig | undefined {
  if (!council?.presets) return council;
  // fromEntries keeps user-controlled names (even "__proto__") as own
  // properties, matching deepMerge's defineOwn discipline.
  const presets = Object.fromEntries(
    Object.entries(council.presets).map(([presetName, preset]) => [
      presetName,
      Object.fromEntries(
        Object.entries(preset).map(([seatName, cfg]) => {
          const models = normalizeCouncillorModels(cfg.models, cfg.variant);
          return [seatName, { ...cfg, model: models[0].id, models }];
        }),
      ),
    ]),
  ) as CouncilConfig['presets'];
  return { ...council, presets };
}
