/**
 * Host-resolved image-input capability and catalog existence for a model
 * reference.
 *
 * The `ctx.model` registry threaded through `experimental_v2` is the same
 * resolved view the host uses to gate unsupported media at request time.
 *
 * omos keeps no capability table of its own. The catalog is cached in a
 * caller-owned slot — each plugin generation passes a fresh holder, so
 * rebuilds clear it by construction; the plugin config hook drops the cached
 * promise on config changes. `undefined` means unknown, and callers keep their
 * conservative default. Keep separate holders: image routing pins unknown for
 * generation-stable relay projections, while stale-pin checks retry.
 */

import { withTimeout } from './session';
import type { TimerSeam } from './timer-seam';

/** In-process registry lookups are fast; anything slower is unknown. */
const CATALOG_LOOKUP_TIMEOUT_MS = 2_000;

/** v2 `Model.Ref`-shaped: `id` is the model id. */
export interface ModelImageCapabilityRef {
  readonly providerID: string;
  readonly id: string;
}

export interface ModelImageCapabilityCache {
  /** Resolved catalog, or `null` after a failed fetch/timeout. Keep separate
   *  slots: pin checks retry failed/empty reads; image routing stays sticky. */
  promise?: Promise<ImageCatalog | null>;
}

export interface ModelImageCapabilityDeps {
  /** v2 host model registry threaded through `experimental_v2`. */
  readonly modelDomain?: {
    readonly list?: (input?: unknown) => Promise<unknown>;
  };
  /** Caller-owned cache slot; each plugin generation passes a fresh one. */
  readonly cache: ModelImageCapabilityCache;
  /** Catalog lookup deadline; defaults to platform timers. */
  readonly timers?: TimerSeam;
}

type ImageCatalog = ReadonlyMap<
  string,
  ReadonlyMap<string, boolean | undefined>
>;

/** `capabilities.input` is a modalities array such as `['text', 'image']`. */
function imageInputOf(capabilities: unknown): boolean | undefined {
  if (!capabilities || typeof capabilities !== 'object') return undefined;
  const input = (capabilities as { input?: unknown }).input;
  if (Array.isArray(input))
    return input.some(
      (modality) =>
        typeof modality === 'string' && modality.startsWith('image'),
    );
  return undefined;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** v2 `model.list()` payload: `{ data: Model.Info[] }`. Index by the stable
 *  selection `id` that `provider/model` refs name, not the provider-facing
 *  `modelID` (aliases such as `*-fast` share that with their base model). */
function catalogFromModelList(payload: unknown): ImageCatalog {
  const catalog = new Map<string, Map<string, boolean | undefined>>();
  const data = recordOf(payload)?.data;
  if (!Array.isArray(data)) return catalog;
  for (const entry of data) {
    const rec = recordOf(entry);
    const providerID = rec?.providerID;
    const id = rec?.id;
    if (typeof providerID !== 'string' || typeof id !== 'string') continue;
    let models = catalog.get(providerID);
    if (!models) {
      models = new Map<string, boolean | undefined>();
      catalog.set(providerID, models);
    }
    models.set(id, imageInputOf(rec?.capabilities));
  }
  return catalog;
}

async function fetchCatalog(
  deps: ModelImageCapabilityDeps,
): Promise<ImageCatalog> {
  if (deps.modelDomain?.list)
    return catalogFromModelList(await deps.modelDomain.list());
  return new Map();
}

/** One bounded catalog outcome per cache slot; `null` memoizes a fetch failure. */
function catalogPromise(
  deps: ModelImageCapabilityDeps,
): Promise<ImageCatalog | null> {
  deps.cache.promise ??= withTimeout(
    fetchCatalog(deps),
    CATALOG_LOOKUP_TIMEOUT_MS,
    'model catalog lookup timed out',
    deps.timers,
  ).catch(() => null);
  return deps.cache.promise;
}

export async function modelAcceptsImageInput(
  ref: ModelImageCapabilityRef,
  deps: ModelImageCapabilityDeps,
): Promise<boolean | undefined> {
  if (!deps.modelDomain?.list) return undefined;
  // Unknown stays sticky for this slot so late recovery cannot change
  // already-relayed history.
  const catalog = await catalogPromise(deps);
  return catalog?.get(ref.providerID)?.get(ref.id);
}

/**
 * Whether a model reference still resolves in the host catalog: `true`
 * present, `false` only when a successfully loaded catalog positively
 * shows it is gone (provider listed without the model), `undefined`
 * unknown (no catalog source, empty/unparseable payload, provider absent,
 * failed fetch, timeout) — callers keep their default. A missing provider
 * is not proof: v2 `model.list` omits disabled/unauthenticated providers,
 * so a temporarily unavailable provider must not retire a pin. Failed,
 * timed-out, empty and unparseable catalogs clear the memo for the next
 * capture; absent providers stay unknown and memoized.
 */
export async function modelExistsInCatalog(
  ref: ModelImageCapabilityRef,
  deps: ModelImageCapabilityDeps,
): Promise<boolean | undefined> {
  if (!deps.modelDomain?.list) return undefined;
  const pending = catalogPromise(deps);
  const catalog = await pending;
  // Empty or unparseable is unknown, not proof the model is gone.
  if (!catalog || catalog.size === 0) {
    if (deps.cache.promise === pending) deps.cache.promise = undefined;
    return undefined;
  }
  const models = catalog.get(ref.providerID);
  if (!models) return undefined;
  return models.has(ref.id);
}

export type ChatModelAvailability = (
  ref: ModelImageCapabilityRef & { variant?: string },
) => boolean;

/** A fresh chat catalog for new tool selections, not for retiring old pins. */
export async function readChatModelAvailability(
  modelDomain: ModelImageCapabilityDeps['modelDomain'],
): Promise<ChatModelAvailability | undefined> {
  try {
    const data = recordOf(await modelDomain?.list?.({ types: ['chat'] }))?.data;
    if (!Array.isArray(data)) return undefined;
    const available = new Map<string, Set<unknown>>();
    for (const entry of data) {
      const model = recordOf(entry);
      if (model?.enabled === false || (model?.type && model.type !== 'chat'))
        continue;
      if (typeof model?.providerID !== 'string' || typeof model.id !== 'string')
        return undefined;
      available.set(
        `${model.providerID}/${model.id}`,
        new Set(
          Array.isArray(model.variants)
            ? model.variants.map((variant) => recordOf(variant)?.id)
            : [],
        ),
      );
    }
    return ({ providerID, id, variant }) => {
      const variants = available.get(`${providerID}/${id}`);
      return variants !== undefined && (!variant || variants.has(variant));
    };
  } catch {
    return undefined;
  }
}
