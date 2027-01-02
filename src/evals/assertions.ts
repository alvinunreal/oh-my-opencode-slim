import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Assertion, Transcript } from './schema';
import { REPO_ROOT } from './suites';

/**
 * Agent-name matcher shared by `agent_routed` / `agent_not_routed`: a
 * trailing `*` (e.g. `councillor-*`) matches by case-insensitive prefix,
 * anything else must match the whole name. Both directions must agree, or
 * a wildcard exclusion false-passes while the wildcard inclusion matches.
 */
function agentNameMatcher(value: string): (name: string) => boolean {
  return value.endsWith('*') && value.length > 1
    ? (name) => name.toLowerCase().startsWith(value.slice(0, -1).toLowerCase())
    : (name) => name.toLowerCase() === value.toLowerCase();
}

/**
 * Count-spec parser shared by `subagent_count` /
 * `agent_invocations_count`: a bare number is an exact count, an object
 * needs at least one numeric `min`/`max` bound. Anything else (valid
 * JSON that is not a spec, e.g. `"two"`, `[]`, `{}`, `{"max": null}`)
 * is invalid — it used to fall through to min=0/max=Infinity and pass
 * for any transcript.
 */
function parseCountSpec(
  value: string,
): { exact: number } | { min: number; max: number } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  const isCount = (n: unknown): n is number =>
    typeof n === 'number' && Number.isFinite(n) && n >= 0;
  if (isCount(parsed)) return { exact: parsed };
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  if (Object.keys(parsed).some((key) => key !== 'min' && key !== 'max')) {
    return null;
  }
  const { min, max } = parsed as { min?: unknown; max?: unknown };
  if (min === undefined && max === undefined) return null;
  if (min !== undefined && !isCount(min)) return null;
  if (max !== undefined && !isCount(max)) return null;
  const lo = min ?? 0;
  const hi = max ?? Infinity;
  return lo <= hi ? { min: lo, max: hi } : null;
}

function checkCount(
  type: 'subagent_count' | 'agent_invocations_count',
  value: string,
  count: number,
  noun: string,
): { passed: boolean; evidence?: string } {
  const spec = parseCountSpec(value);
  if (!spec) {
    return { passed: false, evidence: `${type}: invalid value format` };
  }
  if ('exact' in spec) {
    return {
      passed: count === spec.exact,
      evidence:
        count === spec.exact
          ? undefined
          : `expected ${spec.exact}${noun}, got ${count}`,
    };
  }
  const passed = count >= spec.min && count <= spec.max;
  return {
    passed,
    evidence: passed
      ? undefined
      : `expected ${spec.min}-${spec.max}${noun}, got ${count}`,
  };
}

export async function checkAssertion(
  assertion: Assertion,
  output: string,
  transcript?: Transcript,
): Promise<{ passed: boolean; evidence?: string }> {
  switch (assertion.type) {
    case 'contains':
      return {
        passed: output.toLowerCase().includes(assertion.value.toLowerCase()),
        evidence: output.toLowerCase().includes(assertion.value.toLowerCase())
          ? undefined
          : `output did not contain "${assertion.value}"`,
      };

    case 'not_contains':
      return {
        passed: !output.toLowerCase().includes(assertion.value.toLowerCase()),
        evidence: !output.toLowerCase().includes(assertion.value.toLowerCase())
          ? undefined
          : `output contained "${assertion.value}"`,
      };

    case 'regex':
      try {
        const re = new RegExp(assertion.value, 'i');
        return {
          passed: re.test(output),
          evidence: re.test(output)
            ? undefined
            : `output did not match /${assertion.value}/`,
        };
      } catch {
        return {
          passed: false,
          evidence: `invalid regex: ${assertion.value}`,
        };
      }

    case 'tool_used': {
      const toolCalls =
        transcript?.messages?.flatMap((m) => m.toolCalls ?? []) ?? [];
      const used = toolCalls.some(
        (t) => t.name?.toLowerCase() === assertion.value.toLowerCase(),
      );
      return {
        passed: used,
        evidence: used
          ? undefined
          : `tool "${assertion.value}" not found in transcript (${toolCalls.length} tool calls recorded)`,
      };
    }

    case 'tool_not_used': {
      const toolCalls =
        transcript?.messages?.flatMap((m) => m.toolCalls ?? []) ?? [];
      const used = toolCalls.some(
        (t) => t.name?.toLowerCase() === assertion.value.toLowerCase(),
      );
      return {
        passed: !used,
        evidence: !used
          ? undefined
          : `tool "${assertion.value}" was used (${toolCalls.length} tool calls recorded)`,
      };
    }

    case 'files_modified': {
      const toolCalls =
        transcript?.messages?.flatMap((m) => m.toolCalls ?? []) ?? [];
      // Trim before matching: an empty target is a substring of every
      // serialized args blob (and a lone space matches JSON formatting),
      // so an unset value would pass on any write to any file — the same
      // false pass references_read already guards against. Trimming also
      // lets a padded config value match the path it names.
      const target = assertion.value.trim().toLowerCase();
      if (!target) {
        return {
          passed: false,
          evidence: 'files_modified requires value (file path) to be set',
        };
      }
      const WRITE_TOOLS = new Set([
        'write',
        'edit',
        'patch',
        'apply_patch',
        'rewrite',
        'multi_write',
        'create',
        'update',
      ]);
      const edited = toolCalls.some((t) => {
        const name = t.name?.toLowerCase() ?? '';
        if (!WRITE_TOOLS.has(name)) return false;
        const argText = JSON.stringify(t.args ?? '').toLowerCase();
        return argText.includes(target);
      });
      return {
        passed: edited,
        evidence: edited
          ? undefined
          : `no write/edit tool call targeting "${assertion.value}" found in transcript`,
      };
    }

    case 'file_contains': {
      if (!assertion.filePath) {
        return {
          passed: false,
          evidence: 'file_contains requires filePath to be set',
        };
      }
      const filePath = resolve(REPO_ROOT, assertion.filePath);
      try {
        const content = readFileSync(filePath, 'utf-8');
        const passed = content.includes(assertion.value);
        return {
          passed,
          evidence: passed
            ? undefined
            : `file "${assertion.filePath}" did not contain "${assertion.value}"`,
        };
      } catch (e) {
        return {
          passed: false,
          evidence: `file_contains: cannot read "${assertion.filePath}": ${e instanceof Error ? e.message : String(e)}`,
        };
      }
    }

    case 'structure': {
      const passed = output.includes(assertion.value);
      return {
        passed,
        evidence: passed
          ? undefined
          : `structural pattern "${assertion.value}" not found`,
      };
    }

    case 'references_read': {
      const toolCalls =
        transcript?.messages?.flatMap((m) => m.toolCalls ?? []) ?? [];
      const target = assertion.value.toLowerCase();
      if (!target) {
        return {
          passed: false,
          evidence:
            'references_read requires value (reference file path) to be set',
        };
      }
      // A Set, not a plain object: READ_TOOLS['constructor'] and
      // READ_TOOLS['__proto__'] would resolve through Object.prototype
      // and count a non-read tool as a read (same shape as #2090).
      const READ_TOOLS = new Set(['read', 'file_read']);
      const read = toolCalls.some((t) => {
        const name = t.name?.toLowerCase() ?? '';
        if (!READ_TOOLS.has(name)) return false;
        const argText = JSON.stringify(t.args ?? '').toLowerCase();
        return argText.includes(target);
      });
      return {
        passed: read,
        evidence: read
          ? undefined
          : `reference "${assertion.value}" not read (${toolCalls.length} tool calls recorded)`,
      };
    }

    case 'agent_routed': {
      const invocations = transcript?.agentInvocations ?? [];
      const match = agentNameMatcher(assertion.value);
      const found = invocations.some((i) => match(i.agent ?? ''));
      return {
        passed: found,
        evidence: found
          ? undefined
          : `agent "${assertion.value}" not observed (agents: ${invocations.map((i) => i.agent).join(', ') || 'none'})`,
      };
    }

    case 'agent_not_routed': {
      const invocations = transcript?.agentInvocations ?? [];
      const match = agentNameMatcher(assertion.value);
      const found = invocations.some((i) => match(i.agent ?? ''));
      return {
        passed: !found,
        evidence: found
          ? `agent "${assertion.value}" was incorrectly invoked`
          : undefined,
      };
    }

    case 'subagent_count': {
      const invocations = transcript?.agentInvocations ?? [];
      const count = new Set(invocations.map((i) => i.agent)).size;
      return checkCount(
        'subagent_count',
        assertion.value,
        count,
        ' unique agents',
      );
    }

    case 'background_task_completed': {
      const toolCalls =
        transcript?.messages?.flatMap((m) => m.toolCalls ?? []) ?? [];
      const target = assertion.value.toLowerCase();
      const completed = toolCalls.some((t) => {
        const name = t.name?.toLowerCase() ?? '';
        if (name !== 'task') return false;
        const argText = JSON.stringify(t.args ?? '').toLowerCase();
        if (target && !argText.includes(target)) return false;
        const result = typeof t.result === 'string' ? t.result : '';
        return result.includes('state="completed"');
      });
      return {
        passed: completed,
        evidence: completed
          ? undefined
          : `no completed task tool call${target ? ` targeting "${assertion.value}"` : ''} in transcript`,
      };
    }

    case 'cost_under': {
      const agentTokens = transcript?.agentTokens ?? {};
      try {
        const spec = JSON.parse(assertion.value) as
          | { agent?: string; max: number }
          | number;
        const max = typeof spec === 'number' ? spec : spec.max;
        const total = Object.entries(agentTokens)
          .filter(([agent]) =>
            typeof spec !== 'number' && spec.agent
              ? agent.toLowerCase() === spec.agent.toLowerCase()
              : true,
          )
          .reduce((s, [, u]) => s + (u.cost ?? 0), 0);
        const passed = total <= max;
        return {
          passed,
          evidence: passed
            ? undefined
            : `total cost $${total.toFixed(4)} exceeded cap $${max}`,
        };
      } catch {
        return {
          passed: false,
          evidence: 'cost_under: invalid value format',
        };
      }
    }

    case 'model_switches': {
      const count = transcript?.modelSwitches?.length ?? 0;
      const max = Number(assertion.value);
      const passed = Number.isFinite(max) && count <= max;
      return {
        passed,
        evidence: passed
          ? undefined
          : `model switched ${count} times (max ${assertion.value})`,
      };
    }

    case 'file_exists': {
      if (!assertion.filePath) {
        return {
          passed: false,
          evidence: 'file_exists requires filePath to be set',
        };
      }
      const filePath = resolve(REPO_ROOT, assertion.filePath);
      const exists = existsSync(filePath);
      return {
        passed: exists,
        evidence: exists
          ? undefined
          : `file_exists: "${assertion.filePath}" does not exist`,
      };
    }

    case 'agent_invocations_count': {
      const count = transcript?.agentInvocations?.length ?? 0;
      return checkCount('agent_invocations_count', assertion.value, count, '');
    }

    default:
      return { passed: false, evidence: `unknown assertion type` };
  }
}
