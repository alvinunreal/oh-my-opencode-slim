# Council Agent Guide

Multi-model consensus for cases where you want more than one model's judgment.

## Table of Contents

- [Overview](#overview)
- [Quick Setup](#quick-setup)
- [Configuration](#configuration)
- [Model Fallback Chain](#model-fallback-chain)
- [Choosing the Council Model vs Councillor Models](#choosing-the-council-model-vs-councillor-models)
- [Preset Examples](#preset-examples)
- [Role Prompts](#role-prompts)
- [Usage](#usage)
- [Compatibility Notes](#compatibility-notes)
- [Troubleshooting](#troubleshooting)

---

## Overview

The **Council agent** runs several **councillors** in parallel, then
synthesizes their outputs into one answer.

### What you get

- **Higher confidence** from cross-checking multiple models
- **Diverse perspectives** across providers or model families
- **Graceful degradation** when only some councillors return
- **Configurable presets** for different cost/speed trade-offs

### How it works

Each councillor in a preset is registered as a dynamic subagent named
`councillor-<name>` (e.g. `councillor-alpha`, `councillor-beta`), each
with its own configured model. The primary agent dispatches all councillors
in parallel via the host's native `subagent()` tool at depth 1, and each
councillor appears as its own TUI pane.

A seat session receives only the prompt it is dispatched with — nothing else
from the parent conversation, so the primary embeds a brief summary of
the needed context into each seat prompt. Councillors do have read-only
codebase tools (read/glob/grep and friends); that boundary is enforced by
permission config, never by prompt text.

After dispatching the seats, the primary calls the council agent with
the question plus a final `Seats: <id, id>` line listing every returned
session ID. The harness waits on those exact native child executions, then
attaches each distinct seat's verified final response once before the
synthesizer runs.
The council agent receives the collected replies and can inspect the codebase
with read-only tools before synthesizing. Reply provenance is verified; the
claims themselves are not. Writes, shell commands, Code Mode and delegation
stay denied by default; normal native per-agent permission rules still apply.

> The seat hook verifies each exact `ses_` reference against the calling
> parent before waiting. It attaches only terminal answers from rounds older
> than the synthesis call (see [What you see](#what-you-see)). Cancelling the
> parent call cancels the join; it does not cancel the already-dispatched
> seats.

### Who dispatches whom

The **primary agent** dispatches all councillor seats and the council
synthesizer — the council agent itself dispatches nobody:

```text
User / Primary agent
        |
        +--> subagent(): councillor-alpha (configured model)   } dispatched
        +--> subagent(): councillor-beta  (configured model)   } in parallel
        +--> subagent(): councillor-gamma (configured model)   } by the primary
        |
        v
subagent(agent='council', prompt=<question + 'Seats: <id, id>' line>)
        |
        v   harness resolves the returned IDs and attaches every seat response
Council agent (read-only tools) checks relevant evidence and synthesizes
        |
        v
Structured report: Council Response / Per-Councillor Details / Council Summary
```

### Why councillors stay independent

Councillors never see each other's responses. The council reconciles their
independent findings and may inspect repository evidence without feeding its
conclusions back to the seats.

Choose capable, complementary reviewers before adding seats. Different models
do not guarantee independent errors, and three seats are a configurable
starting point, not a proven optimum. The cited review experiment measured
error coverage, not omos synthesis quality, and matched calls rather than
compute.

A [repeated-review study](https://arxiv.org/abs/2603.16244) cautions against
routine extra rounds; it does not test tool-enabled synthesis. See
[ADR-002](adr/002-council-seat-independence.md) for evidence and limits.

---

## Quick Setup

Add a council model and at least one council preset to your plugin config:

`~/.config/opencode/oh-my-opencode-slim.json`

```jsonc
{
  "preset": "openai",
  "presets": {
    "openai": {
      "council": { "model": "openai/gpt-6" },
    },
  },
  "council": {
    "presets": {
      "default": {
        "alpha": { "model": "openai/gpt-6-luna" },
        "beta": { "model": "google/gemini-3-pro" },
        "gamma": { "model": "openai/gpt-5.3-codex" },
      },
    },
  },
}
```

Ask for a council in your message. Council Mode is **keyword-triggered**:
`council-inject` attaches the procedure and exact seat names to the first
matching user message attributed to a visible primary in the host's agent
catalog. Slim Orchestrator is optional; OpenCode Build or a custom primary can
use the same workflow. Native permissions still authorize every delegation,
including dispatch to hidden seats. The seat list is not in the standing
prompt; later matches reuse the first block.
The matcher skips fenced and inline code and does not trigger on slash
commands. An incidental or negated mention can also attach the procedure;
the hook does not dispatch agents.

If the native agent catalog lookup fails, the Council request stops before
inference. Retry the request after the host recovers; no plugin reload is needed.

- **English**: `council` / `@council`, `councillor`, `consensus`,
  `second opinion`, `roundtable`, `multiple opinions`, `multiple models`,
  `several models`, `multi-model`, `multi-agent`, `panel`, `deliberate`,
  `deliberation`, `diverse perspectives`, `sounding board`
- **简体中文**: `议会`, `顾问团`, `圆桌`, `共识`, `第二意见`, `多方意见`,
  `多模型`, `多个模型`, `几个模型`, `别的模型`, `其他模型`, `多代理`, `多智能体`
- **日本語**: `評議会`, `協議会`, `円卓`, `合意`, `セカンドオピニオン`,
  `複数のモデル`, `マルチエージェント`
- **한국어**: `평의회`, `위원회`, `원탁`, `합의`, `세컨드 오피니언`,
  `여러 모델`, `멀티에이전트`
- **فارسی**: `شورا`, `انجمن`, `میزگرد`, `اجماع`, `نظر دوم`, `چند مدل`, `چندعامله`

```text
What is the safest migration strategy for this schema change? Get a second opinion.
```

---

## Configuration

### Top-level council config

```jsonc
{
  "council": {
    "default_preset": "default",

    "presets": {
      "default": {
        "alpha": { "model": "openai/gpt-6-luna" },
      },
    },
  },
}
```

| Setting          | Type   | Default     | Description                            |
| ---------------- | ------ | ----------- | -------------------------------------- |
| `presets`        | object | -           | **Required.** Named councillor presets |
| `default_preset` | string | `"default"` | Preset used when none is specified     |

### Councillor config

Each entry inside a preset is one councillor:

| Field     | Type            | Required | Description                                                                      |
| --------- | --------------- | -------- | -------------------------------------------------------------------------------- |
| `model`   | string \| array | Yes      | A `provider/model` string, or an ordered fallback chain tried until one responds |
| `variant` | string          | No       | Optional variant/reasoning setting (applies to chain entries without their own)  |
| `prompt`  | string          | No       | Optional role guidance appended to the councillor's system prompt                |

### Council agent (synthesizer) config

The **synthesizer model** is **not** configured inside `council.presets`.

Configure it using the normal agent system:

```jsonc
{
  "presets": {
    "openai": {
      "council": { "model": "openai/gpt-6", "variant": "high" },
    },
  },
}
```

Or with a global override:

```jsonc
{
  "agents": {
    "council": {
      "temperature": 0.2,
    },
  },
}
```

---

## Model Fallback Chain

When `model` is a string, the councillor uses that single model.

When `model` is an array, the councillor walks the chain in order:

```jsonc
{
  "council": {
    "presets": {
      "review": {
        "reviewer": {
          "model": [
            "openai/gpt-6",
            { "id": "google/gemini-3-pro", "variant": "high" },
            "anthropic/claude-opus-4-6",
          ],
          "prompt": "Focus on bugs, edge cases, and failure modes.",
        },
      },
    },
  },
}
```

Entries are `provider/model` strings or `{ "id", "variant" }` objects. The
councillor tries eligible entries in order as failures occur. Terminal empty
replies are marked as unusable; they are not retried by Council assembly.

---

## Choosing the Council Model vs Councillor Models

Two model layers: the **Council agent** model (`@council`, the final synthesis)
and the **councillor** models that fan out in parallel. Configure the Council
agent to change the synthesizer or shared council behavior; configure
councillors to change who votes, model diversity, or role behavior.
`agents.councillor` can set shared seat options (temperature, provider `options`,
color) but **never** the councillor model or variant — those come from
`council.presets.<preset>.<councillor>` (`model` and `variant`). Control each
seat's Skills and MCP access with native
`agents.councillor-<seat>.permissions` rules in `opencode.json[c]`.

---

## Preset Examples

```jsonc
{
  "presets": {
    "openai": {
      "council": { "model": "openai/gpt-6" },
    },
  },
  "council": {
    "default_preset": "balanced",
    "presets": {
      "balanced": {
        "alpha": { "model": "openai/gpt-6-luna" },
        "beta": { "model": "google/gemini-3-pro" },
        "gamma": { "model": "anthropic/claude-opus-4-6" },
      },
    },
  },
}
```

A single-councillor preset uses the same shape with one entry.

---

## Role Prompts

Each councillor can receive its own steering prompt. Prefer inspection scopes
(performance, maintainability) over predetermined verdicts ("always reject").
[Role framing can bias judgment](https://aclanthology.org/2026.findings-emnlp.243/)
in subjective scoring; this is guidance, not a validated omos policy.

```jsonc
{
  "council": {
    "presets": {
      "review-board": {
        "reviewer": {
          "model": "openai/gpt-6-luna",
          "prompt": "Focus on bugs, edge cases, and failure modes.",
        },
        "architect": {
          "model": "google/gemini-3-pro",
          "prompt": "Focus on maintainability, boundaries, and long-term design.",
        },
        "optimizer": {
          "model": "openai/gpt-5.3-codex",
          "prompt": "Focus on performance, latency, and resource usage.",
        },
      },
    },
  },
}
```

The councillor sees the role prompt appended to the tail of its **system
prompt** (not the user prompt):

```text
<councillor system prompt>

<role prompt>
```

---

## Usage

### Invocation

Use a [trigger keyword](#quick-setup) in a message to the primary agent:

```text
Should we use a job queue or an outbox pattern here? Get a council's opinion.
```

Set `disabled_hooks: ["council-inject"]` to skip the keyword-triggered seat list
and procedure. Seats remain callable by their exact IDs when permitted.
Slim still attaches their replies automatically when the synthesizer is called
with a `Seats:` line of child session IDs.

**Disabling the council.** Listing `council` in `disabled_agents` disables
the whole chain. Without council config, the chain is never built.

### What you see

Each councillor is dispatched in parallel as its own TUI pane while it
runs; when idle, councillors are hidden from the @-mention menu (they are
still dispatchable by name). The OMO-Slim sidebar also hides `council`,
`councillor`, and every `councillor-<seat>` row by default; set
`sidebarShowHiddenAgents: true` to render those rows. As they complete,
their responses stream into
the panes. The primary calls the council agent with a `Seats: <id, id>`
line of the dispatch-returned session IDs. The harness waits for those native
executions to settle, then attaches the collected terminal responses to that
single call; the council agent synthesizes the report.

The resolver reads host sessions in both `native` and `off` modes. Only exact
`ses_` IDs belonging to the calling parent resolve. A seat that is still
working after its native wait resolves, an unreadable session, or a prompt
admitted at or after the synthesis call prevents synthesis. A verified
terminal failure or empty reply is marked alongside successful seats. If a
completed compaction removes the input row, Council accepts only an ordered
completed-checkpoint/assistant/idle transcript with no remaining input, an
answer from the current execution, and a matching terminal strictly before the
fixed synthesis cutoff. A second host read after the transcript confirms native
admission/execution evidence; summary text is never used as the original prompt.
This is timestamped evidence, not an atomic transcript snapshot. Compacted seats
that settle at or after the synthesis call remain refused, and admissions after
the confirming read are outside the guarantee. When no seat has usable text,
the call errors without creating a synthesizer.

The join covers the listed references. It cannot discover an omitted seat or
deduplicate a later independent synthesis call with the same references.

### Output

The default synthesis prompt asks for:

1. **Council Response** — the synthesized final answer.
2. **Per-Councillor Details** — each seat's key insight or failure status,
   using its exact seat name.
3. **Council Summary** — agreements, disagreements and their resolution,
   remaining uncertainty, next action, and the consensus level among responding
   seats (`unanimous`, `majority`, or `split`).

Set `agents.council.prompt` to choose a different format. Slim does not add the
default report headings to a replacement prompt.

### Failure behavior

| Scenario              | Behavior                                                                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------- |
| Some councillors fail | After every seat settles, synthesize from the successful ones; failed seats are marked in the report |
| All councillors fail  | The harness returns an error before creating the synthesizer; there is no synthesized answer         |
| Empty seat response   | Marked as failed; a call with no usable reply does not start synthesis                               |
| Seat still running    | The native join waits for completion; no early synthesis or placeholder fallback                     |
| Compacted seat settled before synthesis | A matching completed compaction/idle transcript may verify the terminal answer; the summary is not used as its prompt |
| Seat state unreadable | The call errors before synthesis; unknown evidence is never treated as a failed seat                 |
| Missing `Seats:` line | The call errors before synthesis; the dispatched references must be listed                           |
| Parent call cancelled | The join stops; no synthesizer child is created from that call                                       |

---

## Compatibility Notes

### Removed `master` fields

The `council.master*` keys were removed: ignored with a warning (see
[Retired settings](configuration.md#invalid-or-retired-settings)).

Prefer this instead:

```jsonc
{
  "presets": {
    "openai": {
      "council": { "model": "openai/gpt-6" },
    },
  },
}
```

### Reserved keys inside presets

- A preset key named `master` was removed: the entry is ignored with a warning.
- Nested legacy `councillors` objects were removed: the wrapper and the
  councillors inside it are ignored with a warning. Put councillors directly
  under the preset.

---

## Troubleshooting

### `@council` is missing

Council is only available when `config.council` exists.

Make sure your config includes a `council` block with at least one preset.

### Preset not found

Check:

1. the preset name is correct
2. it exists under `council.presets`
3. `default_preset` points to a real preset when omitted at runtime

### All councillors fail

Verify the configured model IDs exist in your OpenCode environment. Each
councillor model must be a valid `provider/model` identifier your OpenCode
setup can reach.
