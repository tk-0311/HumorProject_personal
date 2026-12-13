'use server';

import { cookies } from 'next/headers';
import { createClient } from '@/utils/supabase/server';
import { loadCaptionFeedBatch, parseCaptionFeedRequest, type FeedBatch, type MoreCaptionFeedInput } from '@/lib/caption-feed';
import { loadMemeKeywords } from '@/lib/meme-keywords';
import { measurePersonalAction, skipActionTelemetry } from '@/lib/telemetry';

async function getMoreCaptionFeedImpl(input: MoreCaptionFeedInput): Promise<FeedBatch> {
  const request = parseCaptionFeedRequest(input);
  if (!request) return { items: [], hasMore: false, nextOffset: 0, canVote: false, error: 'Invalid meme feed request.' };
  let canVote = false;
  const empty = () => ({ items: [], hasMore: false, nextOffset: request.offset, canVote });
  try {
    const client = createClient(await cookies());
    const { data: { user }, error } = await client.auth.getUser();
    canVote = !error && !!user;
    if (!canVote) skipActionTelemetry();
    if (request.filters?.keywords.length) {
      const catalog = await loadMemeKeywords(client);
      if (catalog.error) return { ...empty(), error: catalog.error };
      const activeIds = new Set(catalog.keywords.map(keyword => keyword.id));
      if (request.filters.keywords.some(id => !activeIds.has(id))) {
        return { ...empty(), error: 'Your keyword selection has changed. Refresh the page to continue.' };
      }
    }
    return await loadCaptionFeedBatch(client, request, canVote);
  } catch {
    return { ...empty(), error: 'Captions are unavailable right now. Please try again later.' };
  }
}

export async function getMoreCaptionFeed(input: MoreCaptionFeedInput): Promise<FeedBatch> {
  return measurePersonalAction('feed.load', () => getMoreCaptionFeedImpl(input));
}
