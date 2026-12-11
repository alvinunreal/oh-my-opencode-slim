# ADR-005: Require merge checks only when they apply

**Date:** 2026-12-03
**Status:** Proposed

## Context

[PR #1981](https://github.com/alvinunreal/oh-my-opencode-slim/pull/1981) changed
only three records under `.out-of-scope/`. CI and Package Smoke excluded those
paths. The automated reviewer treated the absent results as missing, even
though GitHub reported no required checks for the PR.

## Decision

Use the workflow triggers to determine which checks the PR review policy
expects. GitHub-required checks remain mandatory regardless of workflow
filters. The [merge check rules](../agents/issue-tracker.md#merge-checks) define
how to distinguish an excluded workflow from a missing result.

Keep the path filters instead of running the full CI and Package Smoke matrix
on every PR. Do not exempt Markdown as a class: a root `README.md` change
triggers Package Smoke even though CI excludes it. The mutation gate described
in [ADR-004](004-survivor-ledger-verified-by-gate.md) applies to PRs covered by CI,
not to PRs excluded by its trigger.

## Consequences

Reviewers can report why a check is not applicable without inventing a passing
result. A missing result from an applicable workflow still blocks merge.
Automated reviewers must read the merge check rules. To resolve an existing
verdict such as #1981, apply the rule and re-review the same PR revision.
