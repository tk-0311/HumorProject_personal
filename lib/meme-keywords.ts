import type { SupabaseClient } from '@supabase/supabase-js';
import { memeTextQuery, type MemeFilters, type MemeKeyword } from './meme-search';

const keywordIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const keywordLimit = 500;

export async function loadKeywordCaptionIds(client: Pick<SupabaseClient, 'rpc'>, filters: MemeFilters, pageSize: number,
  offset = (filters.page - 1) * pageSize, through = filters.to ? `${filters.to}T23:59:59.999999Z` : null) {
  const { data, error } = await client.rpc('personal_keyword_caption_feed', {
    p_keyword_ids: filters.keywords,
    p_text_query: memeTextQuery(filters.topic),
    p_style: filters.style === 'all' ? null : filters.style,
    p_from: filters.from ? `${filters.from}T00:00:00.000Z` : null,
    p_to: through,
    p_limit: pageSize + 1,
    p_offset: offset,
  });
  // TABLE(id uuid) is returned as rows, not a UUID array.
  const rows = (error ? [] : data ?? []) as { id: string }[];
  return { ids: rows.slice(0, pageSize).map(row => row.id), hasMore: rows.length > pageSize, error };
}

export async function loadMemeKeywords(client: Pick<SupabaseClient, 'rpc'>): Promise<{ keywords: MemeKeyword[]; error: string | null }> {
  const { data, error } = await client.rpc('personal_list_meme_keywords');
  if (error) {
    console.error('[meme-keywords] Could not load active keywords', { code: error.code });
    return { keywords: [], error: 'Keyword topics are unavailable right now. Text topics are still available.' };
  }
  if (!Array.isArray(data) || data.length > keywordLimit) {
    console.error('[meme-keywords] The keyword catalog response was invalid');
    return { keywords: [], error: 'Keyword topics are unavailable right now. Text topics are still available.' };
  }
  const keywords: MemeKeyword[] = [];
  for (const item of data as unknown[]) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      console.error('[meme-keywords] The keyword catalog response was invalid');
      return { keywords: [], error: 'Keyword topics are unavailable right now. Text topics are still available.' };
    }
    const row = item as Record<string, unknown>;
    if (typeof row.id !== 'string' || !keywordIdPattern.test(row.id) || typeof row.name !== 'string' || !Number.isSafeInteger(row.sort_order) || Number(row.sort_order) < 0) {
      console.error('[meme-keywords] The keyword catalog response was invalid');
      return { keywords: [], error: 'Keyword topics are unavailable right now. Text topics are still available.' };
    }
    keywords.push({ id: row.id.toLowerCase(), name: row.name, sort_order: Number(row.sort_order) });
  }
  if (new Set(keywords.map(keyword => keyword.id)).size !== keywords.length) {
    console.error('[meme-keywords] The keyword catalog response had duplicate IDs');
    return { keywords: [], error: 'Keyword topics are unavailable right now. Text topics are still available.' };
  }
  keywords.sort((left, right) => left.sort_order - right.sort_order || left.id.localeCompare(right.id));
  return { keywords, error: null };
}
