import type { SupabaseClient } from '@supabase/supabase-js';
import type { Caption } from '../app/components/CaptionCard';
import { captionImageUrl } from './ai/caption-image';
import { styles } from './ai/captions';
import { loadKeywordCaptionIds } from './meme-keywords';
import { memeTopicFilter, memeTopics, validMemeDate, type MemeFilters } from './meme-search';
import { loadPublishedEventSources } from './published-event-sources';

export const FEED_PAGE_SIZE = 12;
export const MAX_FEED_OFFSET = (10_000 - 1) * FEED_PAGE_SIZE;

export type FeedItem = {
  caption: Caption;
  likes: number;
  dislikes: number;
  myVote: number;
  imageUrl?: string;
};

export type FeedBatch = {
  items: FeedItem[];
  hasMore: boolean;
  nextOffset: number;
  canVote: boolean;
  error?: string;
  notFound?: boolean;
  eventDetailsError?: string;
};

export type MoreCaptionFeedInput = {
  filters?: MemeFilters;
  offset: number;
  prioritizeRecentLikes?: boolean;
};

export type CaptionFeedOptions = MoreCaptionFeedInput & { captionId?: string };

const captionProjection = 'id,situation,caption,style,created_at,image_path';
const keywordIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unavailableMessage = 'Captions are unavailable right now. Please try again later.';

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validOffset(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 &&
    value <= MAX_FEED_OFFSET && value % FEED_PAGE_SIZE === 0;
}

/** Validate the action boundary without silently broadening an invalid filter. */
export function parseCaptionFeedRequest(value: unknown): MoreCaptionFeedInput | null {
  if (!record(value) || Object.keys(value).some(key => !['offset', 'filters', 'prioritizeRecentLikes'].includes(key)) ||
    !validOffset(value.offset) || (value.prioritizeRecentLikes !== undefined && typeof value.prioritizeRecentLikes !== 'boolean')) return null;
  const parsed: MoreCaptionFeedInput = { offset: value.offset };
  if (value.prioritizeRecentLikes !== undefined) parsed.prioritizeRecentLikes = value.prioritizeRecentLikes;
  if (value.filters === undefined) return parsed;
  const filters = value.filters;
  if (!record(filters) || Object.keys(filters).some(key => !['keywords', 'topic', 'style', 'from', 'to', 'page'].includes(key)) ||
    !Array.isArray(filters.keywords) || filters.keywords.length > 500 ||
    filters.keywords.some(id => typeof id !== 'string' || !keywordIdPattern.test(id)) ||
    (filters.topic !== 'all' && !memeTopics.some(topic => topic.id === filters.topic)) ||
    (filters.style !== 'all' && !styles.some(style => style === filters.style)) ||
    typeof filters.from !== 'string' || typeof filters.to !== 'string' ||
    (filters.from !== '' && !validMemeDate(filters.from)) || (filters.to !== '' && !validMemeDate(filters.to)) ||
    (filters.from !== '' && filters.to !== '' && filters.from > filters.to) ||
    typeof filters.page !== 'number' || !Number.isSafeInteger(filters.page) || filters.page < 1 || filters.page > 10_000) return null;
  parsed.filters = {
    keywords: [...new Set((filters.keywords as string[]).map(id => id.toLowerCase()))],
    topic: filters.topic as MemeFilters['topic'],
    style: filters.style as MemeFilters['style'],
    from: filters.from,
    to: filters.to,
    page: filters.page,
  };
  return parsed;
}

/** Shared by initial server rendering and subsequent read-only append requests. */
export async function loadCaptionFeedBatch(
  client: Pick<SupabaseClient, 'from' | 'rpc'>,
  { filters, offset, prioritizeRecentLikes = false, captionId }: CaptionFeedOptions,
  canVote: boolean,
): Promise<FeedBatch> {
  const empty: FeedBatch = { items: [], hasMore: false, nextOffset: offset, canVote };
  if (!validOffset(offset)) return { ...empty, error: 'Invalid meme feed request.' };
  const newestQuery = () => client.from('ai_generations').select(captionProjection)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).range(offset, offset + FEED_PAGE_SIZE);
  let captions: Caption[] = [];
  let sourceRowsConsumed = 0;
  let hasMore = false;
  let error: { code?: string } | null = null;

  if (captionId) {
    const result = await client.from('ai_generations').select(captionProjection).eq('id', captionId).maybeSingle();
    if (!result.error && !result.data) return { ...empty, notFound: true };
    captions = result.data ? [result.data as Caption] : [];
    sourceRowsConsumed = captions.length;
    error = result.error;
  } else if (filters?.keywords.length) {
    // The existing keyword RPC pages by page number. Offset remains the source
    // position even if a matching caption disappears between the two reads.
    const result = await loadKeywordCaptionIds(client, { ...filters, page: offset / FEED_PAGE_SIZE + 1 }, FEED_PAGE_SIZE);
    sourceRowsConsumed = result.ids.length;
    hasMore = result.hasMore;
    error = result.error;
    if (!error && result.ids.length) {
      const captionResult = await client.from('ai_generations').select(captionProjection).in('id', result.ids);
      error = captionResult.error;
      const byId = new Map((captionResult.data ?? []).map(caption => [caption.id, caption as Caption]));
      captions = result.ids.flatMap(id => byId.has(id) ? [byId.get(id)!] : []);
    }
  } else if (filters) {
    let query = client.from('ai_generations').select(captionProjection)
      .order('created_at', { ascending: false }).order('id', { ascending: false });
    const topicFilter = memeTopicFilter(filters.topic);
    if (topicFilter) query = query.or(topicFilter);
    if (filters.style !== 'all') query = query.eq('style', filters.style);
    if (filters.from) query = query.gte('created_at', `${filters.from}T00:00:00.000Z`);
    if (filters.to) query = query.lte('created_at', `${filters.to}T23:59:59.999999Z`);
    const result = await query.range(offset, offset + FEED_PAGE_SIZE);
    error = result.error;
    captions = (result.data?.slice(0, FEED_PAGE_SIZE) ?? []) as Caption[];
    sourceRowsConsumed = captions.length;
    hasMore = (result.data?.length ?? 0) > FEED_PAGE_SIZE;
  } else {
    let result = prioritizeRecentLikes
      ? await client.rpc('ranked_caption_feed').range(offset, offset + FEED_PAGE_SIZE)
      : await newestQuery();
    if (prioritizeRecentLikes && result.error && ['PGRST202', '42883'].includes(result.error.code ?? '')) {
      console.warn('[caption-feed] Ranking function is missing; showing newest posts instead.');
      result = await newestQuery();
    }
    error = result.error;
    captions = (result.data?.slice(0, FEED_PAGE_SIZE) ?? []) as Caption[];
    sourceRowsConsumed = captions.length;
    hasMore = (result.data?.length ?? 0) > FEED_PAGE_SIZE;
  }

  if (error) {
    console.error('[caption-feed] Could not load captions', { code: error.code });
    return { ...empty, error: unavailableMessage };
  }
  const nextOffset = offset + sourceRowsConsumed;
  hasMore = hasMore && nextOffset <= MAX_FEED_OFFSET;
  if (!captions.length) return { ...empty, nextOffset, hasMore };
  const ids = captions.map(caption => caption.id);
  const [countsResult, votesResult] = await Promise.all([
    client.rpc('caption_vote_counts', { generation_ids: ids }),
    canVote ? client.from('caption_votes').select('generation_id,value').in('generation_id', ids) : Promise.resolve({ data: [], error: null }),
  ]);
  if (countsResult.error || votesResult.error) {
    return { ...empty, error: 'Likes could not be loaded. Please try again.' };
  }
  const counts = new Map<string, { likes: number; dislikes: number }>((countsResult.data ?? []).map(
    (count: { generation_id: string; likes: number; dislikes: number }) =>
      [count.generation_id, { likes: Number(count.likes), dislikes: Number(count.dislikes) }],
  ));
  const votes = new Map<string, number>((votesResult.data ?? []).map(
    (vote: { generation_id: string; value: number }) => [vote.generation_id, vote.value],
  ));
  const events = await loadPublishedEventSources(client, ids);
  return {
    items: captions.map(caption => ({
      caption: { ...caption, event_sources: events.byGeneration.get(caption.id.toLowerCase()) },
      likes: counts.get(caption.id)?.likes ?? 0,
      dislikes: counts.get(caption.id)?.dislikes ?? 0,
      myVote: votes.get(caption.id) ?? 0,
      imageUrl: caption.image_path ? captionImageUrl(caption.id) : undefined,
    })),
    hasMore,
    nextOffset,
    canVote,
    ...(events.error ? { eventDetailsError: events.error } : {}),
  };
}
