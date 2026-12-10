export const COMMENT_PAGE_SIZE = 10;

export type CommentCursor = {
  createdAt: string;
  id: string;
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// PostgreSQL timestamps retain up to six fractional digits. Keep this string
// intact: converting through Date.toISOString() loses the microsecond boundary.
const timestampPattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(Z|[+-](\d{2}):(\d{2}))$/;

function validTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const parts = timestampPattern.exec(value);
  if (!parts) return false;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, zone, zoneHourText, zoneMinuteText] = parts;
  const [year, month, day, hour, minute, second] = [yearText, monthText, dayText, hourText, minuteText, secondText].map(Number);
  if (year < 1 || month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day < 1 || day > daysInMonth) return false;
  if (zone !== 'Z') {
    const zoneHour = Number(zoneHourText), zoneMinute = Number(zoneMinuteText);
    if (zoneHour > 14 || zoneMinute > 59 || (zoneHour === 14 && zoneMinute !== 0)) return false;
  }
  return true;
}

/** null starts a new page sequence; undefined identifies malformed input. */
export function parseCommentCursor(value: unknown): CommentCursor | null | undefined {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { createdAt, id } = value as Record<string, unknown>;
  if (!validTimestamp(createdAt) || typeof id !== 'string' || !uuidPattern.test(id)) return undefined;
  return { createdAt, id };
}

/** Both values are validated before interpolation into PostgREST's raw syntax. */
export function commentCursorFilter(cursor: CommentCursor): string {
  const parsed = parseCommentCursor(cursor);
  if (!parsed) throw new Error('Invalid comment cursor.');
  return `created_at.lt.${parsed.createdAt},and(created_at.eq.${parsed.createdAt},id.lt.${parsed.id})`;
}

/** Slice before enrichment so the lookahead row never causes another RPC lookup. */
export function commentPage<T extends { id: string; created_at: string }>(rows: readonly T[]): {
  comments: T[];
  hasMore: boolean;
  nextCursor: CommentCursor | null;
} {
  const comments = rows.slice(0, COMMENT_PAGE_SIZE);
  const hasMore = rows.length > COMMENT_PAGE_SIZE;
  const last = comments[comments.length - 1];
  return {
    comments,
    hasMore,
    nextCursor: hasMore ? { createdAt: last.created_at, id: last.id } : null,
  };
}
