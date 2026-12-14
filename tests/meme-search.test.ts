import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memeHref, memeTextQuery, memeTopicFilter, memeTopics, parseMemeFilters, validMemeDate, visibleMemeTopics, type MemeKeyword } from '../lib/meme-search';

const catalog: MemeKeyword[] = [
  { id: '11111111-1111-4111-8111-111111111111', name: 'Academics', sort_order: 0 },
  { id: '22222222-2222-4222-8222-222222222222', name: 'Transportation', sort_order: 1 },
];

test('no selected topic or type means the complete feed and a clean URL', () => {
  const { filters, errors } = parseMemeFilters({});
  assert.deepEqual(filters, { keywords: [], topic: 'all', style: 'all', from: '', to: '', page: 1 });
  assert.deepEqual(errors, []);
  assert.equal(memeHref(filters), '/meme');
  assert.equal(memeTextQuery(filters.topic), null);
});

test('filter URLs preserve topic, type, UTC dates and pagination', () => {
  const { filters } = parseMemeFilters({ topic: ['coffee', 'butler'], style: 'dry', from: '2026-11-01', to: '2026-11-17', page: '3' });
  assert.equal(memeHref(filters), '/meme?topic=coffee&style=dry&from=2026-11-01&to=2026-11-17&page=3');
  assert.deepEqual(parseMemeFilters(Object.fromEntries(new URL(memeHref(filters), 'https://example.test').searchParams)).filters, filters);
  assert.equal(memeHref({ ...filters, topic: 'all', style: 'all', page: 1 }), '/meme?from=2026-11-01&to=2026-11-17');
});

test('campus source views round-trip alongside other filters and reject unknown source values', () => {
  for (const source of ['campus', 'news', 'events']) {
    const { filters, errors } = parseMemeFilters({ source, topic: 'coffee', page: '2' });
    assert.deepEqual(errors, []);
    assert.equal(filters.source, source);
    assert.equal(memeHref(filters), `/meme?source=${source}&topic=coffee&page=2`);
  }
  const { filters, errors } = parseMemeFilters({ source: 'unknown' });
  assert.equal(filters.source, undefined);
  assert.equal(memeHref(filters), '/meme');
  assert.equal(errors.length, 1);
});

test('keyword chips support multiple selected IDs with any-match URL state', () => {
  const [academics, transport] = catalog;
  const { filters, errors } = parseMemeFilters({ keyword: [academics.id, transport.id, academics.id], topic: 'midterms' }, catalog);
  assert.deepEqual(filters.keywords, [academics.id, transport.id]);
  assert.equal(filters.topic, 'midterms');
  assert.deepEqual(errors, []);

  const href = memeHref(filters);
  assert.equal(href, `/meme?keyword=${academics.id}&keyword=${transport.id}&topic=midterms`);
  const url = new URL(href, 'https://example.test');
  const restored = parseMemeFilters({ keyword: url.searchParams.getAll('keyword'), topic: url.searchParams.get('topic') ?? undefined }, catalog);
  assert.deepEqual(restored.filters, { ...filters, page: 1 });
});

test('inactive, stale, and malformed keyword IDs are dropped instead of reaching the feed query', () => {
  const { filters, errors } = parseMemeFilters({ keyword: [catalog[0].id, '33333333-3333-4333-8333-333333333333', 'bad-id'] }, catalog);
  assert.deepEqual(filters.keywords, [catalog[0].id]);
  assert.deepEqual(errors, ['One or more keyword filters are unavailable and were removed.']);
});

test('home topic navigation, clearing and pagination stay on the home feed', () => {
  const { filters } = parseMemeFilters({ topic: 'coffee', page: '2' });
  assert.equal(memeHref(filters, '/'), '/?topic=coffee&page=2');
  assert.equal(memeHref({ ...filters, page: 1 }, '/'), '/?topic=coffee');
  assert.equal(memeHref({ ...filters, topic: 'all', page: 1 }, '/'), '/');
  assert.equal(memeHref(filters), '/meme?topic=coffee&page=2');
});

test('invalid topics, types, dates and oversized pages cannot become query filters', () => {
  const { filters, errors } = parseMemeFilters({ topic: 'coffee,caption.not.is.null', style: 'anything', from: '2026-02-30', to: 'tomorrow', page: '999999999999999999999' });
  assert.deepEqual(filters, { keywords: [], topic: 'all', style: 'all', from: '', to: '', page: 1 });
  assert.equal(errors.length, 4);
  assert.equal(validMemeDate('2024-02-29'), true);
  assert.equal(validMemeDate('2026-02-29'), false);
  assert.equal(validMemeDate('2026-11-17T00:00:00Z'), false);
  const inverted = parseMemeFilters({ from: '2026-11-17', to: '2026-11-01', topic: 'butler' });
  assert.equal(inverted.filters.topic, 'butler');
  assert.equal(inverted.filters.from, '');
  assert.equal(inverted.filters.to, '');
  assert.equal(inverted.errors.length, 1);
  for (const page of ['0', '-1', '1.5', '10001', 'Infinity']) assert.equal(parseMemeFilters({ page }).filters.page, 1);
});

test('legacy text topics preserve their fixed caption-and-situation full-text queries', () => {
  for (const topic of memeTopics) {
    assert.equal(memeTextQuery(topic.id), topic.query);
    assert.equal(memeTopicFilter(topic.id), `caption.wfts(english).${JSON.stringify(topic.query)},situation.wfts(english).${JSON.stringify(topic.query)}`);
  }
  assert.match(memeTextQuery('midterms')!, /midterm OR exam OR finals/);
  assert.ok(memeTextQuery('study-groups')!.includes('"study group"'));
  assert.equal(memeTextQuery('untrusted' as 'all'), null);
});

test('the topic row leaves extra topics for More even on wide screens and keeps catalog order', () => {
  const widths = [90, 80, 100, 110, 85, 85, 130, 120];
  const original = [...widths];
  assert.equal(visibleMemeTopics(widths, 2000, 8), 5);
  assert.equal(visibleMemeTopics(widths, 180, 8), 2);
  assert.equal(visibleMemeTopics(widths, 150, 8), 1);
  assert.equal(visibleMemeTopics(widths, 50, 8), 0);
  assert.deepEqual(widths, original);
  assert.deepEqual(memeTopics.map(topic => topic.id), ['midterms', 'butler', 'dorm-life', 'dining-hall', 'subway', 'coffee', 'study-groups', 'professors']);
});
