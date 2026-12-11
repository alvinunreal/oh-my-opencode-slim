# src/interview/

## Responsibility

- `patch.ts` rejects unanchored replacements and applies unified diffs to the current spec body; `history.ts`
  collapses the older kickoff copy for active interviews.
- `service.ts` handles quiet state turns, consumed-state dedupe, one patch repair
  prompt, turn status notices, and `/implement` with newest-complete fallback;
  the command's own busy event does not reject a zero-question active spec.
- `../tools/interview-submit-state.ts` is the static quiet submission tool;
  primary agents may use it and subagents are denied by permission projection.
- `document.ts` handles markdown document persistence and releases owned documents when a session is deleted, even without an in-memory manager state (`releaseInterviewDocumentsForSession`).

- Implement the `/interview` command flow:
  - command registration and pre-exec interception,
  - interactive stateful interview prompts,
  - markdown document generation/persistence,
  - local HTTP UI server and shared dashboard mode.
- Keep interview lifecycle synchronized across:
  - in-memory session/interview maps,
  - markdown artifacts under `outputFolder`,
  - dashboard cache used for cross-process recovery and browser polling.
- Support two runtime modes:
  - **per-session mode** (local interview server)
  - **dashboard mode** (distributed cache + shared interview pages).

## Design

- `index.ts` exports `createInterviewManager`.

- `runtime.ts` defines the interview-only session boundary (`messages`,
  `notify`, `continue`, and `rename`). The v2 interview bridge supplies a
  context-backed implementation without expanding the global client shim.

- `manager.ts` (composition root)
  - Chooses mode via `computeInterviewMode`:
    `interview.dashboard === true || interview.port > 0`:
    - per-session mode → `createPerSessionInterviewServer` (`session-server.ts`)
    - dashboard mode → `createDashboardManager` (`dashboard-manager.ts`)
  - Returns event hooks:
    `registerCommand`, `handleCommandExecuteBefore`, `handleEvent`, `dispose`.

- `session-server.ts`
  - Per-session composition: binds a lazy `createInterviewServer({ port: 0 })`
    to a single `createInterviewService`, wiring command/event hooks and
    cleanup.

- `dashboard-manager.ts`
  - Dashboard composition: creates the dashboard server and service, calls
    `tryBecomeDashboard(...)` to elect one process as dashboard,
    non-dashboard processes read auth token via `readDashboardAuthFile(port)`,
    registers/unregisters sessions over HTTP, and pushes state back via
    `/api/interviews/{id}/state`; local queued actions are delivered as soon
    as their owning session is idle, while clients also poll every 10 seconds.

- `createInterviewService` (`service.ts`)
  - Manages interview domain maps:
    - `interviewsById`, `activeInterviewIds`, `sessionBusy`, `sessionModel`.
  - Creates and resumes interviews:
    - `resolveExistingInterviewPath`, `createInterview`, `resumeInterview`.
  - Syncs state from session messages:
    - loads messages,
    - extracts assistant state via `findLatestAssistantState`,
    - fallbacks through `buildFallbackState` when needed,
    - rewrites markdown with `rewriteInterviewDocument`.
  - Injects prompts:
    - kickoff (`buildKickoffPrompt`),
    - resume (`buildResumePrompt`),
    - answer/nudge handling (`buildAnswerPrompt`, `handleNudgeAction`).
  - Handles events:
    - `session.status` updates busy tracking,
    - `session.deleted` marks interview abandoned and drains maps.
  - Pushes updates:
    - `onStateChange` callback for dashboard mode,
    - `onInterviewCreated` callback for immediate registration,
    - optional `openBrowser` for initial UI open.

- `createInterviewServer` (`server.ts`)
  - Owns the per-session HTTP endpoints; HTML rendering lives in `ui.ts`.
  - `createInterviewServerDeps(service, outputFolder, port)` builds the
    service-delegating deps object shared by the per-session server, the
    dashboard fallback server, and the v2 interview bridge.
  - Supports:
    - `GET /`, `GET /api/interviews`, `GET /interview/{id}`
    - `GET /api/interviews/{id}/state`
    - `POST /api/interviews/{id}/answers`
    - `POST /api/interviews/{id}/nudge`
  - Maps domain errors to HTTP status in `getSubmissionStatus`.

- `ui.ts`
  - HTML/JS renderers for interview pages (list/detail), shared
    client-side helpers (clipboard, polling), and the dashboard brand UI;
    uses `escapeHtml` from `src/utils/escape-html.ts`.
  - Questions without options start in free-text mode.

- `dashboard.ts`
  - Implements a shared dashboard server and state cache.
  - Auth path:
    - random token written to `${XDG_DATA_HOME}/opencode/.dashboard-<port>.json`,
    - validated via cookie, query token, or Bearer header.
  - In-memory state/cache contracts:
    - `sessions` registry,
    - `stateCache` keyed by interview ID,
    - pending answers, nudges, comments and chat with claim/ack semantics.
  - Recovery/scan:
    - periodic `rebuildFromFiles()` from markdown frontmatter,
    - session directory discovery via SDK + manual folders,
    - file scanning in known directories and cached file lists.
  - TTL cleanup removes terminal states after 24h.

- Supporting modules:
  - `document.ts`: markdown/file helpers (path resolution, frontmatter,
    title/summary extraction, durable owner release on deletion).
  - `parser.ts`: assistant state parse pipeline (`parseAssistantState`,
    `findLatestAssistantState`, `buildFallbackState`).
  - `prompts.ts`: prompt templates for create/resume/answer/nudge.
  - `helpers.ts`: request parsing and HTML/JSON response helpers.
  - `types.ts`: domain schemas and interview contracts.

## Flow

- `src/v2/interview-bridge.ts` creates the shared interview manager with its
  context-backed session runtime (lazy manager getter and submit-service facade).

- **Per-session mode**
  - lazy manager initialization binds the service and server on first access (unless an explicit dashboard or adopted server makes initialization eager),
  - command hook calls flow directly into the service.

- **Dashboard mode**
  1. `createInterviewManager` invokes `tryBecomeDashboard`.
  2. Dashboard election succeeds:
     - dashboard keeps local cache callbacks (`setStatePushCallback`,
       `setOnInterviewCreated`),
     - self-registers session directory and rebuilds file-derived state.
  3. Election fails:
     - process becomes client session,
     - reads token file,
     - registers with dashboard,
     - pushes state + interview creation over HTTP,
     - polls `/pending` and `/nudge` on idle.
  4. If probe+fallback fails twice, manager falls back to per-session server.

- `handleCommandExecuteBefore`
  - blank input with no active interview starts ideation,
  - matching slug/path resumes an existing interview only for its durable
    frontmatter owner session,
  - otherwise creates a new interview and injects kickoff prompt.

- `handleEvent`
  - on `session.status: idle`:
    - consume dashboard pending answers/nudge first,
    - then refresh interview state so `sessionBusy` is reflected accurately.
  - on `session.deleted`:
    - unregisters session from the dashboard and local bookkeeping.

## Integration

- The v2 interview bridge owns one lazily created manager: the `service` getter
  constructs it on first access, while `submitService` never forces
  construction and reports `no active interview` until one exists. An explicit
  dashboard, configured port, or adopted server keeps initialization eager.
  Unrelated sessions therefore add no execution state.
- On `session.deleted`, a constructed manager runs the full abandonment path.
  With no manager, the bridge calls
  `releaseInterviewDocumentsForSession` directly so durable owner metadata is
  still released after a restart.
- Native v2 text observations use complete `session.text.ended` values keyed
  by the host's `assistantMessageID` and ordinal, distinct from idle boundaries.
- The v2 bridge replays command expansions for each context rebuild without
  re-running interview side effects; uncached historical markers lose their tags.
- v2 service turns use tracked synthetic admissions and retain the session's
  current agent without emitting an agent-switch event.
- Notices produced inside a v2 command context are sent after execution ends,
  rather than being promoted as steer input during the active model turn.
- Uses OpenCode SDK session APIs for messages, prompts, and status events.
- Uses local HTTP server contracts for:
  - dashboard browsing,
  - browser ↔ session sync endpoints,
  - manual file/discovery settings.
- Existing tests cover service, parser, manager, server, dashboard, and helpers
  under `src/interview/*.test.ts`.
- `test-port.ts` provides test-only port binding infrastructure for dashboard
  mode testing, holding ports and failing fast on health probes to prevent
  TOCTOU windows between port discovery and real server binding.

## Repaired lifecycle details

- The interview-only `runtime.ts` boundary owns message reads, notifications,
  orchestrator continuation, and session rename operations. The v2 bridge uses
  this boundary instead of expanding the global client shim.
- `confirm-complete` marks the accepted document complete without requesting
  another model turn.
- Dashboard clients register at `/api/register`, unregister at
  `/api/unregister`, and receive `202 {"status":"queued"}` for deferred
  browser submissions. Session polling claims each queued value and must
  acknowledge it after service delivery; rejected deliveries roll the claim
  back without clearing the answer, chat message, block comment, or nudge.
- Cross-process state pushes omit derived blocks and allow a bounded 4 MiB
  request; other JSON requests retain the 64 KiB limit.
- A disconnected dashboard client falls back to its local server and notifies
  the session; inputs held only by the lost dashboard must be resubmitted.
- Markdown documents persist their owning `sessionID` in frontmatter. A
  different session cannot resume or mutate an owned document, while the
  original session can resume it across plugin processes. Deleting the owner
  releases its documents under the document lock. A cold bridge remembers
  successful deletion cleanup for at most 512 session IDs; incomplete cleanup
  is not cached.
- New documents retain a hash of their original idea so the owning session can
  find them after a restart even if the displayed title changed.
- Transcript boundaries use the last host-generated ascending message ID;
  the previous message count remains a fallback when IDs are unavailable.
