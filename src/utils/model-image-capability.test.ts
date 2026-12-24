import { describe, expect, test } from 'bun:test';
import {
  type ModelImageCapabilityDeps,
  modelAcceptsImageInput,
  modelExistsInCatalog,
} from './model-image-capability';
import { createTimerHarness, tick } from './test-timers';

const REF = { providerID: 'p', id: 'm' } as const;

describe('modelAcceptsImageInput', () => {
  test('reads the v2 model registry (modalities array shape)', async () => {
    const deps: ModelImageCapabilityDeps = {
      cache: {},
      modelDomain: {
        list: async () => ({
          data: [
            {
              id: 'vision',
              modelID: 'vision-api',
              providerID: 'p',
              capabilities: { input: ['text', 'image'] },
            },
            {
              id: 'text-only',
              modelID: 'text-only-api',
              providerID: 'p',
              capabilities: { input: ['text'] },
            },
            { id: 'no-capabilities', providerID: 'p' },
          ],
        }),
      },
    };
    await expect(
      modelAcceptsImageInput({ providerID: 'p', id: 'vision' }, deps),
    ).resolves.toBe(true);
    await expect(
      modelAcceptsImageInput({ providerID: 'p', id: 'text-only' }, deps),
    ).resolves.toBe(false);
    await expect(
      modelAcceptsImageInput({ providerID: 'p', id: 'no-capabilities' }, deps),
    ).resolves.toBeUndefined();
    await expect(
      modelAcceptsImageInput({ providerID: 'q', id: 'vision' }, deps),
    ).resolves.toBeUndefined();
  });

  test('reads the model registry and caches it', async () => {
    let calls = 0;
    const deps: ModelImageCapabilityDeps = {
      cache: {},
      modelDomain: {
        list: async () => {
          calls++;
          return {
            data: [
              {
                id: 'vision',
                modelID: 'vision-api',
                providerID: 'p',
                capabilities: { input: ['text', 'image'] },
              },
              {
                id: 'text-only',
                modelID: 'text-only-api',
                providerID: 'p',
                capabilities: { input: ['text'] },
              },
            ],
          };
        },
      },
    };
    await expect(
      modelAcceptsImageInput({ providerID: 'p', id: 'vision' }, deps),
    ).resolves.toBe(true);
    await expect(
      modelAcceptsImageInput({ providerID: 'p', id: 'text-only' }, deps),
    ).resolves.toBe(false);
    await expect(
      modelAcceptsImageInput({ providerID: 'p', id: 'unknown' }, deps),
    ).resolves.toBeUndefined();
    // The catalog is fetched once per generation.
    expect(calls).toBe(1);
  });

  test('resolves undefined without any capability source', async () => {
    await expect(
      modelAcceptsImageInput(REF, { cache: {} }),
    ).resolves.toBeUndefined();
  });

  test('keys the catalog by the stable Model.Info id, not provider modelID', async () => {
    const deps: ModelImageCapabilityDeps = {
      cache: {},
      modelDomain: {
        list: async () => ({
          data: [
            {
              id: 'vision',
              modelID: 'gpt-6-api',
              providerID: 'p',
              capabilities: { input: ['text', 'image'] },
            },
          ],
        }),
      },
    };
    await expect(
      modelAcceptsImageInput({ providerID: 'p', id: 'vision' }, deps),
    ).resolves.toBe(true);
    await expect(
      modelAcceptsImageInput({ providerID: 'p', id: 'gpt-6-api' }, deps),
    ).resolves.toBeUndefined();
  });

  test('keeps aliases distinct when they share one provider modelID', async () => {
    // `gpt-6-fast` aliases `gpt-6` and shares its API id; keying by modelID
    // would collapse the two entries and answer for the wrong model.
    const deps: ModelImageCapabilityDeps = {
      cache: {},
      modelDomain: {
        list: async () => ({
          data: [
            {
              id: 'gpt-6',
              modelID: 'gpt-6-api',
              providerID: 'p',
              capabilities: { input: ['text', 'image'] },
            },
            {
              id: 'gpt-6-fast',
              modelID: 'gpt-6-api',
              providerID: 'p',
              capabilities: { input: ['text'] },
            },
          ],
        }),
      },
    };
    await expect(
      modelAcceptsImageInput({ providerID: 'p', id: 'gpt-6' }, deps),
    ).resolves.toBe(true);
    await expect(
      modelAcceptsImageInput({ providerID: 'p', id: 'gpt-6-fast' }, deps),
    ).resolves.toBe(false);
  });

  test('accepts image-prefixed input modalities like the host check', async () => {
    const deps: ModelImageCapabilityDeps = {
      cache: {},
      modelDomain: {
        list: async () => ({
          data: [
            {
              id: 'png-only',
              providerID: 'p',
              capabilities: { input: ['text', 'image/png'] },
            },
            {
              id: 'audio-only',
              providerID: 'p',
              capabilities: { input: ['text', 'audio'] },
            },
          ],
        }),
      },
    };
    await expect(
      modelAcceptsImageInput({ providerID: 'p', id: 'png-only' }, deps),
    ).resolves.toBe(true);
    await expect(
      modelAcceptsImageInput({ providerID: 'p', id: 'audio-only' }, deps),
    ).resolves.toBe(false);
  });

  test('shares one deadline and caches unknown when the registry never settles', async () => {
    const timers = createTimerHarness();
    const catalog = Promise.withResolvers<unknown>();
    let calls = 0;
    const deps: ModelImageCapabilityDeps = {
      cache: {},
      timers,
      modelDomain: {
        list: () => {
          calls++;
          return catalog.promise;
        },
      },
    };
    let settled = 0;
    const requests = Array.from({ length: 3 }, () =>
      modelAcceptsImageInput(REF, deps).then((value) => {
        settled++;
        return value;
      }),
    );

    await timers.advance(1_999);
    expect(settled).toBe(0);
    expect(calls).toBe(1);
    expect(timers.pending()).toBe(1);
    await timers.advance(1);
    // Assert settlement before awaiting: an unbounded lookup must fail, not hang.
    expect(settled).toBe(3);
    expect(timers.pending()).toBe(0);
    await expect(Promise.all(requests)).resolves.toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(await deps.cache.promise).toBeNull();

    await expect(modelAcceptsImageInput(REF, deps)).resolves.toBeUndefined();
    expect(calls).toBe(1);
    expect(timers.pending()).toBe(0);
  });

  test('clears the deadline when the registry resolves before it', async () => {
    const timers = createTimerHarness();
    const catalog = Promise.withResolvers<unknown>();
    const deps: ModelImageCapabilityDeps = {
      cache: {},
      timers,
      modelDomain: { list: () => catalog.promise },
    };
    let settled = false;
    const request = modelAcceptsImageInput(REF, deps).then((value) => {
      settled = true;
      return value;
    });

    await timers.advance(1_999);
    expect(settled).toBe(false);
    expect(timers.pending()).toBe(1);
    catalog.resolve({
      data: [{ ...REF, capabilities: { input: ['text', 'image'] } }],
    });
    await tick();
    expect(settled).toBe(true);
    expect(timers.pending()).toBe(0);
    await expect(request).resolves.toBe(true);
    await timers.advance(1);
    await expect(modelAcceptsImageInput(REF, deps)).resolves.toBe(true);
    expect(timers.pending()).toBe(0);
  });

  test('a failed fetch resolves undefined and stays cached', async () => {
    const timers = createTimerHarness();
    let calls = 0;
    const deps: ModelImageCapabilityDeps = {
      cache: {},
      timers,
      modelDomain: {
        list: async () => {
          calls++;
          throw new Error('registry unavailable');
        },
      },
    };
    await expect(modelAcceptsImageInput(REF, deps)).resolves.toBeUndefined();
    await expect(modelAcceptsImageInput(REF, deps)).resolves.toBeUndefined();
    // No per-request retry: the failed fetch caches unknown for the generation.
    expect(calls).toBe(1);
    expect(await deps.cache.promise).toBeNull();
    expect(timers.pending()).toBe(0);
  });

  test('late results after a timeout cannot overwrite a reset catalog', async () => {
    for (const outcome of ['resolve', 'reject'] as const) {
      const timers = createTimerHarness();
      const stale = Promise.withResolvers<unknown>();
      let calls = 0;
      const deps: ModelImageCapabilityDeps = {
        cache: {},
        timers,
        modelDomain: {
          list: async () => {
            calls++;
            return calls === 1
              ? stale.promise
              : { data: [{ ...REF, capabilities: { input: ['text'] } }] };
          },
        },
      };
      let settled = false;
      const first = modelAcceptsImageInput(REF, deps).then((value) => {
        settled = true;
        return value;
      });
      await timers.advance(2_000);
      expect(settled).toBe(true);
      await expect(first).resolves.toBeUndefined();
      expect(await deps.cache.promise).toBeNull();
      expect(timers.pending()).toBe(0);

      deps.cache.promise = undefined;
      await expect(modelAcceptsImageInput(REF, deps)).resolves.toBe(false);
      const current = deps.cache.promise;
      if (outcome === 'resolve') {
        stale.resolve({
          data: [{ ...REF, capabilities: { input: ['text', 'image'] } }],
        });
      } else {
        stale.reject(new Error('stale registry failure'));
      }
      await tick();

      expect(deps.cache.promise).toBe(current);
      await expect(modelAcceptsImageInput(REF, deps)).resolves.toBe(false);
      expect(calls).toBe(2);
      expect(timers.pending()).toBe(0);
    }
  });

  test('an in-flight failure cannot replace a newer catalog after reset', async () => {
    const timers = createTimerHarness();
    const stale = Promise.withResolvers<unknown>();
    let calls = 0;
    const deps: ModelImageCapabilityDeps = {
      cache: {},
      timers,
      modelDomain: {
        list: async () => {
          calls++;
          return calls === 1
            ? stale.promise
            : {
                data: [{ ...REF, capabilities: { input: ['text', 'image'] } }],
              };
        },
      },
    };
    const first = modelAcceptsImageInput(REF, deps);
    expect(timers.pending()).toBe(1);
    deps.cache.promise = undefined;
    await expect(modelAcceptsImageInput(REF, deps)).resolves.toBe(true);
    const current = deps.cache.promise;
    expect(timers.pending()).toBe(1);

    stale.reject(new Error('stale registry failure'));
    await expect(first).resolves.toBeUndefined();
    expect(deps.cache.promise).toBe(current);
    await expect(modelAcceptsImageInput(REF, deps)).resolves.toBe(true);
    expect(calls).toBe(2);
    expect(timers.pending()).toBe(0);
  });
});

describe('modelExistsInCatalog', () => {
  const catalogDeps = (): ModelImageCapabilityDeps => ({
    cache: {},
    modelDomain: {
      list: async () => ({
        data: [
          { id: 'live', modelID: 'live-api', providerID: 'p' },
          { id: 'also-live', modelID: 'also-live-api', providerID: 'p' },
        ],
      }),
    },
  });

  test('reports present models and models retired from a listed provider', async () => {
    const deps = catalogDeps();
    await expect(
      modelExistsInCatalog({ providerID: 'p', id: 'live' }, deps),
    ).resolves.toBe(true);
    await expect(
      modelExistsInCatalog({ providerID: 'p', id: 'gone' }, deps),
    ).resolves.toBe(false);
  });

  test('resolves pins by the stable Model.Info id, not provider modelID', async () => {
    const deps = catalogDeps();
    await expect(
      modelExistsInCatalog({ providerID: 'p', id: 'live' }, deps),
    ).resolves.toBe(true);
    // A provider-facing API id is not a selectable model id; only `id` pins.
    await expect(
      modelExistsInCatalog({ providerID: 'p', id: 'live-api' }, deps),
    ).resolves.toBe(false);
  });

  test('pin existence tracks each alias even when modelIDs collide', async () => {
    const deps: ModelImageCapabilityDeps = {
      cache: {},
      modelDomain: {
        list: async () => ({
          data: [
            { id: 'gpt-6', modelID: 'gpt-6-api', providerID: 'p' },
            { id: 'gpt-6-fast', modelID: 'gpt-6-api', providerID: 'p' },
          ],
        }),
      },
    };
    await expect(
      modelExistsInCatalog({ providerID: 'p', id: 'gpt-6' }, deps),
    ).resolves.toBe(true);
    await expect(
      modelExistsInCatalog({ providerID: 'p', id: 'gpt-6-fast' }, deps),
    ).resolves.toBe(true);
    await expect(
      modelExistsInCatalog({ providerID: 'p', id: 'gpt-6-api' }, deps),
    ).resolves.toBe(false);
  });

  test('treats an absent provider as unknown, not retired', async () => {
    // v2 model.list omits disabled/unauthenticated providers, so a missing
    // provider does not prove its models are gone.
    const deps = catalogDeps();
    await expect(
      modelExistsInCatalog({ providerID: 'missing', id: 'live' }, deps),
    ).resolves.toBe(undefined);
    // The catalog stays memoized: absence is a definite read, not a failure.
    expect(deps.cache.promise).toBeDefined();
  });

  test('resolves undefined without any catalog source', async () => {
    await expect(modelExistsInCatalog(REF, { cache: {} })).resolves.toBe(
      undefined,
    );
  });

  test('treats empty or unparseable catalogs as unknown and retries', async () => {
    for (const payload of [{ data: [] }, {}, { data: 'not-an-array' }]) {
      let calls = 0;
      const deps: ModelImageCapabilityDeps = {
        cache: {},
        modelDomain: {
          list: async () => {
            calls++;
            return payload;
          },
        },
      };
      await expect(modelExistsInCatalog(REF, deps)).resolves.toBeUndefined();
      expect(deps.cache.promise).toBeUndefined();
      await expect(modelExistsInCatalog(REF, deps)).resolves.toBeUndefined();
      expect(calls).toBe(2);
    }
  });

  test('a failed fetch resolves undefined and retries on the next call', async () => {
    let calls = 0;
    const deps: ModelImageCapabilityDeps = {
      cache: {},
      modelDomain: {
        list: async () => {
          calls++;
          throw new Error('registry unavailable');
        },
      },
    };
    await expect(modelExistsInCatalog(REF, deps)).resolves.toBeUndefined();
    await expect(modelExistsInCatalog(REF, deps)).resolves.toBeUndefined();
    expect(calls).toBe(2);
  });
});

describe('shared catalog memo', () => {
  type Deferred<T> = ReturnType<typeof Promise.withResolvers<T>>;
  type TimerHarness = ReturnType<typeof createTimerHarness>;
  const freshCatalog = {
    data: [{ ...REF, capabilities: { input: ['text', 'image'] } }],
  };

  for (const order of ['exists-first', 'image-first'] as const) {
    test(`${order} shares one bounded fetch and settles unknown at the deadline`, async () => {
      const timers = createTimerHarness();
      const catalog = Promise.withResolvers<unknown>();
      let calls = 0;
      const deps: ModelImageCapabilityDeps = {
        cache: {},
        timers,
        modelDomain: {
          list: () => {
            calls++;
            return catalog.promise;
          },
        },
      };
      let existsSettled = 0;
      let imageSettled = 0;
      const exists = () =>
        modelExistsInCatalog(REF, deps).then((value) => {
          existsSettled++;
          return value;
        });
      const image = () =>
        modelAcceptsImageInput(REF, deps).then((value) => {
          imageSettled++;
          return value;
        });
      const requests =
        order === 'exists-first' ? [exists(), image()] : [image(), exists()];

      expect(calls).toBe(1);
      expect(timers.pending()).toBe(1);
      await timers.advance(1_999);
      expect(existsSettled).toBe(0);
      expect(imageSettled).toBe(0);
      expect(timers.pending()).toBe(1);
      await timers.advance(1);
      // Settle before await: an unbounded lookup must fail, not hang.
      expect(existsSettled).toBe(1);
      expect(imageSettled).toBe(1);
      expect(timers.pending()).toBe(0);
      await expect(Promise.all(requests)).resolves.toEqual([
        undefined,
        undefined,
      ]);
      expect(calls).toBe(1);
    });
  }

  const staleCases: Array<{
    name: string;
    settle: (stale: Deferred<unknown>, timers: TimerHarness) => Promise<void>;
  }> = [
    {
      name: 'empty catalog',
      settle: async (stale) => stale.resolve({ data: [] }),
    },
    {
      name: 'rejected fetch',
      settle: async (stale) => stale.reject(new Error('stale catalog failure')),
    },
    {
      name: 'timeout',
      settle: async (_stale, timers) => {
        await timers.advance(2_000);
      },
    },
  ];

  for (const { name, settle } of staleCases) {
    test(`a stale exists lookup cannot clear a newer slot (${name})`, async () => {
      const timers = createTimerHarness();
      const stale = Promise.withResolvers<unknown>();
      let calls = 0;
      const deps: ModelImageCapabilityDeps = {
        cache: {},
        timers,
        modelDomain: {
          list: () => {
            calls++;
            return calls === 1 ? stale.promise : freshCatalog;
          },
        },
      };

      const first = modelExistsInCatalog(REF, deps);
      deps.cache.promise = undefined;
      const second = modelExistsInCatalog(REF, deps);
      const current = deps.cache.promise;
      expect(current).toBeDefined();
      await expect(second).resolves.toBe(true);
      expect(deps.cache.promise).toBe(current);

      await settle(stale, timers);
      await expect(first).resolves.toBeUndefined();
      expect(deps.cache.promise).toBe(current);
      const callsBefore = calls;
      await expect(modelExistsInCatalog(REF, deps)).resolves.toBe(true);
      expect(calls).toBe(callsBefore);
    });
  }

  test('keeps capability unknown sticky while pin lookups retry on unknown', async () => {
    const timers = createTimerHarness();
    const catalog = Promise.withResolvers<unknown>();
    let calls = 0;
    const modelDomain = {
      list: () => {
        calls++;
        return catalog.promise;
      },
    };
    const imageDeps: ModelImageCapabilityDeps = {
      cache: {},
      timers,
      modelDomain,
    };
    const pinDeps: ModelImageCapabilityDeps = {
      cache: {},
      timers,
      modelDomain,
    };

    const image = modelAcceptsImageInput(REF, imageDeps);
    await timers.advance(2_000);
    await expect(image).resolves.toBeUndefined();
    expect(await imageDeps.cache.promise).toBeNull();
    expect(timers.pending()).toBe(0);

    const pin = modelExistsInCatalog(REF, pinDeps);
    await timers.advance(2_000);
    await expect(pin).resolves.toBeUndefined();
    expect(pinDeps.cache.promise).toBeUndefined();
    expect(timers.pending()).toBe(0);

    // Late registry recovery is adopted by neither slot, and no retry is
    // scheduled; the sticky image slot keeps its generation-level unknown.
    catalog.resolve(freshCatalog);
    await tick();
    expect(pinDeps.cache.promise).toBeUndefined();
    await expect(
      modelAcceptsImageInput(REF, imageDeps),
    ).resolves.toBeUndefined();
    expect(calls).toBe(2);
    expect(timers.pending()).toBe(0);

    // Only the pin slot retries on its next lookup.
    await expect(modelExistsInCatalog(REF, pinDeps)).resolves.toBe(true);
    expect(calls).toBe(3);
    expect(timers.pending()).toBe(0);
  });
});
