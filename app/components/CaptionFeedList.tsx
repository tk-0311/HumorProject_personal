'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { getMoreCaptionFeed } from '@/app/captions/feed-actions';
import type { FeedBatch, FeedItem } from '@/lib/caption-feed';
import type { MemeFilters } from '@/lib/meme-search';
import CaptionCard from './CaptionCard';

type CaptionFeedListProps = {
  initialBatch: FeedBatch;
  filters?: MemeFilters;
  asOf?: string;
  excludeIds?: string[];
  prioritizeRecentLikes?: boolean;
  layout?: 'grid' | 'list';
  matchingLabel?: string;
  isDetail?: boolean;
};

export default function CaptionFeedList(props: CaptionFeedListProps) {
  // Appending does not change this identity or remount existing meme cards.
  const resetKey = JSON.stringify([
    props.filters ?? null, props.excludeIds ?? null, !!props.prioritizeRecentLikes, !!props.isDetail,
    props.initialBatch.canVote, props.initialBatch.hasMore, props.initialBatch.nextOffset,
    props.initialBatch.error, props.initialBatch.eventDetailsError,
    props.initialBatch.items.map(item => [item.caption, item.likes, item.dislikes, item.myVote, item.imageUrl]),
  ]);
  return <FeedCollection key={resetKey} {...props} />;
}

function FeedCollection({ initialBatch, filters, asOf, excludeIds, prioritizeRecentLikes = false, layout = 'list', matchingLabel = '', isDetail = false }: CaptionFeedListProps) {
  const [items, setItems] = useState(initialBatch.items);
  const [hasMore, setHasMore] = useState(initialBatch.hasMore || Boolean(initialBatch.error));
  const [canVote, setCanVote] = useState(initialBatch.canVote);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(initialBatch.error ?? '');
  const [eventDetailsError, setEventDetailsError] = useState(initialBatch.eventDetailsError ?? '');
  const nextOffsetRef = useRef(initialBatch.nextOffset);
  const asOfRef = useRef(asOf);
  const excludedIdsRef = useRef(excludeIds);
  const loadingRef = useRef(false);
  const mountedRef = useRef(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const appendedRef = useRef<{ x: number; y: number; focusNext: boolean; firstId?: string } | null>(null);
  const gridId = useId();

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useLayoutEffect(() => {
    const appended = appendedRef.current;
    if (!appended) return;
    appendedRef.current = null;
    if (appended.focusNext && appended.firstId) {
      const card = Array.from(gridRef.current?.querySelectorAll<HTMLElement>('article[id]') ?? [])
        .find(node => node.id === `caption-${appended.firstId}`);
      card?.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')?.focus({ preventScroll: true });
    }
    window.scrollTo({ left: appended.x, top: appended.y, behavior: 'instant' });
  }, [items]);

  async function loadMore() {
    if (loadingRef.current || !hasMore) return;
    loadingRef.current = true;
    setLoading(true);
    setError('');
    const offset = nextOffsetRef.current;
    try {
      const batch = await getMoreCaptionFeed({ filters, offset, prioritizeRecentLikes, asOf: asOfRef.current, excludeIds: excludedIdsRef.current });
      if (!mountedRef.current) return;
      if (batch.error) throw new Error(batch.error);
      if (!Array.isArray(batch.items) || !Number.isSafeInteger(batch.nextOffset) || (batch.hasMore && batch.nextOffset <= offset)) {
        throw new Error('More memes could not be loaded. Please try again.');
      }
      const seen = new Set(items.map(item => item.caption.id));
      const additions: FeedItem[] = [];
      for (const item of batch.items) {
        if (!seen.has(item.caption.id)) {
          seen.add(item.caption.id);
          additions.push(item);
        }
      }
      appendedRef.current = {
        x: window.scrollX, y: window.scrollY,
        focusNext: document.activeElement === buttonRef.current,
        firstId: additions[0]?.caption.id,
      };
      nextOffsetRef.current = batch.nextOffset;
      setItems(current => [...current, ...additions]);
      setHasMore(batch.hasMore);
      setCanVote(batch.canVote);
      if (batch.eventDetailsError) setEventDetailsError(batch.eventDetailsError);
    } catch (cause) {
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : 'More memes could not be loaded. Please try again.');
    } finally {
      loadingRef.current = false;
      if (mountedRef.current) setLoading(false);
    }
  }

  return <>
    <p className="mb-4 text-sm text-[var(--muted)]" aria-live="polite">{isDetail ? 'Published caption' : `${items.length} meme${items.length === 1 ? '' : 's'}${matchingLabel ? ` matching ${matchingLabel}` : ' shown'}`}</p>
    {eventDetailsError && <p role="status" className="mb-4 text-sm text-[var(--muted)]">{eventDetailsError}</p>}
    <div id={gridId} ref={gridRef} className={`[overflow-anchor:none] ${layout === 'grid' ? 'grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4' : 'space-y-5'}`}>
      {items.map(item => <CaptionCard key={item.caption.id} caption={item.caption} imageUrl={item.imageUrl} likes={item.likes} dislikes={item.dislikes} myVote={item.myVote} canVote={canVote} compact={layout === 'grid'} />)}
    </div>
    {!isDetail && <div className="mt-7 flex flex-col items-center gap-3 [overflow-anchor:none]">
      {error && <p role="alert" className="text-sm text-[var(--foreground)]">{error}</p>}
      {loading && <p role="status" className="text-sm text-[var(--muted)]">Loading more memes…</p>}
      {hasMore ? <button ref={buttonRef} type="button" aria-controls={gridId} disabled={loading} onClick={() => void loadMore()} className="min-h-11 rounded-lg border border-[var(--border)] px-6 py-3 text-sm font-semibold hover:bg-[var(--menu-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-strong)] disabled:cursor-wait disabled:opacity-60">{loading ? 'Loading…' : error ? 'Retry loading more' : 'Load more'}</button> : <p role="status" className="text-sm text-[var(--muted)]">You’re all caught up.</p>}
    </div>}
  </>;
}
