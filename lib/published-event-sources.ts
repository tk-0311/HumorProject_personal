import type { SupabaseClient } from '@supabase/supabase-js';

export type PublishedEventSource = { title: string; url: string };
export type PublishedEventSources = {
  byGeneration: Map<string, PublishedEventSource[]>; setupRequired: boolean; error?: string;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unavailable = 'Event details could not be loaded. Refresh to try again.';
const pageSize = 1000;

export function parsePublishedEventSource(value: unknown): PublishedEventSource | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  if (typeof source.title !== 'string' || !source.title.trim() || !source.title.isWellFormed()
    || [...source.title].length > 500 || source.title.includes('\u0000')
    || typeof source.url !== 'string' || !source.url.isWellFormed() || [...source.url].length > 2048
    || !/^https:\/\/events\.columbia\.edu\//.test(source.url) || /[\s\u0000-\u001f\u007f\\#]/u.test(source.url)) return null;
  try {
    const url = new URL(source.url);
    if (url.protocol !== 'https:' || url.hostname !== 'events.columbia.edu' || url.username || url.password || url.port || url.hash) return null;
  } catch { return null; }
  return { title: source.title.trim(), url: source.url };
}

/** Read public event attribution only; publication snapshots own the facts. */
export async function loadPublishedEventSources(client: Pick<SupabaseClient, 'rpc'>, ids: string[]): Promise<PublishedEventSources> {
  const empty = (): PublishedEventSources => ({ byGeneration: new Map(), setupRequired: false });
  const failed = (): PublishedEventSources => ({ ...empty(), error: unavailable });
  if (!Array.isArray(ids) || ids.length > 100 || ids.some(id => typeof id !== 'string' || !uuid.test(id))) return failed();
  const requested = [...new Set(ids.map(id => id.toLowerCase()))];
  if (!requested.length) return empty();
  const allowed = new Set(requested), byGeneration = new Map<string, PublishedEventSource[]>();
  const seen = new Set<string>();
  try {
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await client.rpc('published_event_sources', { p_generation_ids: requested })
        .order('generation_id', { ascending: true }).order('url', { ascending: true }).range(offset, offset + pageSize - 1);
      if (error && ['PGRST202', '42883'].includes(error.code)) return { ...empty(), setupRequired: true };
      if (error || !Array.isArray(data) || data.length > pageSize) return failed();
      const before = seen.size;
      for (const row of data) {
        if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).length !== 3
          || !['generation_id', 'title', 'url'].every(key => Object.hasOwn(row, key))
          || typeof row.generation_id !== 'string' || !allowed.has(row.generation_id.toLowerCase())) return failed();
        const source = parsePublishedEventSource(row);
        if (!source) return failed();
        const generationId = row.generation_id.toLowerCase(), key = `${generationId}\u0000${source.url}`;
        if (seen.has(key)) continue;
        seen.add(key);
        byGeneration.set(generationId, [...(byGeneration.get(generationId) ?? []), source]);
      }
      if (data.length < pageSize) return { byGeneration, setupRequired: false };
      // An ignored pagination range must not cause an endless metadata read.
      if (seen.size === before) return failed();
    }
  } catch { return failed(); }
}
