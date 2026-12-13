'use client';

import { useEffect, useId, useRef, useState, useTransition, type FormEvent, type MouseEvent } from 'react';
import Link from 'next/link';
import { submitContentReport } from '@/app/reports/actions';
import { CONTENT_REPORT_REASONS, type ContentReportReason, type ContentReportReceipt, type ContentReportTarget } from '@/lib/content-reports';
import './ReportContentButton.css';

type Props = { targetType: ContentReportTarget; targetId: string; canReport: boolean };

export default function ReportContentButton({ targetType, targetId, canReport }: Props) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<ContentReportReason | ''>('');
  const [details, setDetails] = useState('');
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState<ContentReportReceipt | null>(null);
  const [pending, startTransition] = useTransition();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inFlight = useRef(false);
  const id = useId();
  const titleId = `${id}-report-title`, introId = `${id}-report-intro`;
  const label = targetType === 'meme' ? 'meme' : 'comment';

  useEffect(() => {
    if (!open || !dialogRef.current) return;
    const dialog = dialogRef.current;
    const previousFocus = document.activeElement;
    dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, [open]);

  function close() {
    if (!inFlight.current) setOpen(false);
  }

  function dismissBackdrop(event: MouseEvent<HTMLDialogElement>) {
    if (event.target !== event.currentTarget) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) close();
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reason || inFlight.current) return;
    inFlight.current = true;
    setError('');
    startTransition(async () => {
      try {
        const result = await submitContentReport({ targetType, targetId, reason, details });
        if (result.error || !result.report) {
          setError(result.error || 'Your report could not be confirmed. Please try again.');
          return;
        }
        setReceipt(result.report);
        setDetails('');
      } catch {
        setError('Your report could not be submitted. Please try again.');
      } finally {
        inFlight.current = false;
      }
    });
  }

  if (!canReport) return <Link href="/login" className="content-report-trigger" aria-label={`Log in to report this ${label}`}>Report</Link>;

  return <>
    <button type="button" className="content-report-trigger" aria-haspopup="dialog" aria-label={receipt ? `View report status for this ${label}` : `Report this ${label}`} onClick={() => { setError(''); setOpen(true); }}>{receipt ? 'Reported' : 'Report'}</button>
    {open && <dialog ref={dialogRef} className="content-report-dialog app-surface" aria-labelledby={titleId} aria-describedby={introId} onClick={dismissBackdrop} onCancel={(event) => { event.stopPropagation(); event.preventDefault(); close(); }} onClose={(event) => { event.stopPropagation(); if (!event.currentTarget.open) setOpen(false); }}>
      <div className="content-report-heading"><h2 id={titleId}>Report {label}</h2><button type="button" className="content-report-close" aria-label="Close report" disabled={pending} onClick={close}>×</button></div>
      <p id={introId} className="content-report-intro">Send this {label} to the Admin team for review.</p>
      {receipt ? <>
        <p role="status" className="content-report-success">{receipt.already_reported ? 'You have already reported this ' + label + '.' : 'Your report has been sent. Thank you.'} {receipt.status === 'reviewed' ? 'An Admin has reviewed it.' : 'It is waiting for Admin review.'}</p>
        <div className="content-report-actions"><button type="button" onClick={close}>Done</button></div>
      </> : <form onSubmit={submit} className="content-report-form">
        <label className="content-report-field">Reason<select value={reason} required disabled={pending} onChange={(event) => setReason(event.target.value as ContentReportReason | '')}><option value="" disabled>Choose a reason</option>{CONTENT_REPORT_REASONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
        <label className="content-report-field">Additional details (optional)<textarea value={details} disabled={pending} maxLength={1000} rows={4} onChange={(event) => setDetails(event.target.value)} /></label>
        <span className="content-report-count">{details.length}/1000</span>
        {error && <p role="alert" className="content-report-error">{error}</p>}
        <div className="content-report-actions"><button type="button" onClick={close} disabled={pending}>Cancel</button><button type="submit" disabled={pending || !reason}>{pending ? 'Sending…' : 'Send report'}</button></div>
      </form>}
    </dialog>}
  </>;
}
