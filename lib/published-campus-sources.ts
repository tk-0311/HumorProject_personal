import type { SupabaseClient } from '@supabase/supabase-js';
import { memeTextQuery, type MemeFilters } from './meme-search';
import { loadPublishedEventSources, parsePublishedEventSource, type PublishedEventSource } from './published-event-sources';

export type PublishedCampusSource = PublishedEventSource & { kind: 'article' | 'event' };

const generationIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const articleUrlPattern = /^https:\/\/(?:www\.)?columbiaspectator\.com\/news\/\d{4}\/\d{2}\/\d{2}\/[^/?]+\/$/;
const unavailable = 'Campus source details could not be loaded. Refresh to try again.';
const metadataPageSize = 1000;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function parsePublishedCampusSource(value: unknown): PublishedCampusSource | null {
  if (!record(value)) return null;
  if (value.kind === 'event') {
    const event = parsePublishedEventSource(value);
    return event && { kind: 'event', ...event };
  }
  if (value.kind !== 'article' || typeof value.title !== 'string' || !value.title.trim()
    || !value.title.isWellFormed() || [...value.title].length > 500 || value.title.includes('\u0000')
    || typeof value.url !== 'string' || !value.url.isWellFormed() || [...value.url].length > 2048
    || !articleUrlPattern.test(value.url) || /[\s\u0000-\u001f\u007f\\#]/u.test(value.url)) return null;
  return { kind: 'article', title: value.title.trim(), url: value.url };
}

export async function loadCampusCaptionIds(client: Pick<SupabaseClient, 'rpc'>, filters: MemeFilters, offset: number, pageSize: number,
  through = filters.to ? `${filters.to}T23:59:59.999999Z` : null) {
  const { data, error } = await client.rpc('personal_campus_caption_feed', {
    p_kind: filters.source,
    p_keyword_ids: filters.keywords,
    p_text_query: memeTextQuery(filters.topic),
    p_style: filters.style === 'all' ? null : filters.style,
    p_from: filters.from ? `${filters.from}T00:00:00.000Z` : null,
    p_to: through,
    p_limit: pageSize + 1,
    p_offset: offset,
  });
  if (error) return { ids: [], hasMore: false, error };
  if (!Array.isArray(data) || data.length > pageSize + 1 || data.some(row => !record(row)
    || typeof row.id !== 'string' || !generationIdPattern.test(row.id))) {
    return { ids: [], hasMore: false, error: { code: 'INVALID_CAMPUS_FEED' } };
  }
  const ids = data.map((row: { id: string }) => row.id.toLowerCase());
  if (new Set(ids).size !== ids.length) return { ids: [], hasMore: false, error: { code: 'INVALID_CAMPUS_FEED' } };
  return { ids: ids.slice(0, pageSize), hasMore: ids.length > pageSize, error: null };
}

type SourceResult = {
  byGeneration: Map<string, PublishedCampusSource[]>;
  legacyEvents?: Map<string, PublishedEventSource[]>;
  error?: string;
};

export async function loadPublishedCampusSources(client: Pick<SupabaseClient, 'rpc'>, ids: string[]): Promise<SourceResult> {
  const byGeneration = new Map<string, PublishedCampusSource[]>();
  if (!ids.length) return { byGeneration };
  if (ids.length > 100 || ids.some(id => !generationIdPattern.test(id))) return { byGeneration, error: unavailable };
  const requested = [...new Set(ids.map(id => id.toLowerCase()))];
  const allowed = new Set(requested);
  const seen = new Set<string>();

  // Keep the installed event reader working while the generalized reader rolls out.
  async function legacy(error?: string): Promise<SourceResult> {
    const events = await loadPublishedEventSources(client, requested);
    return { byGeneration: new Map(), legacyEvents: events.byGeneration, error: error ?? events.error };
  }

  try {
    for (let offset = 0; ; offset += metadataPageSize) {
      const { data, error } = await client.rpc('published_campus_sources', { p_generation_ids: requested })
        .order('generation_id', { ascending: true }).order('kind', { ascending: true }).order('url', { ascending: true })
        .range(offset, offset + metadataPageSize - 1);
      if (error && ['PGRST202', '42883'].includes(error.code)) return legacy();
      if (error || !Array.isArray(data) || data.length > metadataPageSize) return legacy(unavailable);
      const before = seen.size;
      for (const row of data) {
        if (!record(row) || typeof row.generation_id !== 'string' || !allowed.has(row.generation_id.toLowerCase())) {
          return legacy(unavailable);
        }
        const source = parsePublishedCampusSource(row);
        if (!source) return legacy(unavailable);
        const generationId = row.generation_id.toLowerCase();
        const key = `${generationId}\u0000${source.kind}\u0000${source.url}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const sources = byGeneration.get(generationId) ?? [];
        sources.push(source);
        byGeneration.set(generationId, sources);
      }
      if (data.length < metadataPageSize) return { byGeneration };
      if (before === seen.size) return legacy(unavailable);
    }
  } catch {
    return legacy(unavailable);
  }
}
