import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Caption } from '../app/components/CaptionCard';
import { compareNewestMemes, memePostedDay, mixMemeDay } from '../lib/meme-feed-order';

function meme(id: string, fields: Partial<Caption> = {}): Caption {
  return { id, situation: id, caption: id, style: 'dry', created_at: '2026-12-13T18:00:00Z', ...fields };
}

const newsStory = (slug: string, host = 'columbiaspectator.com') => ({
  kind: 'article' as const,
  title: slug,
  url: `https://${host}/news/2026/12/13/${slug}/`,
});
const eventStory = (slug: string) => ({
  kind: 'event' as const,
  title: slug,
  url: `https://events.columbia.edu/${slug}`,
});
const ids = (memes: Caption[]) => memes.map(({ id }) => id);

test('posted day matches the UTC date shown on a meme card', () => {
  assert.equal(memePostedDay('2026-12-13T19:45:00-05:00'), '2026-12-14');
  assert.equal(memePostedDay('2026-12-13T23:59:59.999999+00:00'), '2026-12-13');
  assert.equal(memePostedDay('unavailable'), '');
});

test('newest-first comparator preserves timestamp precision and the descending ID tiebreaker', () => {
  const input = [
    meme('latest', { created_at: '2026-12-14T00:00:00.000001Z' }),
    meme('250-a', { created_at: '2026-12-13T18:00:00.123250Z' }),
    meme('250-b', { created_at: '2026-12-13T13:00:00.123250-05:00' }),
    meme('249', { created_at: '2026-12-13T18:00:00.123249+00:00' }),
    meme('unavailable', { created_at: 'unavailable' }),
  ];
  assert.deepEqual(ids(input.sort(compareNewestMemes)), ['latest', '250-b', '250-a', '249', 'unavailable']);
});

test('general feed varies styles and uses another image when style choices tie', () => {
  const raw = Object.freeze([
    meme('dry-newest', { image_path: 'template-a' }),
    meme('dry-next', { image_path: 'template-a' }),
    meme('wholesome-same-image', { style: 'wholesome', image_path: 'template-a' }),
    meme('absurd-different-image', { style: 'absurd', image_path: 'template-b' }),
    meme('dry-older', { image_path: 'template-b' }),
  ]);
  assert.deepEqual(ids(mixMemeDay(raw, false)), ['dry-newest', 'absurd-different-image', 'dry-next', 'wholesome-same-image', 'dry-older']);
  assert.deepEqual(raw.map(({ id }) => id), ['dry-newest', 'dry-next', 'wholesome-same-image', 'absurd-different-image', 'dry-older']);
});

test('same-day mixing saves minority styles to space out a later majority', () => {
  const raw = [
    meme('newest', { style: 'absurd' }),
    meme('wholesome-1', { style: 'wholesome' }),
    meme('absurd-2', { style: 'absurd' }),
    meme('wholesome-2', { style: 'wholesome' }),
    meme('dry-1'),
    meme('dry-2'),
    meme('dry-3'),
    meme('dry-4'),
  ];
  const expected = ['newest', 'dry-1', 'wholesome-1', 'dry-2', 'absurd-2', 'dry-3', 'wholesome-2', 'dry-4'];
  assert.deepEqual(ids(mixMemeDay(raw, false)), expected);
  assert.deepEqual(ids(mixMemeDay(raw, true)), expected);
});

test('Columbia Now alternates news and events including legacy event attribution', () => {
  const raw = [
    meme('newest-news', { campus_sources: [newsStory('first-story')] }),
    meme('second-news', { campus_sources: [newsStory('second-story')], style: 'wholesome' }),
    meme('second-card-event', { campus_sources: [eventStory('first-event')] }),
    meme('legacy-event', { event_sources: [{ title: 'Second event', url: 'https://events.columbia.edu/second-event' }] }),
  ];
  assert.deepEqual(ids(mixMemeDay(raw, true)), ['newest-news', 'second-card-event', 'second-news', 'legacy-event']);
});

test('Columbia cards with two sources can fill either slot while keeping one card per candidate', () => {
  const raw = [
    meme('first-news', { campus_sources: [newsStory('first-story')] }),
    meme('second-news', { campus_sources: [newsStory('second-story')] }),
    meme('both', { campus_sources: [newsStory('third-story'), eventStory('festival')] }),
    meme('unclassified'),
  ];
  assert.deepEqual(ids(mixMemeDay(raw, true)), ['first-news', 'both', 'second-news', 'unclassified']);
});

test('same stories and templates can recur without being adjacent when there is a choice', () => {
  const raw = [
    meme('first', { campus_sources: [newsStory('same-story')], image_path: 'template-a' }),
    meme('same-story', { campus_sources: [newsStory('same-story', 'www.columbiaspectator.com')], image_path: 'template-b' }),
    meme('same-image', { campus_sources: [newsStory('second-story')], image_path: 'template-a' }),
    meme('different', { campus_sources: [newsStory('third-story')], image_path: 'template-c' }),
  ];
  assert.deepEqual(ids(mixMemeDay(raw, true)), ['first', 'different', 'same-story', 'same-image']);
});

test('a day with just one style and no distinct images keeps every row in order', () => {
  const raw = [meme('first'), meme('second'), meme('third')];
  assert.deepEqual(mixMemeDay(raw, false), raw);
  assert.deepEqual(mixMemeDay([], false), []);
});
