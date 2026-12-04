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

Once every councillor has responded (or the primary's bounded wait on
a silent seat expires — see [Failure behavior](#failure-behavior)), the
primary calls the council agent with the question plus a final
`Seats: <id, id>` line listing the session IDs the seat dispatches returned;
the harness resolves those IDs and attaches the full stored responses
before the call runs, so the primary never re-types the seat text
itself. The
council agent itself waits for no one: it has no tools and starts from
whatever its context carries.

> The seat hook reads each child session and its transcript from the host. It
> only attaches answers attributable to a seat's newest prompt before synthesis
> started (see [What you see](#what-you-see)).

### Who dispatches whom

The **primary agent** dispatches all councillor seats and the council
synthesizer — the council agent itself dispatches nobody (it has no tools):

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
Council agent (no tools) synthesizes the responses
        |
        v
Structured report: Council Response / Per-Councillor Details / Council Summary
```

### Why councillors stay independent

Councillors never see each other's responses. Each seat is dispatched
with only the prompt it needs, and the council agent synthesizes all of
them afterward. This is deliberate — the reason a council beats a single
model is that seats on different models make *different* mistakes, not
that they get to argue.

Measured finding-level overlap between same-model reviewers runs 52–62%;
across different models it drops to 37–46%. A three-seat council is
already the mix of differently-biased reviewers that does the work.
Adding a stage where seat B critiques seat A would trade that
independence away for a review round with no measured accuracy gain
behind it — and [a repeated-review study](https://arxiv.org/abs/2603.16244)
found recall gains outweighed by precision and F1 degradation as false
positives grew.

The practical corollary when you build a lineup: **seat quality outranks
seat count.** In testing, the spread between the strongest and weakest
reviewer model was larger than the entire spread across all same-model
setups, and the weakest reviewer scored below baseline self-review. A seat
that fails over to a weak model dilutes the council rather than adding
to it.

Full reasoning, evidence, and the alternatives that were ruled out:
[ADR-002: Council seats stay independent](adr/002-council-seat-independence.md).

---

## Quick Setup

Add a council model and at least one council preset to your plugin config:

`~/.config/opencode/oh-my-opencode-slim.json`

```jsonc
{
  "preset": "openai",
  "presets": {
    "openai": {
      "council": { "model": "openai/gpt-6" }
    }
  },
  "council": {
    "presets": {
      "default": {
        "alpha": { "model": "openai/gpt-6-luna" },
        "beta": { "model": "google/gemini-3-pro" },
        "gamma": { "model": "openai/gpt-5.3-codex" }
      }
    }
  }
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
        "alpha": { "model": "openai/gpt-6-luna" }
      }
    }
  }
}
```

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `presets` | object | - | **Required.** Named councillor presets |
| `default_preset` | string | `"default"` | Preset used when none is specified |

### Councillor config

Each entry inside a preset is one councillor:

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `model` | string \| array | Yes | A `provider/model` string, or an ordered fallback chain tried until one responds |
| `variant` | string | No | Optional variant/reasoning setting (applies to chain entries without their own) |
| `prompt` | string | No | Optional role guidance appended to the councillor's system prompt |

### Council agent (synthesizer) config

The **synthesizer model** is **not** configured inside `council.presets`.

Configure it using the normal agent system:

```jsonc
{
  "presets": {
    "openai": {
      "council": { "model": "openai/gpt-6", "variant": "high" }
    }
  }
}
```

Or with a global override:

```jsonc
{
  "agents": {
    "council": {
      "temperature": 0.2
    }
  }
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
            "anthropic/claude-opus-4-6"
          ],
          "prompt": "Focus on bugs, edge cases, and failure modes."
        }
      }
    }
  }
}
```

Entries are `provider/model` strings or `{ "id", "variant" }` objects. The
councillor tries eligible entries in order as failures occur. The primary
retries an empty seat once.

---

## Choosing the Council Model vs Councillor Models

Two model layers: the **Council agent** model (`@council`, the final synthesis)
and the **councillor** models that fan out in parallel. Configure the Council
agent to change the synthesizer or shared council behavior; configure
councillors to change who votes, model diversity, or role behavior.
`agents.councillor` can set shared councillor options (temperature, provider
`options`, MCPs, skills, color) but **never** the councillor model or variant —
those come from `council.presets.<preset>.<councillor>` (`model` and `variant`).

---

## Preset Examples

```jsonc
{
  "presets": {
    "openai": {
      "council": { "model": "openai/gpt-6" }
    }
  },
  "council": {
    "default_preset": "balanced",
    "presets": {
      "balanced": {
        "alpha": { "model": "openai/gpt-6-luna" },
        "beta": { "model": "google/gemini-3-pro" },
        "gamma": { "model": "anthropic/claude-opus-4-6" }
      }
    }
  }
}
```

A single-councillor preset uses the same shape with one entry.

---
## Role Prompts

Each councillor can receive its own steering prompt:

```jsonc
{
  "council": {
    "presets": {
      "review-board": {
        "reviewer": {
          "model": "openai/gpt-6-luna",
          "prompt": "Focus on bugs, edge cases, and failure modes."
        },
        "architect": {
          "model": "google/gemini-3-pro",
          "prompt": "Focus on maintainability, boundaries, and long-term design."
        },
        "optimizer": {
          "model": "openai/gpt-5.3-codex",
          "prompt": "Focus on performance, latency, and resource usage."
        }
      }
    }
  }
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
the panes. Once all councillors have responded (or failed), the
primary calls the council agent with a `Seats: <id, id>` line of the
dispatch-returned session IDs, and
the harness attaches the collected responses to that call; the council
agent synthesizes the report.

The resolver reads host sessions in both `native` and `off` modes. Only exact
`ses_` IDs belonging to the calling parent resolve. A seat still working on
its latest prompt reports `[no response — still running]`. Unreadable sessions
and prompts admitted at or after synthesis started get a `[no response — …]`
placeholder instead of historical text.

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

| Scenario | Behavior |
|----------|----------|
| Some councillors fail | Synthesize from the successful ones; failed seats are marked in the report |
| All councillors fail | The report lists every seat as failed; there is no synthesized answer to present |
| Empty seat response | Retried once, then marked as failed if still empty |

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
      "council": { "model": "openai/gpt-6" }
    }
  }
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
