'use client';
import { useId, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { voteCaption } from '@/app/captions/actions';
import { updateVoteCounts } from '@/lib/ai/vote-counts';
import { mockMemeImageUrl } from '@/lib/ai/mock-meme-images';
import CaptionComments from './CaptionComments';
import MemeDialog from './MemeDialog';
import EventSourceFooter from './EventSourceFooter';
import ReportContentButton from './ReportContentButton';
export type Caption = { id: string; situation: string; caption: string; style: string; created_at: string; image_path?: string | null; event_sources?: { title: string; url: string }[] };

function ThumbIcon({ filled, down = false }: { filled: boolean; down?: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className={down ? 'rotate-180' : undefined} aria-hidden="true">
      <path d="M7 10v12M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 3a3.13 3.13 0 0 1 3 2.88Z" />
    </svg>
  );
}

export default function CaptionCard({ caption, likes, dislikes, myVote, canVote, imageUrl, onVoteChange, compact = false }: { caption: Caption; likes: number; dislikes: number; myVote: number; canVote: boolean; imageUrl?: string; onVoteChange?: (value: number) => void; compact?: boolean }) {
  const [current, setCurrent] = useState({ likes, dislikes, vote: myVote });
  const [voteError, setVoteError] = useState('');
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [failedImageUrl, setFailedImageUrl] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const likeCountId = useId();
  const inFlight = useRef(false);
  const mockImage = mockMemeImageUrl(caption.image_path);
  function toggleVote(value: 1 | -1) {
    if (!canVote || inFlight.current) return;
    inFlight.current = true;
    const previous = current;
    const next = current.vote === value ? 0 : value;
    const optimistic = updateVoteCounts(current, next);
    // Show the vote immediately while the authenticated action saves it.
    setVoteError('');
    setCurrent(optimistic);
    startTransition(async () => {
      try {
        const result = await voteCaption(caption.id, next);
        if (result.error) {
          setCurrent(previous);
          setVoteError(result.error);
          return;
        }
        const confirmedVote = result.value ?? next;
        setCurrent({ vote: confirmedVote, likes: result.likes ?? optimistic.likes, dislikes: result.dislikes ?? optimistic.dislikes });
        onVoteChange?.(confirmedVote);
      } catch {
        setCurrent(previous);
        setVoteError('Your reaction could not be saved. Please try again.');
      } finally {
        inFlight.current = false;
      }
    });
  }
  const liked = current.vote === 1;
  const disliked = current.vote === -1;
  const likeLabel = liked ? 'Remove your like' : 'Like this meme';
  const dislikeLabel = disliked ? 'Remove your dislike' : 'Dislike this meme';
  const reactionClassName = 'inline-flex min-h-8 min-w-8 items-center justify-center rounded-md border-0 bg-transparent p-1.5 transition-colors hover:bg-[var(--menu-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-strong)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-raised)] disabled:cursor-wait disabled:opacity-70 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11';
  const likeClassName = `${reactionClassName} ${liked ? 'text-[var(--accent-strong)]' : 'text-[var(--muted)]'}`;
  const dislikeClassName = `${reactionClassName} ${disliked ? 'text-[var(--foreground)]' : 'text-[var(--muted)]'}`;
  const imageAvailable = imageUrl && failedImageUrl !== imageUrl;
  const imageAlt = mockImage ? `Meme template for: ${caption.situation}` : 'User-uploaded photo for this AI caption';
  const imageFallback = <div className="p-4 text-sm text-[var(--muted)]"><p>Photo could not load.</p>{imageUrl && <button type="button" onClick={() => setFailedImageUrl(null)} className="mt-2 min-h-11 rounded-lg border border-[var(--border)] px-4 font-semibold">Retry photo</button>}</div>;
  function reactions(inDialog = false) {
    const countId = `${likeCountId}-${inDialog ? 'dialog' : 'card'}`;
    return <div role="group" aria-label="Meme reactions" className={`flex shrink-0 items-center justify-end gap-3 ${!inDialog && compact ? 'mt-auto' : ''}`}>
      <span id={countId} className="text-sm font-medium text-[var(--muted)] tabular-nums" aria-live="polite" aria-atomic="true">{current.likes}<span className="sr-only"> {current.likes === 1 ? 'like' : 'likes'}</span></span>
      {canVote ? <>
        <button type="button" disabled={pending} aria-pressed={liked} aria-label={likeLabel} aria-describedby={countId} title={likeLabel} onClick={() => toggleVote(1)} className={likeClassName}><ThumbIcon filled={liked} /></button>
        <button type="button" disabled={pending} aria-pressed={disliked} aria-label={dislikeLabel} title={dislikeLabel} onClick={() => toggleVote(-1)} className={dislikeClassName}><ThumbIcon filled={disliked} down /></button>
      </> : <>
        <Link href="/login" aria-label="Log in to like this meme" aria-describedby={countId} title="Log in to like this meme" className={likeClassName}><ThumbIcon filled={liked} /></Link>
        <Link href="/login" aria-label="Log in to dislike this meme" title="Log in to dislike this meme" className={dislikeClassName}><ThumbIcon filled={disliked} down /></Link>
      </>}
    </div>;
  }
  return (
    <article id={`caption-${caption.id}`} className={`app-surface w-full min-w-0 scroll-mt-6 rounded-2xl border border-[var(--border)] ${compact ? 'flex h-full flex-col p-4' : 'p-5 sm:p-6'}`}>
      <div className={`flex flex-wrap justify-between gap-2 text-[var(--muted)] ${compact ? 'text-xs' : 'text-sm'}`}><span>{mockImage ? 'Mock meme' : 'AI caption'}</span><time dateTime={caption.created_at}>{new Date(caption.created_at).toISOString().slice(0,10)}</time></div>
      {caption.image_path && <div className={`mt-4 overflow-hidden rounded-xl border border-[var(--border)] ${compact ? 'flex aspect-[4/3] items-center justify-center' : ''}`}>
        {imageAvailable ? <button type="button" aria-label="Open meme and comments" aria-haspopup="dialog" onClick={() => setDetailsOpen(true)} className={`block w-full cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-strong)] ${compact ? 'h-full' : ''}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={imageUrl} alt={imageAlt} loading="lazy" onError={() => setFailedImageUrl(imageUrl!)} className={compact ? 'h-full w-full object-contain' : 'max-h-[480px] w-full object-contain'} />
        </button> : imageFallback}
      </div>}
      <h3 className={`mt-5 mb-4 whitespace-pre-wrap break-words font-semibold leading-relaxed ${compact ? 'text-lg' : 'text-2xl'}`}><button type="button" aria-label="Open meme and comments" aria-haspopup="dialog" onClick={() => setDetailsOpen(true)} className="block w-full cursor-zoom-in rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-strong)]">{caption.caption}</button></h3>
      <EventSourceFooter sources={caption.event_sources} />
      {reactions()}
      {voteError && !detailsOpen && <p role="alert" className="mt-3 text-sm text-[var(--muted)]">{voteError}</p>}
      <div className="mt-3 flex items-center justify-between gap-3"><button type="button" aria-haspopup="dialog" onClick={() => setDetailsOpen(true)} className="min-h-11 self-start rounded-lg px-2 text-left text-sm text-[var(--muted)] hover:bg-[var(--menu-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-strong)]">Comments</button><ReportContentButton targetType="meme" targetId={caption.id} canReport={canVote} /></div>
      {detailsOpen && <MemeDialog onClose={() => setDetailsOpen(false)}>
        <header className="meme-dialog-header"><div className="flex flex-wrap gap-3 text-xs text-[var(--muted)]"><span>{mockImage ? 'Mock meme' : 'AI caption'}</span><time dateTime={caption.created_at}>{new Date(caption.created_at).toISOString().slice(0,10)}</time></div><button type="button" aria-label="Close meme" onClick={() => setDetailsOpen(false)} className={reactionClassName}><span aria-hidden="true" className="text-2xl leading-none">×</span></button></header>
        <div className="meme-dialog-content">
          {caption.image_path && <div className="mt-3 overflow-hidden rounded-xl border border-[var(--border)]">{imageAvailable ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={imageUrl} alt={imageAlt} onError={() => setFailedImageUrl(imageUrl!)} className="max-h-[24dvh] w-full object-contain" />
          ) : imageFallback}</div>}
          <h2 className="mt-4 mb-3 whitespace-pre-wrap break-words text-xl font-semibold leading-relaxed">{caption.caption}</h2>
          <EventSourceFooter sources={caption.event_sources} />
          {reactions(true)}
          <div className="mt-2 flex justify-end"><ReportContentButton targetType="meme" targetId={caption.id} canReport={canVote} /></div>
          {voteError && <p role="alert" className="mt-3 text-sm text-[var(--muted)]">{voteError}</p>}
        </div>
        <div className="meme-dialog-comments"><h3 className="mb-3 shrink-0 text-base font-bold">Comments</h3><CaptionComments captionId={caption.id} canComment={canVote} embedded initiallyOpen /></div>
      </MemeDialog>}
    </article>
  );
}
