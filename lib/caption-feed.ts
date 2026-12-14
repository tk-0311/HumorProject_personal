import type { SupabaseClient } from '@supabase/supabase-js';
import type { Caption } from '../app/components/CaptionCard';
import { captionImageUrl } from './ai/caption-image';
import { styles } from './ai/captions';
import { compareNewestMemes, memePostedDay, mixMemeDay } from './meme-feed-order';
import { loadKeywordCaptionIds } from './meme-keywords';
import { isCampusSourceFilter, memeTopicFilter, memeTopics, parseMemeFilters, validMemeDate, type MemeFilters } from './meme-search';
import { loadMonthlyMemeLeaderIds, MONTHLY_HIGHLIGHT_LIMIT } from './monthly-meme-ranking';
import { loadCampusCaptionIds, loadPublishedCampusSources } from './published-campus-sources';

export const FEED_PAGE_SIZE = 12;
export const FEATURED_MEME_COUNT = 4;
export const MAX_FEED_OFFSET = (10_000 - 1) * FEED_PAGE_SIZE;
const DAY_MIX_LIMIT = 90;
const RPC_PAGE_SIZE = 30;
const SOURCE_DETAILS_LIMIT = 100;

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
  asOf?: string;
  excludeIds?: string[];
};

export type CaptionFeedOptions = MoreCaptionFeedInput & { captionId?: string };

const captionProjection = 'id,situation,caption,style,created_at,image_path';
const feedIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unavailableMessage = 'Captions are unavailable right now. Please try again later.';

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validOffset(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 &&
    value <= MAX_FEED_OFFSET && value % FEED_PAGE_SIZE === 0;
}

function validAsOf(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const time = new Date(value);
  return Number.isFinite(time.getTime()) && time.toISOString() === value;
}

/** Validate the action boundary without silently broadening an invalid filter. */
export function parseCaptionFeedRequest(value: unknown): MoreCaptionFeedInput | null {
  if (!record(value) || Object.keys(value).some(key => !['offset', 'filters', 'prioritizeRecentLikes', 'asOf', 'excludeIds'].includes(key)) ||
    !validOffset(value.offset) || (value.prioritizeRecentLikes !== undefined && typeof value.prioritizeRecentLikes !== 'boolean')) return null;
  const parsed: MoreCaptionFeedInput = { offset: value.offset };
  if (value.prioritizeRecentLikes !== undefined) parsed.prioritizeRecentLikes = value.prioritizeRecentLikes;
  if (value.asOf !== undefined) {
    if (!validAsOf(value.asOf)) return null;
    parsed.asOf = value.asOf;
  }
  if (value.excludeIds !== undefined) {
    const ids = value.excludeIds;
    if (!Array.isArray(ids) || ids.length > MONTHLY_HIGHLIGHT_LIMIT ||
      ids.some(id => typeof id !== 'string' || !feedIdPattern.test(id))) return null;
    parsed.excludeIds = [...new Set(ids.map(id => id.toLowerCase()))];
  }
  if (value.filters === undefined) return parsed;
  const filters = value.filters;
  if (!record(filters) || Object.keys(filters).some(key => !['keywords', 'topic', 'style', 'from', 'to', 'page', 'source'].includes(key)) ||
    !Array.isArray(filters.keywords) || filters.keywords.length > 500 ||
    filters.keywords.some(id => typeof id !== 'string' || !feedIdPattern.test(id)) ||
    (filters.topic !== 'all' && !memeTopics.some(topic => topic.id === filters.topic)) ||
    (filters.source !== undefined && !isCampusSourceFilter(filters.source)) ||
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
    ...(isCampusSourceFilter(filters.source) ? { source: filters.source } : {}),
  };
  return parsed;
}

type FeedClient = Pick<SupabaseClient, 'from' | 'rpc'>;
type FeedRead = {
  captions: Caption[];
  consumed: number;
  hasMore: boolean;
  lookaheadDay?: string;
  error: { code?: string } | null;
};
type FeedReadOptions = { asOf?: string; excludeIds?: readonly string[] };

const defaultFilters = parseMemeFilters({}).filters;

export function shouldShowMonthlyHighlights(filters: MemeFilters = defaultFilters): boolean {
  return filters.page === 1 && !filters.source && !filters.keywords.length && filters.topic === 'all'
    && filters.style === 'all' && !filters.from && !filters.to;
}

async function loadCaptionsForIds(client: FeedClient, ids: string[]) {
  const { data, error } = await client.from('ai_generations').select(captionProjection).in('id', ids);
  const byId = new Map((data ?? []).map(caption => [caption.id, caption as Caption]));
  return { captions: ids.flatMap(id => byId.has(id) ? [byId.get(id)!] : []), error };
}

function sliceRows(rows: Caption[], error: FeedRead['error'], limit: number): FeedRead {
  const captions = rows.slice(0, limit);
  const lookahead = rows[limit];
  return {
    captions, consumed: captions.length, hasMore: Boolean(lookahead), error,
    lookaheadDay: lookahead && memePostedDay(lookahead.created_at),
  };
}

async function loadChronologicalRows(
  client: FeedClient, filters: MemeFilters, offset: number, limit: number, { asOf, excludeIds }: FeedReadOptions = {},
): Promise<FeedRead> {
  const cutoffDay = asOf?.slice(0, 10);
  if (cutoffDay && filters.from > cutoffDay) return sliceRows([], null, limit);
  const through = asOf && cutoffDay && (!filters.to || filters.to >= cutoffDay)
    ? asOf
    : filters.to ? `${filters.to}T23:59:59.999999Z` : null;

  if (filters.source || filters.keywords.length) {
    const result = filters.source
      ? await loadCampusCaptionIds(client, filters, offset, limit, through)
      : await loadKeywordCaptionIds(client, filters, limit, offset, through);
    const { ids, hasMore, error } = result;
    if (error || !ids.length) return { captions: [], consumed: ids.length, hasMore, error };
    // Source IDs count towards the cursor even when a caption disappears between reads.
    const rows = await loadCaptionsForIds(client, ids);
    return { ...rows, consumed: ids.length, hasMore };
  }

  let query = client.from('ai_generations').select(captionProjection)
    .order('created_at', { ascending: false }).order('id', { ascending: false });
  const topicFilter = memeTopicFilter(filters.topic);
  if (topicFilter) query = query.or(topicFilter);
  if (filters.style !== 'all') query = query.eq('style', filters.style);
  if (filters.from) query = query.gte('created_at', `${filters.from}T00:00:00.000Z`);
  if (through) query = query.lte('created_at', through);
  if (excludeIds?.length) query = query.not('id', 'in', `(${excludeIds.join(',')})`);
  const result = await query.range(offset, offset + limit);
  return sliceRows((result.data ?? []) as Caption[], result.error, limit);
}

function groupByPostedDay(captions: Caption[]) {
  const days = new Map<string, Caption[]>();
  for (const caption of captions) {
    const day = memePostedDay(caption.created_at);
    const group = days.get(day);
    if (group) group.push(caption);
    else days.set(day, [caption]);
  }
  return [...days.entries()];
}

async function loadCompleteDay(client: FeedClient, filters: MemeFilters, day: string, options: FeedReadOptions) {
  const dayFilters = { ...filters, from: day, to: day };
  const pageSize = filters.source || filters.keywords.length ? RPC_PAGE_SIZE : DAY_MIX_LIMIT;
  const candidates: Caption[] = [];
  const seen = new Set<string>();
  for (let offset = 0; offset < DAY_MIX_LIMIT; offset += pageSize) {
    const batch = await loadChronologicalRows(client, dayFilters, offset, pageSize, options);
    if (batch.error) throw new Error(unavailableMessage);
    if (batch.captions.length !== batch.consumed) return null;
    for (const caption of batch.captions) {
      if (seen.has(caption.id) || memePostedDay(caption.created_at) !== day) return null;
      seen.add(caption.id);
      candidates.push(caption);
    }
    if (!batch.hasMore) return candidates;
  }
  // Keep unusually large days in their original page membership to bound each request.
  return null;
}

async function addFeedSources(client: FeedClient, captions: Caption[]) {
  const requests = [];
  for (let start = 0; start < captions.length; start += SOURCE_DETAILS_LIMIT) {
    const chunk = captions.slice(start, start + SOURCE_DETAILS_LIMIT);
    requests.push(loadPublishedCampusSources(client, chunk.map(caption => caption.id)).then(sources => ({
      captions: chunk.map(caption => ({
        ...caption,
        campus_sources: sources.byGeneration.get(caption.id.toLowerCase()),
        event_sources: sources.legacyEvents?.get(caption.id.toLowerCase()),
      })),
      error: sources.error,
    })));
  }
  const batches = await Promise.all(requests);
  return { captions: batches.flatMap(batch => batch.captions), error: batches.find(batch => batch.error)?.error };
}

async function mixFeedRows(client: FeedClient, raw: FeedRead, filters: MemeFilters, offset: number, options: FeedReadOptions) {
  const days = groupByPostedDay(raw.captions);
  const buckets = await Promise.all(days.map(async ([day, captions], index) => {
    const partial = (index === 0 && offset > 0)
      || (index === days.length - 1 && raw.hasMore && (!raw.lookaheadDay || raw.lookaheadDay === day));
    const original = { candidates: captions, start: 0, length: captions.length };
    if (!partial || !day || raw.captions.length !== raw.consumed) return original;
    const complete = await loadCompleteDay(client, filters, day, options);
    if (!complete) return original;
    const start = complete.findIndex(caption => caption.id === captions[0].id);
    if (start < 0 || !captions.every((caption, position) => complete[start + position]?.id === caption.id)) return original;
    // Reordering a complete day preserves which positions it occupies in the feed.
    return { candidates: complete, start, length: captions.length };
  }));

  const sources = filters.source ? await addFeedSources(client, buckets.flatMap(bucket => bucket.candidates)) : undefined;
  const sourcedById = sources && new Map(sources.captions.map(caption => [caption.id, caption]));
  const captions = buckets.flatMap(({ candidates, start, length }) => {
    const detailed = sourcedById ? candidates.map(caption => sourcedById.get(caption.id) ?? caption) : candidates;
    return mixMemeDay(detailed, filters.source === 'campus').slice(start, start + length);
  });
  return { captions, sources };
}

/** Shared by initial server rendering and subsequent read-only append requests. */
export async function loadCaptionFeedBatch(
  client: FeedClient,
  { filters, offset, prioritizeRecentLikes = false, captionId, asOf, excludeIds }: CaptionFeedOptions,
  canVote: boolean,
): Promise<FeedBatch> {
  const empty: FeedBatch = { items: [], hasMore: false, nextOffset: offset, canVote };
  if (!validOffset(offset)) return { ...empty, error: 'Invalid meme feed request.' };
  const activeFilters = filters ?? defaultFilters;
  const options: FeedReadOptions = {
    asOf, excludeIds: !captionId && !prioritizeRecentLikes && shouldShowMonthlyHighlights(activeFilters) ? excludeIds : undefined,
  };
  let raw: FeedRead;

  if (captionId) {
    const result = await client.from('ai_generations').select(captionProjection).eq('id', captionId).maybeSingle();
    if (!result.error && !result.data) return { ...empty, notFound: true };
    raw = sliceRows(result.data ? [result.data as Caption] : [], result.error, FEED_PAGE_SIZE);
  } else if (prioritizeRecentLikes && !filters) {
    const result = await client.rpc('ranked_caption_feed').range(offset, offset + FEED_PAGE_SIZE);
    if (result.error && ['PGRST202', '42883'].includes(result.error.code ?? '')) {
      console.warn('[caption-feed] Ranking function is missing; showing newest posts instead.');
      raw = await loadChronologicalRows(client, activeFilters, offset, FEED_PAGE_SIZE, options);
    } else raw = sliceRows((result.data ?? []) as Caption[], result.error, FEED_PAGE_SIZE);
  } else raw = await loadChronologicalRows(client, activeFilters, offset, FEED_PAGE_SIZE, options);

  if (raw.error) {
    if (activeFilters.source && ['PGRST202', '42883'].includes(raw.error.code ?? '')) {
      return { ...empty, error: 'Campus memes are unavailable right now.' };
    }
    console.error('[caption-feed] Could not load captions', { code: raw.error.code });
    return { ...empty, error: unavailableMessage };
  }
  const nextOffset = offset + raw.consumed;
  const hasMore = raw.hasMore && nextOffset <= MAX_FEED_OFFSET;
  if (!raw.captions.length) return { ...empty, nextOffset, hasMore };

  try {
    const ordered = captionId || prioritizeRecentLikes
      ? { captions: raw.captions, sources: undefined }
      : await mixFeedRows(client, raw, activeFilters, offset, options);
    const result = await enrichFeedItems(client, ordered.captions, canVote, ordered.sources);
    return result.error ? { ...empty, error: result.error } : { ...result, nextOffset, hasMore, canVote };
  } catch {
    return { ...empty, error: unavailableMessage };
  }
}

async function enrichFeedItems(client: FeedClient, captions: Caption[], canVote: boolean, sources?: { error?: string }) {
  if (!captions.length) return { items: [] as FeedItem[] };
  const ids = captions.map(caption => caption.id);
  const [countsResult, votesResult, detailed] = await Promise.all([
    client.rpc('caption_vote_counts', { generation_ids: ids }),
    canVote ? client.from('caption_votes').select('generation_id,value').in('generation_id', ids) : Promise.resolve({ data: [], error: null }),
    sources ? { captions, error: sources.error } : addFeedSources(client, captions),
  ]);
  if (countsResult.error || votesResult.error) {
    return { items: [], error: 'Likes could not be loaded. Please try again.' };
  }
  const counts = new Map<string, { likes: number; dislikes: number }>((countsResult.data ?? []).map(
    (count: { generation_id: string; likes: number; dislikes: number }) =>
      [count.generation_id, { likes: Number(count.likes), dislikes: Number(count.dislikes) }],
  ));
  const votes = new Map<string, number>((votesResult.data ?? []).map(
    (vote: { generation_id: string; value: number }) => [vote.generation_id, vote.value],
  ));
  return {
    items: detailed.captions.map(caption => ({
      caption,
      likes: counts.get(caption.id)?.likes ?? 0,
      dislikes: counts.get(caption.id)?.dislikes ?? 0,
      myVote: votes.get(caption.id) ?? 0,
      imageUrl: caption.image_path ? captionImageUrl(caption.id) : undefined,
    })),
    ...(detailed.error ? { eventDetailsError: detailed.error } : {}),
  };
}

export async function loadMonthlyMemeHighlights(client: FeedClient, asOf: string, canVote: boolean): Promise<FeedItem[]> {
  try {
    const ids = await loadMonthlyMemeLeaderIds(client, asOf);
    if (!ids.length) return [];
    const { captions, error } = await loadCaptionsForIds(client, ids);
    return error ? [] : (await enrichFeedItems(client, captions, canVote)).items;
  } catch {
    return [];
  }
}

export async function loadColumbiaNowPreview(client: FeedClient, canVote: boolean): Promise<FeedItem[]> {
  const pools = await Promise.all((['news', 'events'] as const).map(source =>
    loadCampusCaptionIds(client, { ...defaultFilters, source }, 0, FEED_PAGE_SIZE),
  ));
  const ids = [...new Set(pools.flatMap(pool => pool.ids))];
  if (!ids.length) return [];
  const { captions, error } = await loadCaptionsForIds(client, ids);
  if (error) return [];
  const detailed = await addFeedSources(client, captions.sort(compareNewestMemes));
  const attributed = detailed.captions.filter(caption => caption.campus_sources?.length || caption.event_sources?.length);
  const selected = groupByPostedDay(attributed).flatMap(([, day]) => mixMemeDay(day, true)).slice(0, FEATURED_MEME_COUNT);
  return (await enrichFeedItems(client, selected, canVote, detailed)).items;
}
