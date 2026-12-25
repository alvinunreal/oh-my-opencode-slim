import path from 'node:path';
import { type ToolDefinition, tool } from '@opencode-ai/plugin';
import { isRecord } from '../utils/guards';

const z = tool.schema;

const DEFAULT_WORKER_URL = 'http://127.0.0.1:37777';
const DEFAULT_TIMEOUT_MS = 3_000;
const USER_AGENT = 'claude-mem-oh-my-opencode-slim/0.1.0';

const INNER_PRIVATE_TAG_RE =
  /<private\b[^>]*>(?:(?!<private\b)[\s\S])*?<\/private>/gi;
const UNCLOSED_PRIVATE_TAG_RE = /<private\b[^>]*>[\s\S]*$/i;

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    '[REDACTED PRIVATE KEY]',
  ],
  [/\bbearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]'],
  [/\bsk-[A-Za-z0-9\-_]{16,}\b/g, '[REDACTED]'],
  [
    /\b(?:gh[pous]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    '[REDACTED]',
  ],
  [/\bAIza[0-9A-Za-z\-_]{20,}\b/g, '[REDACTED]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED]'],
  [/\bxox[bpas]-[0-9A-Za-z-]{10,}\b/g, '[REDACTED]'],
];

export class ClaudeMemValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClaudeMemValidationError';
  }
}

export interface ClaudeMemClientOptions {
  workerUrl?: string;
  project?: string;
  directory?: string;
  token?: string;
  allowSave?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface ClaudeMemOfflineResult {
  ok: false;
  offline: true;
  status?: number;
  error: string;
}

export interface ClaudeMemHealthResult {
  ok: boolean;
  offline?: boolean;
  status?: number;
  data?: unknown;
  error?: string;
}

export interface ClaudeMemSearchResult {
  ok: boolean;
  offline?: boolean;
  status?: number;
  project: string;
  query: string;
  observations: Record<string, unknown>[];
  sessions: Record<string, unknown>[];
  prompts: Record<string, unknown>[];
  semanticContext?: string;
  semanticIds: number[];
  totalResults: number;
  error?: string;
}

export interface ClaudeMemTimelineResult {
  ok: boolean;
  offline?: boolean;
  status?: number;
  project: string;
  text: string;
  ids: number[];
  error?: string;
}

export interface ClaudeMemBatchResult {
  ok: boolean;
  offline?: boolean;
  status?: number;
  project: string;
  observations: Record<string, unknown>[];
  error?: string;
}

export interface ClaudeMemSaveResult {
  ok: boolean;
  offline?: boolean;
  skipped?: boolean;
  reason?: string;
  status?: number;
  project: string;
  data?: unknown;
  error?: string;
}

/**
 * Strip nested or reconstructed `<private>...</private>` blocks iteratively
 * until a fixed point, then strip any trailing unclosed `<private>` block.
 */
export function stripPrivateTags(value: string): string {
  let prev = value;
  while (true) {
    const next = prev.replace(INNER_PRIVATE_TAG_RE, '');
    if (next === prev) break;
    prev = next;
  }
  return prev.replace(UNCLOSED_PRIVATE_TAG_RE, '');
}

/**
 * Redact `<private>` blocks, case-insensitive `Bearer <token>` headers, and
 * common API-key/private-key patterns from text before saving.
 */
export function redactClaudeMemText(value: string): string {
  let result = stripPrivateTags(value);
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

/**
 * Recursively redact `<private>` blocks and secrets across metadata values.
 */
export function redactClaudeMemMetadata(value: unknown): unknown {
  if (typeof value === 'string') {
    return redactClaudeMemText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactClaudeMemMetadata(item));
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[redactClaudeMemText(key)] = redactClaudeMemMetadata(entry);
    }
    return out;
  }
  return value;
}

/**
 * Extract unique positive integer observation IDs (`#123`) from semantic
 * index or timeline text output.
 */
export function parseObservationIds(text: string): number[] {
  const seen = new Set<number>();
  for (const match of text.matchAll(/#(\d+)\b/g)) {
    const id = Number.parseInt(match[1], 10);
    if (Number.isSafeInteger(id) && id > 0) {
      seen.add(id);
    }
  }
  return [...seen];
}

function normalizeWorkerUrl(workerUrl?: string): string {
  const raw = (
    workerUrl ??
    process.env.CLAUDE_MEM_WORKER_URL ??
    DEFAULT_WORKER_URL
  ).trim();
  return raw.replace(/\/+$/, '') || DEFAULT_WORKER_URL;
}

function resolveProjectName(
  explicitProject: string | undefined,
  defaultProject: string | undefined,
  directory: string | undefined,
): string {
  if (explicitProject !== undefined) {
    const trimmed = explicitProject.trim();
    if (!trimmed) {
      throw new ClaudeMemValidationError(
        'Claude-Mem project must be a non-empty string',
      );
    }
    return trimmed;
  }
  const fallback =
    defaultProject?.trim() ||
    (directory ? path.basename(path.resolve(directory)) : '');
  if (!fallback) {
    throw new ClaudeMemValidationError(
      'Claude-Mem project could not be resolved; pass a non-empty project name',
    );
  }
  return fallback;
}

function filterRecordsByProject(
  items: unknown,
  project: string,
): Record<string, unknown>[] {
  if (!Array.isArray(items)) return [];
  const filtered: Record<string, unknown>[] = [];
  for (const item of items) {
    if (!isRecord(item)) continue;
    if (
      Object.hasOwn(item, 'project') &&
      item.project !== undefined &&
      item.project !== null &&
      item.project !== project
    ) {
      continue;
    }
    filtered.push(item);
  }
  return filtered;
}

function buildWorkerHeaders(
  token: string | undefined,
  hasJsonBody: boolean,
): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': USER_AGENT,
    Accept: 'application/json',
  };
  if (hasJsonBody) {
    headers['Content-Type'] = 'application/json';
  }
  const trimmedToken = token?.trim();
  if (trimmedToken) {
    headers['X-Claude-Mem-Token'] = trimmedToken;
    headers.Authorization = `Bearer ${trimmedToken}`;
  }
  return headers;
}

async function requestWorkerJson(
  baseUrl: string,
  route: string,
  init: {
    method: 'GET' | 'POST';
    body?: unknown;
    token?: string;
    timeoutMs: number;
    fetchImpl: typeof fetch;
  },
): Promise<
  { ok: true; status: number; data: unknown } | ClaudeMemOfflineResult
> {
  const url = `${baseUrl}${route}`;
  const hasJsonBody = init.body !== undefined;
  try {
    const response = await init.fetchImpl(url, {
      method: init.method,
      headers: buildWorkerHeaders(init.token, hasJsonBody),
      ...(hasJsonBody ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(init.timeoutMs),
    });
    if (!response.ok) {
      return {
        ok: false,
        offline: true,
        status: response.status,
        error: `Claude-Mem worker returned HTTP ${response.status}`,
      };
    }
    const text = await response.text();
    if (!text.trim()) {
      return { ok: true, status: response.status, data: {} };
    }
    return {
      ok: true,
      status: response.status,
      data: JSON.parse(text) as unknown,
    };
  } catch (err) {
    return {
      ok: false,
      offline: true,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function createClaudeMemClient(options: ClaudeMemClientOptions = {}) {
  const baseUrl = normalizeWorkerUrl(options.workerUrl);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const getToken = () =>
    options.token ?? process.env.CLAUDE_MEM_API_TOKEN ?? undefined;

  return {
    async health(): Promise<ClaudeMemHealthResult> {
      const res = await requestWorkerJson(baseUrl, '/api/health', {
        method: 'GET',
        token: getToken(),
        timeoutMs,
        fetchImpl,
      });
      if (!res.ok) return res;
      return { ok: true, status: res.status, data: res.data };
    },

    async search(params: {
      query: string;
      project?: string;
      type?: string;
      limit?: number;
      semantic?: boolean;
    }): Promise<ClaudeMemSearchResult> {
      const project = resolveProjectName(
        params.project,
        options.project,
        options.directory,
      );
      const query = params.query ?? '';
      const trimmedQuery = query.trim();
      const limit = params.limit ?? 10;

      const qs = new URLSearchParams({
        format: 'json',
        project,
        limit: String(limit),
      });
      if (trimmedQuery) qs.set('query', trimmedQuery);
      if (params.type?.trim()) qs.set('type', params.type.trim());

      const res = await requestWorkerJson(
        baseUrl,
        `/api/search?${qs.toString()}`,
        {
          method: 'GET',
          token: getToken(),
          timeoutMs,
          fetchImpl,
        },
      );
      if (!res.ok) {
        return {
          ...res,
          project,
          query: trimmedQuery,
          observations: [],
          sessions: [],
          prompts: [],
          semanticIds: [],
          totalResults: 0,
        };
      }

      const payload = isRecord(res.data) ? res.data : {};
      const observations = filterRecordsByProject(
        payload.observations,
        project,
      );
      const sessions = filterRecordsByProject(payload.sessions, project);
      const prompts = filterRecordsByProject(payload.prompts, project);

      let semanticContext: string | undefined;
      let semanticIds: number[] = [];
      if (
        trimmedQuery.length >= 3 &&
        (params.semantic === true || observations.length === 0)
      ) {
        const sem = await requestWorkerJson(baseUrl, '/api/context/semantic', {
          method: 'POST',
          body: {
            q: trimmedQuery,
            project,
            limit,
            format: 'index',
          },
          token: getToken(),
          timeoutMs,
          fetchImpl,
        });
        if (
          sem.ok &&
          isRecord(sem.data) &&
          typeof sem.data.context === 'string'
        ) {
          semanticContext = sem.data.context;
          semanticIds = parseObservationIds(sem.data.context);
        }
      }

      return {
        ok: true,
        status: res.status,
        project,
        query: trimmedQuery,
        observations,
        sessions,
        prompts,
        ...(semanticContext !== undefined ? { semanticContext } : {}),
        semanticIds,
        totalResults: observations.length + sessions.length + prompts.length,
      };
    },

    async timeline(params: {
      anchor?: number;
      query?: string;
      project?: string;
      depth_before?: number;
      depth_after?: number;
    }): Promise<ClaudeMemTimelineResult> {
      const project = resolveProjectName(
        params.project,
        options.project,
        options.directory,
      );
      const hasAnchor = params.anchor !== undefined;
      const trimmedQuery = params.query?.trim();
      const hasQuery = Boolean(trimmedQuery);

      if (hasAnchor && hasQuery) {
        throw new ClaudeMemValidationError(
          'Claude-Mem timeline anchor and query are mutually exclusive',
        );
      }
      if (!hasAnchor && !hasQuery) {
        throw new ClaudeMemValidationError(
          'Claude-Mem timeline requires either anchor or query',
        );
      }
      if (
        hasAnchor &&
        (!Number.isInteger(params.anchor) || (params.anchor ?? 0) <= 0)
      ) {
        throw new ClaudeMemValidationError(
          'Claude-Mem timeline anchor must be a positive integer',
        );
      }

      const qs = new URLSearchParams({ project });
      if (hasAnchor) {
        qs.set('anchor', String(params.anchor));
      } else if (trimmedQuery) {
        qs.set('query', trimmedQuery);
      }
      if (params.depth_before !== undefined) {
        qs.set('depth_before', String(params.depth_before));
      }
      if (params.depth_after !== undefined) {
        qs.set('depth_after', String(params.depth_after));
      }

      const res = await requestWorkerJson(
        baseUrl,
        `/api/timeline?${qs.toString()}`,
        {
          method: 'GET',
          token: getToken(),
          timeoutMs,
          fetchImpl,
        },
      );
      if (!res.ok) {
        return { ...res, project, text: '', ids: [] };
      }

      const content =
        isRecord(res.data) && Array.isArray(res.data.content)
          ? res.data.content
          : [];
      const first = isRecord(content[0]) ? content[0] : undefined;
      const text = typeof first?.text === 'string' ? first.text : '';
      return {
        ok: true,
        status: res.status,
        project,
        text,
        ids: parseObservationIds(text),
      };
    },

    async getObservations(params: {
      ids: number[];
      project?: string;
      limit?: number;
    }): Promise<ClaudeMemBatchResult> {
      const project = resolveProjectName(
        params.project,
        options.project,
        options.directory,
      );
      if (!Array.isArray(params.ids) || params.ids.length === 0) {
        throw new ClaudeMemValidationError(
          'Claude-Mem get requires at least one positive integer id',
        );
      }
      const ids = params.ids.filter((id) => Number.isInteger(id) && id > 0);
      if (ids.length !== params.ids.length) {
        throw new ClaudeMemValidationError(
          'Claude-Mem observation ids must be positive integers',
        );
      }

      const res = await requestWorkerJson(baseUrl, '/api/observations/batch', {
        method: 'POST',
        body: {
          ids,
          project,
          countAccess: false,
          limit: params.limit ?? ids.length,
        },
        token: getToken(),
        timeoutMs,
        fetchImpl,
      });
      if (!res.ok) {
        return { ...res, project, observations: [] };
      }

      const raw = Array.isArray(res.data)
        ? res.data
        : isRecord(res.data) && Array.isArray(res.data.observations)
          ? res.data.observations
          : [];
      return {
        ok: true,
        status: res.status,
        project,
        observations: filterRecordsByProject(raw, project),
      };
    },

    async save(params: {
      text: string;
      title?: string;
      project?: string;
      metadata?: Record<string, unknown>;
      cwd?: string;
    }): Promise<ClaudeMemSaveResult> {
      if (options.allowSave === false) {
        throw new ClaudeMemValidationError(
          'Claude-Mem save is disabled by claudeMem.allowSave=false',
        );
      }
      const project = resolveProjectName(
        params.project,
        options.project,
        options.directory,
      );
      if (typeof params.text !== 'string' || !params.text.trim()) {
        throw new ClaudeMemValidationError(
          'Claude-Mem save requires non-empty text',
        );
      }

      const redactedText = redactClaudeMemText(params.text).trim();
      if (!redactedText) {
        return {
          ok: true,
          skipped: true,
          reason: 'Content omitted because all text was redacted',
          project,
        };
      }

      const redactedTitle =
        params.title !== undefined
          ? redactClaudeMemText(params.title).trim()
          : undefined;
      const redactedMetadata =
        params.metadata !== undefined
          ? (redactClaudeMemMetadata(params.metadata) as Record<
              string,
              unknown
            >)
          : undefined;

      const body: Record<string, unknown> = {
        text: redactedText,
        project,
      };
      if (redactedTitle) body.title = redactedTitle;
      if (redactedMetadata !== undefined) body.metadata = redactedMetadata;
      const cwd = params.cwd ?? options.directory;
      if (cwd) body.cwd = cwd;

      const res = await requestWorkerJson(baseUrl, '/api/memory/save', {
        method: 'POST',
        body,
        token: getToken(),
        timeoutMs,
        fetchImpl,
      });
      if (!res.ok) {
        return { ...res, project };
      }
      return {
        ok: true,
        status: res.status,
        project,
        data: res.data,
      };
    },
  };
}

export function createClaudeMemTool(
  options: ClaudeMemClientOptions = {},
): Record<'claude_mem', ToolDefinition> {
  const client = createClaudeMemClient(options);

  const claude_mem = tool({
    description:
      'Query or save persistent cross-session memory via the local Claude-Mem worker (progressive disclosure: search -> timeline -> get; explicit opt-in save; health).',
    args: {
      action: z
        .enum(['health', 'search', 'timeline', 'get', 'save'])
        .describe(
          'Operation: health, search (Step 1 index + semantic fallback), timeline (Step 2 context), get (Step 3 full observations), or save (explicit opt-in write).',
        ),
      project: z
        .string()
        .optional()
        .describe(
          'Project namespace (defaults to current workspace basename).',
        ),
      query: z
        .string()
        .optional()
        .describe(
          'Search query (search/timeline). Mutually exclusive with anchor.',
        ),
      type: z
        .string()
        .optional()
        .describe('Optional observation type filter for search.'),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe('Maximum items to return.'),
      semantic: z
        .boolean()
        .optional()
        .describe('Force semantic fallback on search when query length >= 3.'),
      anchor: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          'Observation ID anchor for timeline. Mutually exclusive with query.',
        ),
      depth_before: z
        .number()
        .int()
        .min(0)
        .max(50)
        .optional()
        .describe('Entries before anchor in timeline.'),
      depth_after: z
        .number()
        .int()
        .min(0)
        .max(50)
        .optional()
        .describe('Entries after anchor in timeline.'),
      ids: z
        .array(z.number().int().positive())
        .optional()
        .describe('Observation IDs to fetch for action="get".'),
      text: z
        .string()
        .optional()
        .describe(
          'Note text to save for action="save" (<private> and secrets are redacted).',
        ),
      title: z
        .string()
        .optional()
        .describe('Optional title for action="save".'),
      metadata: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('Optional JSON metadata object for action="save".'),
    },
    async execute(args) {
      let result: unknown;
      switch (args.action) {
        case 'health':
          result = await client.health();
          break;
        case 'search':
          result = await client.search({
            query: args.query ?? '',
            project: args.project,
            type: args.type,
            limit: args.limit,
            semantic: args.semantic,
          });
          break;
        case 'timeline':
          result = await client.timeline({
            anchor: args.anchor,
            query: args.query,
            project: args.project,
            depth_before: args.depth_before,
            depth_after: args.depth_after,
          });
          break;
        case 'get':
          result = await client.getObservations({
            ids: args.ids ?? [],
            project: args.project,
            limit: args.limit,
          });
          break;
        case 'save':
          result = await client.save({
            text: args.text ?? '',
            title: args.title,
            project: args.project,
            metadata: args.metadata,
          });
          break;
      }
      return JSON.stringify(result, null, 2);
    },
  });

  return { claude_mem };
}
