import { normalizeModelOption } from './v2/preset-manager';

/** provider/model-id -> configured display name, for sidebar rendering. */
export async function fetchModelNameMap(api: {
  client?: unknown;
  directory?: string;
}): Promise<Record<string, string>> {
  const client = api.client as
    | {
        model?: {
          list?: (input: {
            location?: { directory: string };
          }) => Promise<unknown>;
        };
      }
    | undefined;
  if (typeof client?.model?.list !== 'function') return {};
  const response = await client.model.list({
    ...(api.directory ? { location: { directory: api.directory } } : {}),
  });
  const entries = Array.isArray(response)
    ? response
    : (response as { data?: unknown } | undefined)?.data;
  if (!Array.isArray(entries)) return {};
  const names: Record<string, string> = {};
  for (const entry of entries) {
    const option = normalizeModelOption(entry);
    if (option) names[option.value] = option.title;
  }
  return names;
}
