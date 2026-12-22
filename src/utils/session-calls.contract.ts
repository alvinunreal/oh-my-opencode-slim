/**
 * Compile-time contract for OpenCode session/tool client call shapes.
 *
 * WHY THIS EXISTS
 * ---------------
 * The internal factory client (`input.client`, typed by the local
 * `PluginClient` contract) uses nested `{ path, query, body }` inputs.
 * `src/v2/client-shim.ts` implements this convention against native methods.
 * A premature v2 migration shipped FLAT shapes (`{ sessionID }`) against that
 * v1 runtime client. Unit tests mocked the client with `as never`/`as any`
 * and test files are excluded from `tsc` (the tsconfig excludes `*.test.ts`), so
 * the shape mismatch was never caught at compile time.
 *
 * This file is NOT a `.test.ts` — it lives in `src/` so `bun run typecheck`
 * compiles it. The valid calls pin the exact shapes the source produces; the
 * `@ts-expect-error` blocks assert the broken flat shapes are REJECTED. If a
 * revert re-introduces a flat call, `tsc --noEmit` fails.
 *
 * It is type-only: the no-op handle means nothing executes. It has no runtime
 * test and is intentionally not part of the bun test suite.
 */

import type { PluginClient } from '../plugin-contract';

// A typed handle to the real runtime client. Methods are no-ops; this file
// only proves the TYPE contract, never real HTTP.
const noop = () => ({});
const client = {
  session: {
    abort: noop,
    messages: noop,
    get: noop,
    prompt: noop,
    promptAsync: noop,
  },
} as unknown as PluginClient;

// ---------------------------------------------------------------------------
// Valid: the nested { path, query, body } shapes the source uses today.
// Any of these failing means the source no longer matches the runtime type.
// ---------------------------------------------------------------------------

// abort (foreground-fallback, cancel-task, index.ts)
client.session.abort?.({ path: { id: 'ses_x' } });

// messages (foreground-fallback tail, child-transcript fetchChildTranscript)
client.session.messages?.({
  path: { id: 'ses_x' },
  query: { directory: '/d', limit: 1 },
});

// get (foreground fallback and native child sessions)
client.session.get?.({ path: { id: 'ses_x' }, query: { directory: '/d' } });

// prompt (interview, v2 session-submit)
client.session.prompt({
  path: { id: 'ses_x' },
  query: { directory: '/d' },
  body: {
    model: { providerID: 'p', modelID: 'm' },
    system: 's',
    tools: { read: false },
    parts: [{ type: 'text', text: 'body' }],
  },
});

// promptAsync (foreground-fallback)
client.session.promptAsync({
  path: { id: 'ses_x' },
  body: {
    agent: 'orchestrator',
    parts: [{ type: 'text', text: 'nudge' }],
  },
});

// promptAsync with directory query (foreground fallback)
client.session.promptAsync({
  path: { id: 'ses_x' },
  query: { directory: '/d' },
  body: {
    agent: 'orchestrator',
    model: { providerID: 'p', modelID: 'm' },
    parts: [{ type: 'text', text: 'wake' }],
  },
});

// ---------------------------------------------------------------------------
// Rejected: the v2-flat shapes the migration shipped. Each must be a type
// error. If one stops erroring, the client type drifted (or a flat call was
// re-introduced) — investigate before removing the @ts-expect-error.
// ---------------------------------------------------------------------------

// @ts-expect-error v2-flat sessionID is not a valid v1 runtime abort shape
client.session.abort?.({ sessionID: 'ses_x' });

// @ts-expect-error v2-flat sessionID is not a valid get shape
client.session.get?.({ sessionID: 'ses_x', directory: '/d' });

// @ts-expect-error v2-flat sessionID is not a valid messages shape
client.session.messages?.({ sessionID: 'ses_x' });

client.session.prompt({
  // @ts-expect-error v2-flat sessionID
  sessionID: 'ses_x',
  parts: [{ type: 'text', text: 'x' }],
});

client.session.promptAsync({
  // @ts-expect-error v2-flat sessionID
  sessionID: 'ses_x',
  parts: [{ type: 'text', text: 'x' }],
});

// v1 prompt body does not declare top-level variant
client.session.prompt({
  path: { id: 'ses_x' },
  body: { parts: [{ type: 'text', text: 'x' }] },
  // @ts-expect-error top-level variant is not part of the v1 prompt body
  variant: 'high',
});

// v1 promptAsync body does not declare variant
client.session.promptAsync({
  path: { id: 'ses_x' },
  query: { directory: '/d' },
  body: {
    parts: [{ type: 'text', text: 'x' }],
    // @ts-expect-error variant is not part of the v1 promptAsync body
    variant: 'high',
  },
});
