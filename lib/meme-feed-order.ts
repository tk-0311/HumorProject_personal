import type { Caption } from '../app/components/CaptionCard';

type SourceKind = 'article' | 'event';
type MemeOrderFields = Pick<Caption, 'id' | 'created_at' | 'style' | 'image_path' | 'campus_sources' | 'event_sources'>;
type MemeTimestamp = Pick<MemeOrderFields, 'id' | 'created_at'>;

export function memePostedDay(createdAt: string): string {
  const date = new Date(createdAt);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
}

function subMillisecond(createdAt: string): number {
  // JavaScript dates drop the final three digits of a Postgres timestamp.
  const fraction = /[T ]\d{2}:\d{2}:\d{2}\.\d{3}(\d{1,3})/.exec(createdAt)?.[1];
  return fraction ? Number(fraction.padEnd(3, '0')) : 0;
}

export function compareNewestMemes(left: MemeTimestamp, right: MemeTimestamp): number {
  const leftTime = Date.parse(left.created_at);
  const rightTime = Date.parse(right.created_at);
  if (Number.isNaN(leftTime) !== Number.isNaN(rightTime)) return Number.isNaN(leftTime) ? 1 : -1;
  if (!Number.isNaN(leftTime)) {
    const timestampOrder = rightTime - leftTime || subMillisecond(right.created_at) - subMillisecond(left.created_at);
    if (timestampOrder) return timestampOrder;
  }
  return left.id === right.id ? 0 : left.id > right.id ? -1 : 1;
}

type Candidate<T extends MemeOrderFields> = {
  caption: T;
  kinds: SourceKind[];
  stories: string[];
};

function candidate<T extends MemeOrderFields>(caption: T): Candidate<T> {
  const kinds = new Set<SourceKind>();
  const stories = new Set<string>();
  for (const source of caption.campus_sources ?? []) {
    kinds.add(source.kind);
    stories.add(source.url.replace(/^https:\/\/www\./, 'https://'));
  }
  for (const source of caption.event_sources ?? []) {
    kinds.add('event');
    stories.add(source.url);
  }
  return { caption, kinds: [...kinds], stories: [...stories] };
}

function sourceFor(item: Candidate<MemeOrderFields>, lastSource?: SourceKind): SourceKind | undefined {
  return item.kinds.find(kind => kind !== lastSource) ?? item.kinds[0];
}

/** Mix a single posted date. Chronological input settles ties throughout the day. */
export function mixMemeDay<T extends MemeOrderFields>(newestFirst: readonly T[], alternateSources: boolean, limit = newestFirst.length): T[] {
  const remaining = newestFirst.map(candidate);
  const remainingStyles = new Map<string, number>();
  for (const { style } of newestFirst) remainingStyles.set(style, (remainingStyles.get(style) ?? 0) + 1);
  const mixed: T[] = [];
  let previous: Candidate<T> | undefined;
  let lastSource: SourceKind | undefined;

  while (remaining.length && mixed.length < limit) {
    const previousStories = new Set(previous?.stories);
    const previousStyle = previous?.caption.style;
    // Use a majority style when it can go next. Spending a different style
    // here would leave one fewer separator for the majority later in the day.
    const majorityStyle = previous && [...remainingStyles].find(([style, count]) => (
      style && style !== previousStyle && count * 2 > remaining.length
    ))?.[0];
    let best = 0;
    let bestScore = Infinity;
    for (const [index, item] of remaining.entries()) {
      const source = sourceFor(item, lastSource);
      const sourcePenalty = alternateSources && lastSource ? (source === lastSource ? 2 : source ? 0 : 1) : 0;
      const sameStory = item.stories.some(story => previousStories.has(story));
      const sameImage = item.caption.image_path && item.caption.image_path === previous?.caption.image_path;
      const sameStyle = item.caption.style && item.caption.style === previousStyle;
      const spendsSeparator = majorityStyle && item.caption.style !== majorityStyle;
      // In Columbia Now, start with source variety. Elsewhere the style is the primary distinction.
      const score = alternateSources
        ? sourcePenalty * 16 + (sameStory ? 8 : 0) + (sameImage ? 4 : 0) + (sameStyle ? 2 : 0) + (spendsSeparator ? 1 : 0)
        : (sameStyle ? 8 : 0) + (spendsSeparator ? 4 : 0) + (sameStory ? 2 : 0) + (sameImage ? 1 : 0);
      if (score < bestScore) {
        best = index;
        bestScore = score;
        if (score === 0) break;
      }
    }
    const [selected] = remaining.splice(best, 1);
    const { style } = selected.caption;
    const remainingCount = (remainingStyles.get(style) ?? 1) - 1;
    if (remainingCount) remainingStyles.set(style, remainingCount);
    else remainingStyles.delete(style);
    mixed.push(selected.caption);
    previous = selected;
    lastSource = sourceFor(selected, lastSource) ?? lastSource;
  }
  return mixed;
}
