'use client';

import { useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { downloadMeme } from '@/lib/download-meme';

type MemeShareProps = { captionId: string; caption: string; imageUrl?: string };
type Feedback = { message: string; error?: boolean };

function positionPanel(panel: HTMLDialogElement, trigger: HTMLButtonElement) {
  const margin = 12;
  const gap = 8;
  const viewport = window.visualViewport;
  const viewportLeft = viewport?.offsetLeft ?? 0;
  const viewportTop = viewport?.offsetTop ?? 0;
  const width = viewport?.width ?? document.documentElement.clientWidth;
  const height = viewport?.height ?? window.innerHeight;
  const anchor = trigger.getBoundingClientRect();
  panel.style.maxWidth = `${Math.max(0, width - margin * 2)}px`;
  panel.style.maxHeight = `${Math.max(0, height - margin * 2)}px`;

  const right = viewportLeft + width - margin;
  const bottom = viewportTop + height - margin;
  const below = anchor.bottom + gap;
  const above = anchor.top - gap - panel.offsetHeight;
  const top = below + panel.offsetHeight > bottom && above >= viewportTop + margin ? above : below;
  panel.style.left = `${Math.max(viewportLeft + margin, Math.min(anchor.right - panel.offsetWidth, right - panel.offsetWidth))}px`;
  panel.style.top = `${Math.max(viewportTop + margin, Math.min(top, bottom - panel.offsetHeight))}px`;
}

export default function MemeShare({ captionId, caption, imageUrl }: MemeShareProps) {
  const [shareUrl, setShareUrl] = useState('');
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [downloading, setDownloading] = useState(false);
  const downloadPending = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  const copyRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  const open = !!shareUrl;

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const trigger = triggerRef.current;
    if (!open || !dialog || !trigger) return;

    const position = () => positionPanel(dialog, trigger);
    dialog.showModal();
    position();
    copyRef.current?.focus({ preventScroll: true });

    const viewport = window.visualViewport;
    const resize = new ResizeObserver(position);
    resize.observe(dialog);
    resize.observe(trigger);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    viewport?.addEventListener('resize', position);
    viewport?.addEventListener('scroll', position);
    return () => {
      resize.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      viewport?.removeEventListener('resize', position);
      viewport?.removeEventListener('scroll', position);
      if (dialog.open) dialog.close();
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [open]);

  function openShare() {
    setFeedback(null);
    setShareUrl(new URL(`/captions/${encodeURIComponent(captionId)}`, window.location.origin).href);
  }

  function closeShare() {
    setShareUrl('');
  }

  function dismissBackdrop(event: MouseEvent<HTMLDialogElement>) {
    if (event.target !== event.currentTarget) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closeShare();
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setFeedback({ message: 'Link copied.' });
    } catch {
      urlRef.current?.focus();
      urlRef.current?.select();
      setFeedback({ message: 'Copy the link from the field above.', error: true });
    }
  }

  async function saveMeme() {
    if (downloadPending.current) return;
    downloadPending.current = true;
    setDownloading(true);
    setFeedback(null);
    try {
      await downloadMeme({ captionId, caption, imageUrl });
      setFeedback({ message: 'Meme download started.' });
    } catch {
      setFeedback({ message: 'The meme could not download. Try again.', error: true });
    } finally {
      downloadPending.current = false;
      setDownloading(false);
    }
  }

  const focusStyle = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-strong)]';
  return <>
    <button
      ref={triggerRef}
      type="button"
      aria-label="Share meme"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? `${id}-share-panel` : undefined}
      onClick={openShare}
      className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-2 text-sm font-medium ${focusStyle} ${open ? 'bg-[var(--accent)] text-[#252923]' : 'text-[var(--muted)] hover:bg-[var(--menu-hover)]'}`}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M14 9V4l7 7-7 7v-5C8.8 13 5.4 14.6 3 18c.8-5.5 4.6-9 11-9Z" />
      </svg>
      Share
    </button>
    {open && <dialog
      ref={dialogRef}
      id={`${id}-share-panel`}
      aria-labelledby={`${id}-share-title`}
      className="app-surface fixed inset-auto m-0 w-[19rem] overflow-y-auto overscroll-contain rounded-xl border border-[var(--border)] p-4 shadow-lg backdrop:bg-transparent"
      onClick={dismissBackdrop}
      onCancel={event => { event.stopPropagation(); event.preventDefault(); closeShare(); }}
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 id={`${id}-share-title`} className="text-lg font-semibold">Share meme</h2>
        <button type="button" onClick={closeShare} aria-label="Close share options" className={`grid size-8 place-items-center rounded-md text-xl leading-none text-[var(--muted)] hover:bg-[var(--menu-hover)] ${focusStyle}`}><span aria-hidden="true">×</span></button>
      </div>
      <label className="sr-only" htmlFor={`${id}-share-url`}>Meme link</label>
      <input ref={urlRef} id={`${id}-share-url`} type="url" readOnly value={shareUrl} onFocus={event => event.currentTarget.select()} className={`w-full min-w-0 truncate rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm ${focusStyle}`} />
      <button ref={copyRef} type="button" onClick={copyLink} className={`mt-3 min-h-11 w-full rounded-lg border border-[var(--border)] px-3 text-sm font-semibold hover:bg-[var(--menu-hover)] ${focusStyle}`}>Copy link</button>
      <button type="button" onClick={saveMeme} disabled={downloading} className={`mt-2 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent)] px-3 text-sm font-semibold text-[#252923] hover:brightness-95 disabled:cursor-wait disabled:opacity-70 ${focusStyle}`}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4" /></svg>
        {downloading ? 'Preparing meme…' : 'Download meme'}
      </button>
      <p className="mt-2 text-xs text-[var(--muted)]">Saves the meme as a PNG.</p>
      {feedback && <p role={feedback.error ? 'alert' : 'status'} className="mt-2 text-sm text-[var(--foreground)]">{feedback.message}</p>}
    </dialog>}
  </>;
}
