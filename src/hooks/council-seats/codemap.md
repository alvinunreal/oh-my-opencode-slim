# src/hooks/council-seats/

Council seat assembly loads only when the council agent is present. OpenCode
owns dispatch, execution, and completion delivery.

- `index.ts` exposes `createCouncilSeatHook(input)` with the finalized Council
  identity predicate and `prepare` for the native delegation wrapper. Preparation
  requires a nonempty last `Seats:` line and replaces it with each distinct
  seat's verified terminal result in first-reference order. Other calls pass
  through unchanged.
- `native.ts` exposes `joinNativeSeats`: validates direct ownership of every
  exact `ses_` reference, joins native session waits using the tool call's abort
  signal, then re-reads shared current-round outcome and transcript evidence.
  The synthesis cutoff is fixed before waiting. With no input row, only an
  ordered completed-checkpoint/current-execution assistant/idle window and a
  second matching native admission/execution read can verify a terminal strictly
  before that cutoff; summary text is never input evidence. Unknown, newly busy,
  and newer rounds reject; terminal failed/empty replies become placeholders. One
  local abort scope releases sibling waits/reads on every exit. Five-second
  budgets bound ownership and evidence reads, never the discussion.
- `index.test.ts` exercises the same preparation/executor interface with
  deterministic host, clock, timer and wait fixtures: mixed/all-failed results,
  cancellation, read failures, duplicate references and stale/newer rounds.
