'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type UIEvent } from 'react';
import Link from 'next/link';
import { addCaptionComment, getCaptionComments, setCaptionCommentLike } from '@/app/captions/actions';
import type { CaptionComment } from '@/app/captions/actions';
import type { CommentCursor } from '@/lib/comment-pagination';
import ReportContentButton from './ReportContentButton';

type CaptionCommentsProps = {
  captionId: string;
  canComment: boolean;
  initiallyOpen?: boolean;
  embedded?: boolean;
};

// Keep existing rows, including optimistic hearts, when a page overlaps them.
// Server page order also preserves timestamp precision beyond Date.parse().
function mergeComments(current: CaptionComment[], incoming: CaptionComment[], prepend = false) {
  const ids = new Set(current.map((comment) => comment.id));
  const additions = incoming.filter((comment) => {
    if (ids.has(comment.id)) return false;
    ids.add(comment.id);
    return true;
  });
  return prepend ? [...additions, ...current] : [...current, ...additions];
}

export default function CaptionComments(props: CaptionCommentsProps) {
  // A different meme gets its own cursor, request guards, and composer state.
  return <CommentThread key={props.captionId} {...props} />;
}

function CommentThread({ captionId, canComment, initiallyOpen = false, embedded = false }: CaptionCommentsProps) {
  const [open, setOpen] = useState(initiallyOpen);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [comments, setComments] = useState<CaptionComment[]>([]);
  const [pendingLikes, setPendingLikes] = useState<Set<string>>(new Set());
  const [content, setContent] = useState('');
  const [pageError, setPageError] = useState('');
  const [mutationError, setMutationError] = useState('');
  const instanceId = useId();
  const panelId = `comments-${captionId}-${instanceId}`;
  const inputId = `comment-input-${captionId}-${instanceId}`;
  const visible = embedded || open;
  const listRef = useRef<HTMLUListElement>(null);
  const sentinelRef = useRef<HTMLLIElement>(null);
  const mountedRef = useRef(false);
  const loadingRef = useRef(false);
  const loadedRef = useRef(false);
  const hasMoreRef = useRef(false);
  const nextCursorRef = useRef<CommentCursor | null>(null);
  const pageErrorRef = useRef('');
  const autoLoadArmedRef = useRef(false);
  const restoreScrollTopRef = useRef<number | null>(null);
  const submittingRef = useRef(false);
  const pendingLikesRef = useRef(new Set<string>());

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const loadComments = useCallback(async (retry = false) => {
    if (loadingRef.current || (loadedRef.current && !hasMoreRef.current)) return;
    if (pageErrorRef.current && !retry) return;
    loadingRef.current = true;
    // Each automatic page needs another scroll. Short lists cannot drain pages
    // merely because their sentinel stays visible after a response.
    autoLoadArmedRef.current = false;
    setLoading(true);
    pageErrorRef.current = '';
    setPageError('');
    const before = nextCursorRef.current;
    try {
      const result = await getCaptionComments(captionId, before);
      if (!mountedRef.current) return;
      if (result.error) throw new Error(result.error);
      if (!result.comments || (result.hasMore && (!result.nextCursor || (
        before?.createdAt === result.nextCursor.createdAt && before.id === result.nextCursor.id
      )))) {
        throw new Error('Comments could not be loaded. Please try again.');
      }
      restoreScrollTopRef.current = listRef.current?.scrollTop ?? 0;
      setComments((current) => mergeComments(current, result.comments!));
      // This cursor belongs to the server page, never to locally posted rows.
      nextCursorRef.current = result.nextCursor ?? null;
      hasMoreRef.current = result.hasMore ?? false;
      loadedRef.current = true;
      setHasMore(hasMoreRef.current);
      setLoaded(true);
    } catch (cause) {
      if (!mountedRef.current) return;
      const message = cause instanceof Error ? cause.message : 'Comments could not be loaded. Please try again.';
      pageErrorRef.current = message;
      setPageError(message);
    } finally {
      loadingRef.current = false;
      if (mountedRef.current) setLoading(false);
    }
  }, [captionId]);

  useEffect(() => {
    if (visible && !loaded && !pageError) void loadComments();
  }, [visible, loaded, pageError, loadComments]);

  useLayoutEffect(() => {
    if (listRef.current && restoreScrollTopRef.current !== null) {
      listRef.current.scrollTop = restoreScrollTopRef.current;
      restoreScrollTopRef.current = null;
    }
  }, [comments]);

  useEffect(() => {
    const list = listRef.current;
    const sentinel = sentinelRef.current;
    if (!visible || !loaded || !hasMore || pageError || !list || !sentinel || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting) && autoLoadArmedRef.current) {
        void loadComments();
      }
    }, { root: list, rootMargin: '0px 0px 96px 0px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [visible, loaded, hasMore, pageError, comments.length, loadComments]);

  function handleListScroll(event: UIEvent<HTMLUListElement>) {
    const list = event.currentTarget;
    if (loadingRef.current || pageErrorRef.current || list.scrollTop <= 0) return;
    autoLoadArmedRef.current = true;
    // Also works when IntersectionObserver is unavailable or the sentinel was
    // already intersecting when the reader began scrolling.
    if (list.scrollHeight - list.clientHeight - list.scrollTop <= 96) void loadComments();
  }

  async function toggleCommentLike(comment: CaptionComment) {
    if (pendingLikesRef.current.has(comment.id)) return;
    pendingLikesRef.current.add(comment.id);
    setPendingLikes(new Set(pendingLikesRef.current));
    setMutationError('');
    const nextLiked = !comment.likedByMe;
    setComments((current) => current.map((item) => item.id === comment.id
      ? { ...item, likedByMe: nextLiked, likes: Math.max(0, item.likes + (nextLiked ? 1 : -1)) }
      : item));

    try {
      const result = await setCaptionCommentLike(comment.id, nextLiked);
      if (!mountedRef.current) return;
      if (result.error) throw new Error(result.error);
      setComments((current) => current.map((item) => item.id === comment.id
        ? { ...item, likedByMe: result.liked ?? nextLiked, likes: result.likes ?? item.likes }
        : item));
    } catch (cause) {
      if (!mountedRef.current) return;
      setComments((current) => current.map((item) => item.id === comment.id
        ? { ...item, likedByMe: comment.likedByMe, likes: comment.likes }
        : item));
      setMutationError(cause instanceof Error ? cause.message : 'Your reaction could not be saved. Please try again.');
    } finally {
      pendingLikesRef.current.delete(comment.id);
      if (mountedRef.current) setPendingLikes(new Set(pendingLikesRef.current));
    }
  }

  async function submitComment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!content.trim() || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setMutationError('');
    try {
      const result = await addCaptionComment(captionId, content);
      if (!mountedRef.current) return;
      if (result.error || !result.comment) throw new Error(result.error ?? 'Your comment could not be saved. Please try again.');
      restoreScrollTopRef.current = 0;
      autoLoadArmedRef.current = false;
      setComments((current) => mergeComments(current, [result.comment!], true));
      setContent('');
    } catch (cause) {
      if (mountedRef.current) setMutationError(cause instanceof Error ? cause.message : 'Your comment could not be saved. Please try again.');
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  }

  return (
    <section className={embedded ? 'flex min-h-0 flex-1 flex-col' : 'mt-5 border-t border-[var(--border)] pt-4'} aria-label="Meme comments">
      {!embedded && (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((current) => !current)}
          className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-bold transition-colors hover:bg-[var(--surface-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-strong)]"
        >
          <span aria-hidden="true">💬</span>
          Comments{loaded ? ` (${comments.length}${hasMore ? '+' : ''})` : ''}
        </button>
      )}

      {visible && (
        <div id={panelId} className={`flex min-h-0 flex-col gap-3 ${embedded ? 'flex-1' : 'mt-3'}`}>
          <ul
            ref={listRef}
            aria-label="Comments, newest first"
            aria-busy={loading}
            tabIndex={0}
            onScroll={handleListScroll}
            className={`min-h-0 space-y-3 overflow-y-auto overscroll-contain rounded-lg p-1 [overflow-anchor:none] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-strong)] ${embedded ? 'max-h-[52dvh] flex-auto shrink' : 'max-h-96'}`}
          >
            {comments.map((comment) => (
              <li key={comment.id} className={embedded ? 'py-1' : 'rounded-xl bg-[var(--surface-raised)] p-4'}>
                <div className={`flex flex-wrap items-center gap-2 text-xs text-[var(--muted)] ${embedded ? 'mb-1' : 'mb-2 justify-between'}`}>
                  <span className="font-semibold">Community member</span>
                  <time dateTime={comment.created_at}>{new Date(comment.created_at).toLocaleString()}</time>
                </div>
                <div className={embedded ? 'flex items-start gap-3' : ''}>
                <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm">{comment.content}</p>
                <div className={embedded ? 'flex shrink-0 flex-col items-end gap-1' : 'mt-3 flex items-center justify-end gap-2'}>
                  {canComment ? (
                    <button
                      type="button"
                      aria-label={`${comment.likedByMe ? 'Remove heart from comment' : 'Heart comment'} (${comment.likes} likes)`}
                      aria-pressed={comment.likedByMe}
                      disabled={pendingLikes.has(comment.id)}
                      onClick={() => void toggleCommentLike(comment)}
                      className={`flex items-center justify-center font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-strong)] disabled:opacity-60 ${embedded ? 'min-h-8 min-w-8 gap-1 rounded px-1 text-xs [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11' : 'min-h-11 min-w-11 gap-2 rounded-full border border-[var(--border)] px-3 text-sm'} ${comment.likedByMe ? 'text-rose-600' : 'text-[var(--muted)] hover:text-rose-600'}`}
                    >
                      <span aria-hidden="true" className="text-lg">{comment.likedByMe ? '♥' : '♡'}</span>
                      <span>{comment.likes}</span>
                    </button>
                  ) : (
                    <Link
                      href="/login"
                      aria-label={`Log in to heart this comment (${comment.likes} likes)`}
                      className={`flex items-center justify-center font-semibold text-[var(--muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-strong)] ${embedded ? 'min-h-8 min-w-8 gap-1 rounded px-1 text-xs [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11' : 'min-h-11 min-w-11 gap-2 rounded-full border border-[var(--border)] px-3 text-sm'}`}
                    >
                      <span aria-hidden="true" className="text-lg">♡</span>
                      <span>{comment.likes}</span>
                    </Link>
                  )}
                  <ReportContentButton targetType="comment" targetId={comment.id} canReport={canComment} />
                </div>
                </div>
              </li>
            ))}
            <li ref={sentinelRef} className="min-h-16 list-none py-2 text-sm text-[var(--muted)]">
              {loading && <p role="status">{loaded ? 'Loading older comments…' : 'Loading comments…'}</p>}
              {pageError && (
                <div className="space-y-2">
                  <p role="alert" className="text-red-700">{pageError}</p>
                  <button
                    type="button"
                    onClick={() => void loadComments(true)}
                    className="min-h-11 rounded-lg border border-[var(--border)] px-3 font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-strong)]"
                  >Retry loading {loaded ? 'older comments' : 'comments'}</button>
                </div>
              )}
              {!loading && !pageError && loaded && comments.length === 0 && <p>No comments yet. Start the conversation.</p>}
              {!loading && !pageError && hasMore && (
                <button
                  type="button"
                  onClick={() => void loadComments()}
                  className="min-h-11 rounded-lg border border-[var(--border)] px-3 font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-strong)]"
                >Load older comments</button>
              )}
            </li>
          </ul>

          <div className={`shrink-0 ${embedded ? '' : 'border-t border-[var(--border)] pt-3'}`}>
            {mutationError && <p role="alert" className="mb-3 text-sm text-red-700">{mutationError}</p>}
            {canComment ? (
              <form onSubmit={submitComment} className={embedded ? 'flex items-end gap-2' : 'space-y-3'}>
                <label htmlFor={inputId} className="sr-only">Add a comment</label>
                <textarea
                  id={inputId}
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  maxLength={1000}
                  rows={embedded ? 2 : 3}
                  required
                  placeholder="Add a comment…"
                  className="min-w-0 max-h-32 w-full resize-none rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 text-base text-[var(--foreground)] placeholder:text-[var(--muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-strong)] sm:text-sm"
                />
                <div className={embedded ? 'shrink-0' : 'flex items-center justify-between gap-3'}>
                  <span className={embedded ? 'sr-only' : 'text-xs text-[var(--muted)]'}>{content.length}/1000</span>
                  <button
                    type="submit"
                    disabled={submitting || !content.trim()}
                    className={`min-h-11 rounded-lg px-4 text-sm font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-60 ${embedded ? 'bg-[var(--accent)] text-[#252923]' : 'bg-[var(--foreground)] text-[var(--background)]'}`}
                  >{submitting ? 'Posting…' : embedded ? 'Post' : 'Post comment'}</button>
                </div>
              </form>
            ) : (
              <p className="text-sm text-[var(--muted)]"><Link href="/login" className="font-bold underline">Log in</Link> to add a comment.</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
