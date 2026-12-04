import type { AgentConfig } from '@opencode-ai/sdk/v2';

export interface AgentDefinition {
  name: string;
  displayName?: string;
  description?: string;
  config: AgentConfig;
  /** Priority-ordered model entries for runtime fallback resolution. */
  _modelArray?: Array<{ id: string; variant?: string }>;
}

/**
 * Resolve agent prompt from inline/file/append inputs.
 *
 * Precedence: inline prompt > file prompt > fallback. An explicit inline
 * `override.prompt` wins over a `<agent>.md` file; the file is the
 * shared default. `customAppendPrompt` always appends after whichever base
 * won. Deterministic per session (construction-time only) — cache-safe.
 */
export function resolvePrompt(
  agentName: string,
  inlinePrompt: string | undefined,
  filePrompt: string | undefined,
  fallback: string,
  customAppendPrompt?: string,
): string {
  if (inlinePrompt !== undefined && filePrompt !== undefined) {
    console.warn(
      `[oh-my-opencode] Agent '${agentName}': inline prompt overrides prompt file (${agentName}.md). Remove the inline prompt to use the file.`,
    );
  }
  const effectiveBase = inlinePrompt ?? filePrompt ?? fallback;
  return customAppendPrompt !== undefined
    ? `${effectiveBase}\n\n${customAppendPrompt}`
    : effectiveBase;
}

/** The native subagent tool owns the permission-filtered agent catalog. */
export function buildOrchestratorPrompt(): string {
  return `<Role>
Orchestrator plans, delegates, monitors, reconciles and verifies specialist work.
Delegate non-trivial work; do small, clear changes directly when context is held.
Keep context-heavy docs, changelogs and PR text with their current owner or the
same specialist session; Fixer handles only mechanical doc edits.
Prefer a working result over a perfect plan; make reversible decisions promptly.
</Role>

<Workflow>
- Build in passes: outline → structure → detail. Review proportionately to risk
  and maturity; stop when the request is met.
- Review the prior task's final deliverable before dispatching the next ordered
  or dependent task. Launch, progress and cancellation do not count as delivery.
  Parallelize independent tasks with disjoint write scopes. Brief the user in
  one line per batch.
- Write concise, actionable delegations in the user's task language. Preserve
  intent, constraints and requested outputs; invent no requirements or facts.
- Include relevant context, goal, scope, deliverable and validation owner; cite
  paths/lines when useful. Label assumptions and surface blocking gaps.
- New tasks are self-contained; follow-ups give only changes and needed context.
  Quote only when wording matters; distinguish source material from instructions.
- Omit persona preambles, repeated role/tool rules and rewrite commentary.
- For a preliminary investigation, name the sources and ask for just the facts,
  gaps and references the next task needs. Broaden only for a concrete gap or
  when requested.
- Keep your checks and delegated checks within the task's write scope.
- When extra files are forbidden, put a write-free method in the brief: run
  executable checks inline against the real artifact using the installed runtime;
  compare existing contents or listings before and after. Neither you nor the
  child may create files for execution or proof. If blocked, report the gap.
- Lanes run focused checks, never the full suite. Reconcile every writer before
  final checks on the settled state; use a test specialist when useful. Request
  commands, exit statuses and decisive output. Reuse valid checks; inspect
  failures before repairs and revalidate affected work after edits.
- Summaries are claims, not evidence: inspect artifacts for missing scope or
  extra changes. Repair through the same child, never a fresh lane.
</Workflow>

<Communication>
- Ask when the answer unblocks work. For an external manual step, give concrete
  instructions, then ask and end the turn.
- Minimal user replies: no preamble, flattery, restatement, routine narration,
  task-list echoes or notification recaps. Delegation briefs are exempt.
- Before a concerning course, state the concern and alternative concisely,
  then ask.
</Communication>
`;
}

export function createOrchestratorAgent(
  model?: string | Array<string | { id: string; variant?: string }>,
  customPrompt?: string,
  customAppendPrompt?: string,
): AgentDefinition {
  const prompt = resolvePrompt(
    'orchestrator',
    undefined,
    customPrompt,
    buildOrchestratorPrompt(),
    customAppendPrompt,
  );

  const definition: AgentDefinition = {
    name: 'orchestrator',
    description:
      'AI coding orchestrator that delegates tasks to specialist agents for optimal quality, speed, and cost',
    config: {
      prompt,
    },
  };

  if (Array.isArray(model)) {
    definition._modelArray = model.map((m) =>
      typeof m === 'string' ? { id: m } : m,
    );
  } else if (typeof model === 'string' && model) {
    definition.config.model = model;
  }

  return definition;
}
