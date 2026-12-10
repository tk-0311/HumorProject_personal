import { cookies } from 'next/headers';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { createClient } from '@/utils/supabase/server';
import { FEED_PAGE_SIZE, loadCaptionFeedBatch } from '@/lib/caption-feed';
import { memeHref, memeTopics, type MemeBrowsePath, type MemeFilters, type MemeKeyword } from '@/lib/meme-search';
import CaptionFeedList from './CaptionFeedList';

export default async function CaptionFeed({ canVote, prioritizeRecentLikes = false, filters, keywords = [], captionId, layout = 'list', browsePath = '/meme' }: { canVote: boolean; prioritizeRecentLikes?: boolean; filters?: MemeFilters; keywords?: MemeKeyword[]; captionId?: string; layout?: 'list' | 'grid'; browsePath?: MemeBrowsePath }) {
  const supabase = createClient(await cookies());
  const initialBatch = await loadCaptionFeedBatch(supabase, {
    filters,
    offset: ((filters?.page ?? 1) - 1) * FEED_PAGE_SIZE,
    prioritizeRecentLikes,
    captionId,
  }, canVote);

  if (initialBatch.notFound) notFound();
  if (initialBatch.error) return <p role="status" className="rounded-lg border border-[var(--border)] p-5">{initialBatch.error}</p>;
  if (!initialBatch.items.length && !initialBatch.hasMore) return <div className="app-surface rounded-2xl border border-[var(--border)] p-6"><h3 className="text-xl font-bold">No memes found</h3><p className="my-3 text-[var(--muted)]">{browsePath === '/' ? 'Try a different topic.' : 'Try a different topic, meme type, or date range.'}</p><Link href={memeHref({ keywords: [], topic: 'all', style: 'all', from: '', to: '', page: 1 }, browsePath)} className="font-bold underline">{browsePath === '/' ? 'Clear topic' : 'Clear search filters'}</Link></div>;

  const keywordLabels = filters?.keywords.map(id => keywords.find(keyword => keyword.id === id)?.name).filter((label): label is string => !!label) ?? [];
  const topicLabel = filters && filters.topic !== 'all' ? memeTopics.find(topic => topic.id === filters.topic)?.label : undefined;
  const matchingLabel = [...keywordLabels, ...(topicLabel ? [topicLabel] : [])].join(' or ');
  return <CaptionFeedList initialBatch={initialBatch} filters={filters} prioritizeRecentLikes={prioritizeRecentLikes} layout={layout} matchingLabel={matchingLabel} isDetail={!!captionId} />;
}
