export const CONTENT_REPORT_REASONS = [
  { value: 'spam', label: 'Spam or advertising' },
  { value: 'harassment', label: 'Harassment or bullying' },
  { value: 'hate', label: 'Hateful content' },
  { value: 'sexual_content', label: 'Sexual content' },
  { value: 'violence', label: 'Violence or threats' },
  { value: 'misinformation', label: 'Misleading information' },
  { value: 'other', label: 'Something else' },
] as const;

export type ContentReportReason = typeof CONTENT_REPORT_REASONS[number]['value'];
export type ContentReportTarget = 'meme' | 'comment';
export type ContentReportInput = {
  targetType: ContentReportTarget;
  targetId: string;
  reason: ContentReportReason;
  details: string;
};
export type ContentReportReceipt = {
  id: string;
  status: 'needs_review' | 'reviewed';
  already_reported: boolean;
};
export type ContentReportResult = { error: string; report?: ContentReportReceipt };

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const reasons = new Set<string>(CONTENT_REPORT_REASONS.map(({ value }) => value));

/** The client supplies a target reference; reporter identity always comes from Auth. */
export function parseContentReportInput(value: unknown): ContentReportInput | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  if (input.targetType !== 'meme' && input.targetType !== 'comment') return null;
  if (typeof input.targetId !== 'string' || !uuidPattern.test(input.targetId)) return null;
  if (typeof input.reason !== 'string' || !reasons.has(input.reason)) return null;
  if (input.details !== undefined && typeof input.details !== 'string') return null;
  const details = (input.details as string | undefined)?.trim() ?? '';
  if (details.length > 1000) return null;
  return { targetType: input.targetType, targetId: input.targetId.toLowerCase(), reason: input.reason as ContentReportReason, details };
}

/** Do not acknowledge a report unless the protected RPC returned a valid receipt. */
export function parseContentReportReceipt(value: unknown): ContentReportReceipt | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const receipt = value as Record<string, unknown>;
  if (typeof receipt.id !== 'string' || !uuidPattern.test(receipt.id)) return null;
  if (receipt.status !== 'needs_review' && receipt.status !== 'reviewed') return null;
  if (typeof receipt.already_reported !== 'boolean') return null;
  return { id: receipt.id, status: receipt.status, already_reported: receipt.already_reported };
}

export function contentReportError(code: string | undefined): string {
  if (code === 'PGRST202' || code === '42883') return 'Reporting is not available yet. Please try again later.';
  if (code === '54000') return 'You have reached the reporting limit. Please try again in an hour.';
  if (code === 'P0002') return 'This content is no longer available to report.';
  if (code === '42501') return 'This report could not be submitted. Please log in again and retry.';
  return 'Your report could not be submitted. Please try again.';
}
