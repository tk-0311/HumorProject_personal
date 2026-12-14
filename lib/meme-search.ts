import { styles, type HumorStyle } from './ai/captions';

export const memeTopics = [
  { id: 'midterms', label: 'Midterms', query: 'midterm OR exam OR finals' },
  { id: 'butler', label: 'Butler', query: 'butler' },
  { id: 'dorm-life', label: 'Dorm life', query: 'dorm OR roommate OR residence' },
  { id: 'dining-hall', label: 'Dining hall', query: 'dining OR cafeteria OR Ferris OR "John Jay"' },
  { id: 'subway', label: 'Subway', query: 'subway OR train OR MTA' },
  { id: 'coffee', label: 'Coffee', query: 'coffee OR caffeine OR espresso OR latte' },
  { id: 'study-groups', label: 'Study groups', query: '"study group" OR "study buddy" OR "study buddies"' },
  { id: 'professors', label: 'Professors', query: 'professor OR lecture OR syllabus' },
] as const;

export type MemeTopic = typeof memeTopics[number]['id'];
export type MemeBrowsePath = '/' | '/meme';
export type MemeKeyword = { id: string; name: string; sort_order: number };
export const campusSourceFilters = ['campus', 'news', 'events'] as const;
export type CampusSourceFilter = typeof campusSourceFilters[number];

export function isCampusSourceFilter(value: unknown): value is CampusSourceFilter {
  return campusSourceFilters.some(source => source === value);
}

export type MemeFilters = {
  keywords: string[];
  topic: MemeTopic | 'all';
  style: HumorStyle | 'all';
  from: string;
  to: string;
  page: number;
  source?: CampusSourceFilter;
};

export type MemeSearchParams = Record<string, string | string[] | undefined>;

const keywordIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validMemeDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function parseMemeFilters(params: MemeSearchParams, catalog: readonly MemeKeyword[] = []): { filters: MemeFilters; errors: string[] } {
  const first = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] ?? '' : value ?? '';
  const all = (value: string | string[] | undefined) => value === undefined ? [] : Array.isArray(value) ? value : [value];
  const errors: string[] = [];
  const rawTopic = first(params.topic);
  const rawStyle = first(params.style);
  const rawPage = first(params.page);
  const rawSource = first(params.source);
  const filters: MemeFilters = { keywords: [], topic: 'all', style: 'all', from: first(params.from), to: first(params.to), page: 1 };

  if (isCampusSourceFilter(rawSource)) filters.source = rawSource;
  else if (rawSource && rawSource !== 'all') errors.push('Unknown source filter. Showing all memes.');

  if (rawTopic && rawTopic !== 'all') {
    if (memeTopics.some(topic => topic.id === rawTopic)) filters.topic = rawTopic as MemeTopic;
    else errors.push('Unknown topic; showing all topics.');
  }
  const activeKeywordIds = new Set(catalog.map(keyword => keyword.id.toLowerCase()));
  const seenKeywordIds = new Set<string>();
  for (const rawId of all(params.keyword)) {
    const id = rawId.toLowerCase();
    if (!keywordIdPattern.test(id) || !activeKeywordIds.has(id)) {
      if (!errors.includes('One or more keyword filters are unavailable and were removed.')) {
        errors.push('One or more keyword filters are unavailable and were removed.');
      }
      continue;
    }
    if (!seenKeywordIds.has(id)) {
      filters.keywords.push(id);
      seenKeywordIds.add(id);
    }
  }
  if (rawStyle && rawStyle !== 'all') {
    if (styles.includes(rawStyle as HumorStyle)) filters.style = rawStyle as HumorStyle;
    else errors.push('Unknown meme type; showing all types.');
  }
  for (const key of ['from', 'to'] as const) {
    if (filters[key] && !validMemeDate(filters[key])) {
      errors.push(`The ${key === 'from' ? 'start' : 'end'} date is invalid and was ignored.`);
      filters[key] = '';
    }
  }
  if (filters.from && filters.to && filters.from > filters.to) {
    errors.push('The start date must be on or before the end date.');
    filters.from = '';
    filters.to = '';
  }
  const page = /^\d+$/.test(rawPage) ? Number(rawPage) : 1;
  if (Number.isSafeInteger(page) && page >= 1 && page <= 10_000) filters.page = page;
  return { filters, errors };
}

export function memeHref(filters: MemeFilters, browsePath: MemeBrowsePath = '/meme'): string {
  const params = new URLSearchParams();
  if (filters.source) params.set('source', filters.source);
  for (const keywordId of filters.keywords) params.append('keyword', keywordId);
  if (filters.topic !== 'all') params.set('topic', filters.topic);
  if (filters.style !== 'all') params.set('style', filters.style);
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  if (filters.page > 1) params.set('page', String(filters.page));
  const query = params.toString();
  return query ? `${browsePath}?${query}` : browsePath;
}

/** Only fixed catalog queries reach PostgREST's raw OR filter. */
export function memeTopicFilter(topicId: MemeFilters['topic']): string | null {
  const topic = memeTopics.find(item => item.id === topicId);
  if (!topic) return null;
  const query = JSON.stringify(topic.query);
  return `caption.wfts(english).${query},situation.wfts(english).${query}`;
}

export function memeTextQuery(topicId: MemeFilters['topic']): string | null {
  return memeTopics.find(item => item.id === topicId)?.query ?? null;
}

export function visibleMemeTopics(widths: readonly number[], available: number, gap: number): number {
  let used = 0;
  let count = 0;
  for (const width of widths.slice(0, 5)) {
    const next = used + (count ? gap : 0) + width;
    if (next > available) break;
    used = next;
    count++;
  }
  return count;
}
