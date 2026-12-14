import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as feed from '../lib/caption-feed';
import * as memeKeywords from '../lib/meme-keywords';
import { FEED_PAGE_SIZE, MAX_FEED_OFFSET, loadCaptionFeedBatch, parseCaptionFeedRequest, type MoreCaptionFeedInput } from '../lib/caption-feed';
import { memeTopicFilter, type CampusSourceFilter, type MemeFilters } from '../lib/meme-search';
import type { Caption } from '../app/components/CaptionCard';
import type { getMoreCaptionFeed } from '../app/captions/feed-actions';

const id = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const keywordId = '11111111-1111-4111-8111-111111111111';
const filters = (overrides: Partial<MemeFilters> = {}): MemeFilters => ({ keywords: [], topic: 'all', style: 'all', from: '', to: '', page: 1, ...overrides });
const caption = (index: number): Caption => ({ id: id(index), situation: `Situation ${index}`, caption: `Caption ${index}`, style: 'dry', created_at: '2026-12-09T12:00:00.123456+00:00', image_path: index === 2 ? null : 'owner/photo.png' });
const thirteen = Array.from({ length: 13 }, (_, index) => caption(index + 1));

type RequestRecord = { url: URL; method: string; body: Record<string, unknown> | null };
type MockOptions = {
  captions?: Caption[];
  keywordIds?: string[];
  catalog?: { id: string; name: string; sort_order: number }[];
  signedIn?: boolean;
  authError?: boolean;
  fail?: 'captions' | 'keywords' | 'catalog' | 'counts' | 'votes' | 'ranked' | 'scores';
  scores?: Record<string, number>;
  rankedMissing?: boolean;
  campusIds?: string[];
  campusIdsBySource?: Partial<Record<CampusSourceFilter, string[]>>;
  campusSources?: unknown;
  eventSources?: unknown;
  eventSourcesMissing?: boolean;
  eventSourcesFailure?: boolean;
  realisticPaging?: boolean;
};

function newestMatchingCaptions(captions: Caption[], dates: string[], style?: string | null) {
  return captions.filter(row => (!style || row.style === style) && dates.every(filter => {
    const separator = filter.indexOf('.');
    const operation = filter.slice(0, separator);
    const difference = Date.parse(row.created_at) - Date.parse(filter.slice(separator + 1));
    if (operation === 'gte') return difference >= 0;
    if (operation === 'lte') return difference <= 0;
    if (operation === 'gt') return difference > 0;
    if (operation === 'lt') return difference < 0;
    assert.equal(operation, 'eq');
    return difference === 0;
  })).sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at) || right.id.localeCompare(left.id));
}

function mockClient(options: MockOptions = {}) {
  const requests: RequestRecord[] = [];
  let userCalls = 0;
  const client = createClient('https://feed-test.supabase.co', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input)), method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
      requests.push({ url, method, body });
      const error = (code = '42501') => Response.json({ code, message: 'Mocked read failure' }, { status: 403 });
      const captions = options.captions ?? thirteen;
      const readIdPage = (ids: string[]) => {
        if (!options.realisticPaging) return Response.json(ids.map(id => ({ id })));
        const matchingIds = new Set(ids);
        const dates = [body?.p_from && `gte.${body.p_from}`, body?.p_to && `lte.${body.p_to}`].filter((value): value is string => typeof value === 'string');
        const offset = Number(body?.p_offset ?? 0);
        const limit = Number(body?.p_limit ?? ids.length);
        return Response.json(newestMatchingCaptions(captions.filter(row => matchingIds.has(row.id)), dates, body?.p_style as string | null)
          .slice(offset, offset + limit).map(row => ({ id: row.id })));
      };
      const readSourceMetadata = (rows: unknown) => {
        if (!options.realisticPaging || !Array.isArray(rows)) return Response.json(rows);
        const requested = new Set(body?.p_generation_ids as string[]);
        return Response.json(rows.filter(row => requested.has(row.generation_id)));
      };
      if (url.pathname === '/rest/v1/ai_generations') {
        assert.equal(method, 'GET', 'feed queries must never mutate captions');
        if (options.fail === 'captions') return error();
        let rows = captions;
        const selectedId = url.searchParams.get('id');
        if (selectedId?.startsWith('eq.')) rows = rows.filter(row => row.id === selectedId.slice(3));
        if (selectedId?.startsWith('in.(')) {
          const ids = selectedId.slice(4, -1).split(',');
          rows = rows.filter(row => ids.includes(row.id));
        }
        if (selectedId?.startsWith('not.in.(')) {
          const ids = new Set(selectedId.slice(8, -1).split(','));
          rows = rows.filter(row => !ids.has(row.id));
        }
        if (!options.realisticPaging) return Response.json(rows);
        const style = url.searchParams.get('style')?.replace(/^eq\./, '');
        const offset = Number(url.searchParams.get('offset') ?? 0);
        const limit = Number(url.searchParams.get('limit') ?? rows.length);
        const matched = newestMatchingCaptions(rows, url.searchParams.getAll('created_at'), style);
        return Response.json(matched.slice(offset, offset + limit));
      }
      assert.equal(method, url.pathname.endsWith('/caption_votes') ? 'GET' : 'POST');
      if (url.pathname === '/rest/v1/rpc/personal_keyword_caption_feed') {
        if (options.fail === 'keywords') return error();
        return readIdPage(options.keywordIds ?? captions.map(row => row.id));
      }
      if (url.pathname === '/rest/v1/rpc/personal_campus_caption_feed') {
        const ids = options.campusIdsBySource?.[body?.p_kind as CampusSourceFilter] ?? options.campusIds;
        if (!ids) return error('PGRST202');
        if (options.realisticPaging) assert.ok(Number(body?.p_limit) <= 31, 'campus source read exceeds its existing RPC limit');
        return readIdPage(ids);
      }
      if (url.pathname === '/rest/v1/rpc/personal_list_meme_keywords') {
        if (options.fail === 'catalog') return error();
        return Response.json(options.catalog ?? [{ id: keywordId, name: 'Academics', sort_order: 0 }]);
      }
      if (url.pathname === '/rest/v1/rpc/ranked_caption_feed') {
        if (options.rankedMissing) return error('PGRST202');
        if (options.fail === 'ranked') return error();
        return Response.json(options.captions ?? thirteen);
      }
      if (url.pathname === '/rest/v1/rpc/caption_scores') {
        if (options.fail === 'scores') return error();
        const ids = body?.generation_ids as string[];
        assert.ok(ids.length <= 100, 'score reads must respect the RPC limit');
        return Response.json(ids.map(generation_id => ({ generation_id, score: String(options.scores?.[generation_id] ?? 0) })));
      }
      if (url.pathname === '/rest/v1/rpc/caption_vote_counts') {
        if (options.fail === 'counts') return error();
        const ids = body?.generation_ids as string[];
        assert.ok(ids.length <= 12, 'the lookahead must never reach enrichment');
        return Response.json(ids.map(generation_id => ({ generation_id, likes: '5', dislikes: '2' })));
      }
      if (url.pathname === '/rest/v1/rpc/published_event_sources') {
        if (options.eventSourcesMissing) return error('PGRST202');
        if (options.eventSourcesFailure) return error();
        return readSourceMetadata(options.eventSources ?? []);
      }
      if (url.pathname === '/rest/v1/rpc/published_campus_sources') {
        return options.campusSources === undefined ? error('PGRST202') : readSourceMetadata(options.campusSources);
      }
      assert.equal(url.pathname, '/rest/v1/caption_votes', 'unexpected network destination');
      if (options.fail === 'votes') return error();
      return Response.json([{ generation_id: id(1), value: -1 }]);
    } },
  });
  client.auth.getUser = async () => {
    userCalls++;
    return { data: { user: options.signedIn ? { id: id(900) } : null }, error: options.authError ? { message: 'Session expired' } : null } as never;
  };
  return { client, requests, userCalls: () => userCalls };
}

test('newest batches fetch thirteen, return twelve, and use only public image proxy URLs', async () => {
  const mock = mockClient();
  const result = await loadCaptionFeedBatch(mock.client, { offset: 12 }, false);
  assert.equal(FEED_PAGE_SIZE, 12);
  assert.equal(result.items.length, 12);
  assert.equal(result.hasMore, true);
  assert.equal(result.nextOffset, 24);
  assert.equal(result.canVote, false);
  const query = mock.requests[0].url;
  assert.equal(query.searchParams.get('select'), 'id,situation,caption,style,created_at,image_path');
  assert.equal(query.searchParams.get('order'), 'created_at.desc,id.desc');
  assert.equal(query.searchParams.get('offset'), '12');
  assert.equal(query.searchParams.get('limit'), '13');
  assert.equal(result.items[0].imageUrl, `/api/caption-images/${id(1)}`);
  assert.equal(result.items[1].imageUrl, undefined);
  assert.equal(result.items[0].likes, 5);
  assert.equal(result.items[0].dislikes, 2);
  assert.ok(result.items.every(item => item.myVote === 0));
  assert.equal(mock.requests.some(request => request.url.pathname.endsWith('/caption_votes')), false, 'guests do not fetch private votes');
  const counts = mock.requests.find(request => request.url.pathname.endsWith('/caption_vote_counts'));
  assert.deepEqual(counts?.body, { generation_ids: thirteen.slice(0, 12).map(row => row.id) });
});

test('signed-in enrichment reads the current JWT vote projection for the twelve visible captions', async () => {
  const mock = mockClient();
  const result = await loadCaptionFeedBatch(mock.client, { offset: 0 }, true);
  assert.equal(result.items[0].myVote, -1);
  assert.equal(result.items[1].myVote, 0);
  assert.equal(result.canVote, true);
  const ownVotes = mock.requests.find(request => request.url.pathname.endsWith('/caption_votes'))!;
  assert.equal(ownVotes.url.searchParams.get('select'), 'generation_id,value');
  assert.equal(ownVotes.url.searchParams.get('generation_id'), `in.(${thirteen.slice(0, 12).map(row => row.id).join(',')})`);
});

test('topic, style, inclusive dates, and source offset survive subsequent filtered batches', async () => {
  const mock = mockClient({ captions: thirteen.slice(0, 4) });
  const selected = filters({ topic: 'coffee', style: 'dry', from: '2026-12-01', to: '2026-12-09', page: 8 });
  const result = await loadCaptionFeedBatch(mock.client, { filters: selected, offset: 24 }, false);
  const query = mock.requests[0].url;
  assert.equal(query.searchParams.get('or'), `(${memeTopicFilter('coffee')})`);
  assert.equal(query.searchParams.get('style'), 'eq.dry');
  assert.deepEqual(query.searchParams.getAll('created_at'), ['gte.2026-12-01T00:00:00.000Z', 'lte.2026-12-09T23:59:59.999999Z']);
  assert.equal(query.searchParams.get('order'), 'created_at.desc,id.desc');
  assert.equal(query.searchParams.get('offset'), '24', 'the batch cursor overrides the original URL page');
  assert.equal(query.searchParams.get('limit'), '13');
  assert.equal(result.items.length, 4);
  assert.equal(result.hasMore, false);
  assert.equal(result.nextOffset, 28);
});

test('keyword pages preserve RPC ordering and advance by source IDs when a caption disappears', async () => {
  const mock = mockClient({ captions: thirteen.slice(1).reverse(), keywordIds: thirteen.map(row => row.id) });
  const selected = filters({ keywords: [keywordId], topic: 'coffee', style: 'absurd', from: '2026-12-01', to: '2026-12-09', page: 99 });
  const result = await loadCaptionFeedBatch(mock.client, { filters: selected, offset: 24 }, false);
  assert.deepEqual(mock.requests[0].body, {
    p_keyword_ids: [keywordId], p_text_query: 'coffee OR caffeine OR espresso OR latte',
    p_style: 'absurd', p_from: '2026-12-01T00:00:00.000Z', p_to: '2026-12-09T23:59:59.999999Z',
    p_limit: 13, p_offset: 24,
  });
  assert.deepEqual(result.items.map(item => item.caption.id), thirteen.slice(1, 12).map(row => row.id));
  assert.equal(result.items.length, 11);
  assert.equal(result.nextOffset, 36, 'removed source rows must not shift the next batch backward');
  assert.equal(result.hasMore, true);
  assert.equal(mock.requests[1].url.searchParams.get('id'), `in.(${thirteen.slice(0, 12).map(row => row.id).join(',')})`);
});

test('ranked results request the same source range and fall back only for a missing function', async () => {
  for (const rankedMissing of [false, true]) {
    const mock = mockClient({ rankedMissing });
    const result = await loadCaptionFeedBatch(mock.client, { offset: 12, prioritizeRecentLikes: true }, false);
    assert.equal(result.items.length, 12);
    assert.equal(mock.requests[0].url.pathname, '/rest/v1/rpc/ranked_caption_feed');
    assert.equal(mock.requests[0].url.searchParams.get('offset'), '12');
    assert.equal(mock.requests[0].url.searchParams.get('limit'), '13');
    assert.equal(mock.requests.some(request => request.url.pathname.endsWith('/ai_generations')), rankedMissing);
  }
  const denied = mockClient({ fail: 'ranked' });
  const result = await loadCaptionFeedBatch(denied.client, { offset: 12, prioritizeRecentLikes: true }, false);
  assert.ok(result.error);
  assert.equal(result.nextOffset, 12);
  assert.equal(denied.requests.length, 1);
});

test('empty lists and missing detail records avoid enrichment and distinguish not-found', async () => {
  for (const captionId of [undefined, id(900)]) {
    const mock = mockClient({ captions: [] });
    const result = await loadCaptionFeedBatch(mock.client, { offset: 0, captionId }, false);
    assert.deepEqual(result.items, []);
    assert.equal(result.hasMore, false);
    assert.equal(result.nextOffset, 0);
    assert.equal(result.notFound, captionId ? true : undefined);
    assert.equal(mock.requests.length, 1);
  }
  const detail = mockClient({ captions: [caption(1)] });
  const result = await loadCaptionFeedBatch(detail.client, { offset: 0, captionId: id(1) }, false);
  assert.equal(result.items.length, 1);
  assert.equal(result.hasMore, false);
  assert.equal(result.nextOffset, 1);
});

test('database and enrichment errors preserve the source offset for retry', async () => {
  for (const fail of ['captions', 'keywords', 'counts', 'votes'] as const) {
    const mock = mockClient({ fail });
    const result = await loadCaptionFeedBatch(mock.client, {
      offset: 12, filters: fail === 'keywords' ? filters({ keywords: [keywordId] }) : undefined,
    }, true);
    assert.ok(result.error, fail);
    assert.deepEqual(result.items, []);
    assert.equal(result.hasMore, false);
    assert.equal(result.nextOffset, 12);
  }
});

test('ten-thousand-page bound stops continuation and invalid offsets do not query', async () => {
  const mock = mockClient();
  const final = await loadCaptionFeedBatch(mock.client, { offset: MAX_FEED_OFFSET }, false);
  assert.equal(final.items.length, 12);
  assert.equal(final.hasMore, false);
  assert.equal(final.nextOffset, MAX_FEED_OFFSET + 12);
  const invalid = mockClient();
  assert.ok((await loadCaptionFeedBatch(invalid.client, { offset: 1 }, false)).error);
  assert.equal(invalid.requests.length, 0);
});

test('action request parser rejects unsafe filters and accepts normalized catalog UUIDs', () => {
  const valid = { offset: 24, filters: filters({ keywords: [keywordId.toUpperCase(), keywordId] }), prioritizeRecentLikes: false };
  assert.deepEqual(parseCaptionFeedRequest(valid), { ...valid, filters: filters({ keywords: [keywordId] }) });
  const asOf = '2026-12-13T23:34:56.123Z';
  assert.deepEqual(parseCaptionFeedRequest({ offset: 12, asOf }), { offset: 12, asOf });
  for (const badAsOf of [null, Infinity, '2026-12-13', '2026-02-30T23:34:56.123Z', '2026-12-13T23:34:56.123+00:00']) {
    assert.equal(parseCaptionFeedRequest({ offset: 12, asOf: badAsOf }), null);
  }
  for (const value of [null, [], {}, { offset: -12 }, { offset: 13 }, { offset: Infinity }, { offset: MAX_FEED_OFFSET + 12 },
    { offset: 12, canVote: true }, { offset: 12, captionId: id(1) }, { offset: 12, prioritizeRecentLikes: 'yes' },
    { offset: 12, filters: null }, { offset: 12, filters: {} }]) assert.equal(parseCaptionFeedRequest(value), null);
  for (const override of [
    { keywords: ['unsafe,id'] }, { keywords: keywordId }, { keywords: Array(501).fill(keywordId) },
    { topic: 'coffee,caption.not.is.null' }, { style: 'made-up' }, { from: '2026-02-30' }, { to: 'tomorrow' },
    { from: '2026-12-09', to: '2026-12-01' }, { page: 0 }, { page: '2' }, { page: 10001 }, { page: 1.5 },
  ]) assert.equal(parseCaptionFeedRequest({ offset: 12, filters: { ...filters(), ...override } }), null);
});

// Exercise the actual server-action implementation while replacing Next's
// request context; all data reads use the intercepted Supabase client above.
const actionCode = ts.transpileModule(readFileSync(resolve(__dirname, '../app/captions/feed-actions.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function actionHarness(options: MockOptions = {}) {
  const mock = mockClient(options);
  let clientCalls = 0;
  const dependencies: Record<string, unknown> = {
    'next/headers': { cookies: async () => ({}) },
    '@/utils/supabase/server': { createClient: () => { clientCalls++; return mock.client; } },
    '@/lib/caption-feed': feed,
    '@/lib/meme-keywords': memeKeywords,
    '@/lib/telemetry': { measurePersonalAction: async (_route: string, execute: () => Promise<unknown>) => execute(), skipActionTelemetry: () => {} },
  };
  const actionModule = { exports: {} as { getMoreCaptionFeed: typeof getMoreCaptionFeed } };
  new Function('require', 'module', 'exports', actionCode)((name: string) => {
    assert.ok(Object.hasOwn(dependencies, name), `unexpected action dependency: ${name}`);
    return dependencies[name];
  }, actionModule, actionModule.exports);
  return { ...mock, get: actionModule.exports.getMoreCaptionFeed, clientCalls: () => clientCalls };
}

test('the action rejects forged permission or malformed inputs before creating a client', async () => {
  const mock = actionHarness();
  for (const input of [{ offset: 12, canVote: true }, { offset: 1 }, { offset: 12, filters: filters({ topic: 'unsafe' as 'all' }) }]) {
    const result = await mock.get(input as MoreCaptionFeedInput);
    assert.ok(result.error);
    assert.equal(result.canVote, false);
  }
  assert.equal(mock.clientCalls(), 0);
  assert.equal(mock.requests.length, 0);
});

test('continuation accepts only up to four well-formed highlight exclusions', async () => {
  const first = '822fea11-2a78-4ad6-9064-8279d6a82880';
  const ids = [first, id(5), id(6), id(7)];
  const valid = { offset: 12, filters: filters(), excludeIds: [first.toUpperCase(), ...ids.slice(1)] };
  assert.deepEqual(parseCaptionFeedRequest(valid), { ...valid, excludeIds: ids });

  const mock = actionHarness();
  for (const excludeIds of [null, first, {}, [null], [`${first},${id(5)}`], [...ids, id(8)]]) {
    assert.equal(parseCaptionFeedRequest({ offset: 12, excludeIds }), null);
    assert.ok((await mock.get({ offset: 12, excludeIds } as MoreCaptionFeedInput)).error);
  }
  assert.equal(mock.clientCalls(), 0);
});

test('the action derives voting capability from the current authenticated session', async () => {
  for (const options of [{ signedIn: false }, { signedIn: true }, { signedIn: true, authError: true }]) {
    const mock = actionHarness(options);
    const result = await mock.get({ offset: 12 });
    const expected = options.signedIn && !options.authError;
    assert.equal(result.canVote, expected);
    assert.equal(mock.userCalls(), 1);
    assert.equal(mock.requests.some(request => request.url.pathname.endsWith('/caption_votes')), expected);
  }
});

test('the action revalidates selected keywords and never broadens stale selections to all memes', async () => {
  const selected = filters({ keywords: [keywordId] });
  const active = actionHarness({ signedIn: true });
  const success = await active.get({ offset: 12, filters: selected });
  assert.equal(success.items.length, 12);
  assert.equal(active.requests[0].url.pathname, '/rest/v1/rpc/personal_list_meme_keywords');
  assert.equal(active.requests[1].url.pathname, '/rest/v1/rpc/personal_keyword_caption_feed');
  for (const options of [{ catalog: [] }, { fail: 'catalog' as const }]) {
    const mock = actionHarness(options);
    const result = await mock.get({ offset: 12, filters: selected });
    assert.ok(result.error);
    assert.equal(result.nextOffset, 12);
    assert.deepEqual(result.items, []);
    assert.equal(mock.requests.length, 1, 'stale/failed catalog validation must stop before querying captions');
  }
});

test('published event details follow every visible feed mode without extending the joke or exposing source facts', async () => {
  const first = { generation_id: id(1), title: 'Campus event one', url: 'https://events.columbia.edu/cal/event/one?guid=one' };
  const second = { generation_id: id(1), title: 'Campus event two', url: 'https://events.columbia.edu/cal/event/two?guid=two' };
  const shared = { ...first, generation_id: id(2) };
  for (const mode of [
    { offset: 0 },
    { offset: 12 },
    { offset: 0, prioritizeRecentLikes: true },
    { offset: 0, filters: filters({ keywords: [keywordId] }) },
    { offset: 0, captionId: id(1) },
  ]) {
    const detail = 'captionId' in mode;
    const mock = mockClient({ eventSources: detail ? [first, second] : [first, second, shared] });
    const result = await loadCaptionFeedBatch(mock.client, mode, true);
    assert.equal(result.error, undefined); assert.equal(result.eventDetailsError, undefined);
    const one = result.items.find(item => item.caption.id === id(1))!;
    assert.deepEqual(one.caption.event_sources, [{ title: first.title, url: first.url }, { title: second.title, url: second.url }]);
    assert.equal(one.caption.caption, caption(1).caption); assert.equal(one.caption.situation, caption(1).situation);
    assert.equal(one.likes, 5); assert.equal(one.dislikes, 2); assert.equal(one.myVote, -1);
    if (!detail) assert.deepEqual(result.items.find(item => item.caption.id === id(2))?.caption.event_sources, [{ title: first.title, url: first.url }]);
    const attribution = mock.requests.filter(request => request.url.pathname.endsWith('/published_event_sources'));
    assert.equal(attribution.length, 1);
    assert.deepEqual(attribution[0].body, { p_generation_ids: result.items.map(item => item.caption.id) });
    assert.ok(!JSON.stringify(attribution[0].body).includes(id(13)), 'the lookahead never requests attribution');
    assert.ok(result.items.every(item => !('prompt' in item.caption) && !('source_snapshot' in item.caption)));
    for (const request of mock.requests.filter(request => request.url.pathname.endsWith('/ai_generations'))) {
      assert.equal(request.url.searchParams.get('select'), 'id,situation,caption,style,created_at,image_path');
    }
  }
});

test('event detail setup/read failures preserve public captions, votes and the feed cursor', async () => {
  for (const options of [
    { eventSourcesMissing: true },
    { eventSourcesFailure: true },
    { eventSources: [{ generation_id: id(999), title: 'Unrelated event', url: 'https://events.columbia.edu/cal/event/foreign' }] },
  ]) {
    const mock = mockClient(options);
    const result = await loadCaptionFeedBatch(mock.client, { offset: 12 }, true);
    assert.equal(result.error, undefined); assert.equal(result.items.length, 12);
    assert.equal(result.nextOffset, 24); assert.equal(result.hasMore, true); assert.equal(result.canVote, true);
    assert.equal(result.items[0].likes, 5); assert.equal(result.items[0].myVote, -1);
    assert.equal(result.items[0].caption.caption, caption(1).caption);
    assert.ok(result.items.every(item => !item.caption.event_sources?.length));
    assert.equal(!!result.eventDetailsError, !('eventSourcesMissing' in options));
    assert.doesNotMatch(result.eventDetailsError ?? '', /Mocked|42501|Unrelated event|private/);
    assert.ok(mock.requests.every(request => request.method === 'GET' || request.url.pathname.startsWith('/rest/v1/rpc/')));
  }
});

test('campus filters use the source-first cursor and preserve the database order and attribution', async () => {
  const source = { kind: 'article', title: 'Library hours', url: 'https://www.columbiaspectator.com/news/2026/12/13/library-hours/' };
  const campusIds = thirteen.map(row => row.id).reverse();
  const complete = thirteen.map(row => ({ ...row, image_path: 'owner/photo.png' }));
  const mock = mockClient({ captions: complete, campusIds, campusSources: [{ generation_id: id(13), ...source }] });
  const active = filters({ source: 'news', topic: 'coffee', keywords: [keywordId], style: 'dry', from: '2026-12-01', to: '2026-12-13' });
  assert.deepEqual(parseCaptionFeedRequest({ offset: 12, filters: active }), { offset: 12, filters: active });
  assert.equal(parseCaptionFeedRequest({ offset: 12, filters: { ...active, source: 'article' } }), null);

  const page = await loadCaptionFeedBatch(mock.client, { offset: 12, filters: active }, true);
  assert.deepEqual(mock.requests[0].body, {
    p_kind: 'news', p_keyword_ids: [keywordId], p_text_query: 'coffee OR caffeine OR espresso OR latte', p_style: 'dry',
    p_from: '2026-12-01T00:00:00.000Z', p_to: '2026-12-13T23:59:59.999999Z', p_limit: 13, p_offset: 12,
  });
  assert.deepEqual(page.items.map(item => item.caption.id), campusIds.slice(0, 12));
  assert.deepEqual(page.items[0].caption.campus_sources, [source]);
  assert.equal(page.hasMore, true);
  assert.equal(page.nextOffset, 24);
  assert.ok(mock.requests.every(request => !request.url.pathname.endsWith('/published_event_sources')));
});

const catalogCaption = (index: number, created_at: string, style = 'dry', image_path = `owner/template-${index}.png`): Caption => (
  { ...caption(index), created_at, style, image_path }
);
const article = (meme: Caption, slug: string) => ({ generation_id: meme.id, kind: 'article', title: `Article ${slug}`, url: `https://www.columbiaspectator.com/news/2026/12/13/${slug}/` });
const event = (meme: Caption, slug: string) => ({ generation_id: meme.id, kind: 'event', title: `Event ${slug}`, url: `https://events.columbia.edu/cal/event/${slug}?guid=${slug}` });

test('same-day variety reaches candidates beyond the first page and preserves UTC day order and continuation', async () => {
  const newest = catalogCaption(101, '2026-12-14T01:00:00Z');
  const older = catalogCaption(117, '2026-12-12T23:59:00Z');
  const todayDry = Array.from({ length: 12 }, (_, n) => catalogCaption(102 + n, `2026-12-13T18:${String(30 - n).padStart(2, '0')}:00Z`, 'dry', 'owner/repeated.png'));
  const todayWholesome = catalogCaption(115, '2026-12-12T22:00:00-05:00', 'wholesome');
  const todayAbsurd = catalogCaption(116, '2026-12-13T01:00:00Z', 'absurd');
  const captions = [newest, ...todayDry, todayWholesome, todayAbsurd, older];
  const mock = mockClient({ captions, realisticPaging: true });
  const asOf = '2026-12-14T02:00:00.000Z';
  const first = await loadCaptionFeedBatch(mock.client, { filters: filters(), offset: 0, asOf }, false);
  assert.equal(first.error, undefined);
  assert.equal(first.items.length, 12);
  assert.equal(first.items[0].caption.id, newest.id);
  assert.equal(first.items[1].caption.id, todayDry[0].id);
  assert.ok(first.items.slice(2).some(item => item.caption.id === todayWholesome.id));
  assert.ok(first.items.slice(2).some(item => item.caption.id === todayAbsurd.id));
  assert.equal(first.nextOffset, 12);
  assert.equal(first.hasMore, true);

  // A meme published during the visit should not move the continuation boundary.
  const originalIds = captions.map(meme => meme.id);
  captions.push(catalogCaption(118, '2026-12-14T03:00:00Z'));
  const second = await loadCaptionFeedBatch(mock.client, { filters: filters(), offset: first.nextOffset, asOf }, false);
  assert.equal(second.error, undefined);
  assert.equal(second.hasMore, false);
  assert.equal(second.nextOffset, originalIds.length);
  const loaded = [...first.items, ...second.items].map(({ caption }) => caption);
  assert.equal(loaded.at(-1)?.id, older.id);
  assert.deepEqual(loaded.map(meme => meme.id).sort(), originalIds.sort());
  assert.deepEqual(loaded.map(meme => new Date(meme.created_at).toISOString().slice(0, 10)),
    ['2026-12-14', ...Array(14).fill('2026-12-13'), '2026-12-12']);
});

test('large days mix within each raw page and keep adjacent page memberships disjoint', async () => {
  const captions = Array.from({ length: 92 }, (_, n) => catalogCaption(501 + n, '2026-12-13T18:00:00Z', n % 3 ? 'dry' : 'absurd'));
  const rawIds = captions.map(meme => meme.id).reverse();
  const mock = mockClient({ captions, realisticPaging: true });
  const first = await loadCaptionFeedBatch(mock.client, { filters: filters(), offset: 0 }, false);
  const second = await loadCaptionFeedBatch(mock.client, { filters: filters(), offset: first.nextOffset }, false);
  for (const [index, batch] of [first, second].entries()) {
    assert.equal(batch.error, undefined);
    assert.equal(batch.hasMore, true);
    assert.equal(batch.nextOffset, (index + 1) * FEED_PAGE_SIZE);
    assert.deepEqual(batch.items.map(item => item.caption.id).sort(), rawIds.slice(index * FEED_PAGE_SIZE, batch.nextOffset).sort());
    assert.notEqual(batch.items[0].caption.style, batch.items[1].caption.style);
  }
});

test('keyword feeds keep their selected cohort when same-day candidates come from the continuation', async () => {
  const matching = Array.from({ length: 12 }, (_, n) => catalogCaption(201 + n, `2026-12-13T17:${String(25 - n).padStart(2, '0')}:00Z`, 'dry', 'owner/repeated.png'));
  const alternate = catalogCaption(215, '2026-12-13T07:00:00Z', 'absurd');
  const unmatched = catalogCaption(216, '2026-12-13T17:40:00Z', 'wholesome');
  const expected = [...matching, alternate].map(meme => meme.id);
  const mock = mockClient({ captions: [...matching, alternate, unmatched], keywordIds: expected, realisticPaging: true });
  const selected = filters({ keywords: [keywordId], from: '2026-12-13', to: '2026-12-13' });
  const first = await loadCaptionFeedBatch(mock.client, { filters: selected, offset: 0 }, false);
  assert.equal(first.error, undefined);
  assert.equal(first.hasMore, true);
  assert.ok(first.items.some(item => item.caption.id === alternate.id));
  const last = await loadCaptionFeedBatch(mock.client, { filters: selected, offset: first.nextOffset }, false);
  assert.equal(last.error, undefined);
  assert.equal(last.hasMore, false);
  assert.deepEqual([...first.items, ...last.items].map(item => item.caption.id).sort(), expected.sort());
  assert.ok(mock.requests.filter(request => request.url.pathname.endsWith('/personal_keyword_caption_feed'))
    .every(request => JSON.stringify(request.body?.p_keyword_ids) === JSON.stringify([keywordId])));
});

test('an explicit style filter still spaces repeated image templates', async () => {
  const latest = catalogCaption(221, '2026-12-13T19:00:00Z', 'dry', 'owner/shared.png');
  const sameTemplate = catalogCaption(222, '2026-12-13T18:00:00Z', 'dry', 'owner/shared.png');
  const anotherTemplate = catalogCaption(223, '2026-12-13T17:00:00Z');
  const differentStyle = catalogCaption(224, '2026-12-13T20:00:00Z', 'absurd');
  const mock = mockClient({ captions: [latest, sameTemplate, anotherTemplate, differentStyle], realisticPaging: true });
  const result = await loadCaptionFeedBatch(mock.client, { filters: filters({ style: 'dry' }), offset: 0 }, false);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.items.map(item => item.caption.id), [latest.id, anotherTemplate.id, sameTemplate.id]);
});

test('Columbia Now interleaves source kinds and dedicated views keep their cohort and space repeated stories', async () => {
  const latest = catalogCaption(301, '2026-12-13T19:00:00Z');
  const duplicate = catalogCaption(302, '2026-12-13T18:00:00Z');
  const otherArticle = catalogCaption(303, '2026-12-13T16:00:00Z');
  const campusEvent = catalogCaption(304, '2026-12-13T14:00:00Z', 'absurd');
  const olderEvent = catalogCaption(305, '2026-12-12T22:00:00Z', 'dry');
  const captions = [latest, duplicate, otherArticle, campusEvent, olderEvent];
  const newsIds = [latest, duplicate, otherArticle].map(meme => meme.id);
  const eventIds = [campusEvent, olderEvent].map(meme => meme.id);
  const mock = mockClient({ captions, realisticPaging: true,
    campusIdsBySource: { campus: [...newsIds, ...eventIds], news: newsIds, events: eventIds },
    campusSources: [article(latest, 'library'), article(duplicate, 'library'), article(otherArticle, 'dining'), event(campusEvent, 'concert'), event(olderEvent, 'workshop')],
  });
  for (const source of ['campus', 'news', 'events'] as const) {
    const result = await loadCaptionFeedBatch(mock.client, { filters: filters({ source }), offset: 0 }, false);
    assert.equal(result.error, undefined);
    assert.equal(result.hasMore, false);
    const displayed = result.items.map(item => item.caption.id);
    if (source === 'campus') {
      assert.deepEqual(displayed.slice(0, 2), [latest.id, campusEvent.id]);
      assert.equal(displayed.at(-1), olderEvent.id);
      assert.deepEqual(displayed.slice().sort(), captions.map(meme => meme.id).sort());
    } else if (source === 'news') {
      assert.deepEqual(displayed, [latest.id, otherArticle.id, duplicate.id]);
    } else {
      assert.deepEqual(displayed, eventIds);
    }
  }
  for (const source of ['campus', 'news', 'events']) {
    assert.ok(mock.requests.some(request => request.url.pathname.endsWith('/personal_campus_caption_feed') && request.body?.p_kind === source));
  }
});

test('Columbia Now preview gives both sources a same-day spot and enriches only visible votes', async () => {
  const news = Array.from({ length: 14 }, (_, n) => catalogCaption(401 + n, `2026-12-13T20:${String(35 - n).padStart(2, '0')}:00Z`));
  for (const sameDay of [true, false]) {
    const campusEvent = catalogCaption(420, sameDay ? '2026-12-13T05:00:00Z' : '2026-12-12T20:00:00Z', 'wholesome');
    const mock = mockClient({ captions: [...news, campusEvent], realisticPaging: true,
      campusIdsBySource: { news: news.map(meme => meme.id), events: [campusEvent.id] },
      campusSources: [...news.map((meme, n) => article(meme, `story-${n}`)), event(campusEvent, 'concert')],
    });
    const result = await feed.loadColumbiaNowPreview(mock.client, true);
    assert.equal(result.length, 4);
    assert.equal(result[0].caption.id, news[0].id);
    assert.equal(result.some(item => item.caption.id === campusEvent.id), sameDay);
    const candidateReads = mock.requests.filter(request => request.url.pathname.endsWith('/personal_campus_caption_feed'));
    assert.deepEqual(candidateReads.map(request => request.body?.p_kind).sort(), ['events', 'news']);
    assert.ok(candidateReads.every(request => request.body?.p_offset === 0 && request.body?.p_limit === FEED_PAGE_SIZE + 1));
    const visibleIds = result.map(item => item.caption.id).sort();
    const voteCounts = mock.requests.find(request => request.url.pathname.endsWith('/caption_vote_counts'));
    assert.deepEqual((voteCounts?.body?.generation_ids as string[]).slice().sort(), visibleIds);
    const ownVotes = mock.requests.find(request => request.url.pathname.endsWith('/caption_votes'));
    assert.deepEqual(ownVotes?.url.searchParams.get('generation_id')?.slice(4, -1).split(',').sort(), visibleIds);
  }
});

test('monthly leaders appear in score order and only visible highlights get card details', async () => {
  const current = [
    catalogCaption(601, '2026-12-13T16:00:00Z'),
    catalogCaption(602, '2026-12-13T15:00:00Z', 'absurd'),
    catalogCaption(603, '2026-12-12T16:00:00Z'),
    catalogCaption(604, '2026-12-11T16:00:00Z', 'wholesome'),
    catalogCaption(605, '2026-12-10T16:00:00Z'),
    catalogCaption(606, '2026-11-30T19:00:00-05:00'),
  ];
  const older = catalogCaption(607, '2026-11-30T18:59:59-05:00');
  const future = catalogCaption(608, '2026-12-13T18:00:00Z');
  const asOf = '2026-12-13T17:00:00.000Z';
  const scores = { [id(601)]: 0, [id(602)]: 3, [id(603)]: 9, [id(604)]: -1,
    [id(605)]: 4, [id(606)]: 5, [older.id]: 20, [future.id]: 30 };
  const mock = mockClient({ captions: [...current, older, future], scores, realisticPaging: true });

  const highlights = await feed.loadMonthlyMemeHighlights(mock.client, asOf, true);
  const visible = [id(603), id(606), id(605), id(602)];
  assert.deepEqual(highlights.map(item => item.caption.id), visible);
  assert.ok(highlights.every(item => Number.isFinite(item.likes) && Number.isFinite(item.dislikes)));
  const candidates = mock.requests.find(request => request.url.pathname.endsWith('/ai_generations'));
  assert.deepEqual(candidates?.url.searchParams.getAll('created_at'), ['gte.2026-12-01T00:00:00.000Z', `lte.${asOf}`]);
  const scoreReads = mock.requests.filter(request => request.url.pathname.endsWith('/caption_scores'));
  assert.deepEqual(scoreReads.flatMap(request => request.body?.generation_ids).sort(), current.map(meme => meme.id).sort());
  const counts = mock.requests.filter(request => request.url.pathname.endsWith('/caption_vote_counts'));
  assert.deepEqual(counts.map(request => request.body?.generation_ids), [visible]);
  const ownVotes = mock.requests.filter(request => request.url.pathname.endsWith('/caption_votes'));
  assert.deepEqual(ownVotes.map(request => request.url.searchParams.get('generation_id')), [`in.(${visible.join(',')})`]);
});

test('monthly leader failures and zero scores leave the regular feed available', async () => {
  const asOf = '2026-12-13T22:00:00.000Z';
  for (const options of [{}, { fail: 'scores' as const }]) {
    const mock = mockClient({ ...options, realisticPaging: true });
    assert.deepEqual(await feed.loadMonthlyMemeHighlights(mock.client, asOf, false), []);
    const page = await loadCaptionFeedBatch(mock.client, { offset: 0, filters: filters(), asOf }, false);
    assert.equal(page.error, undefined);
    assert.equal(page.items.length, FEED_PAGE_SIZE);
  }
});

test('highlight exclusions are applied before the chronological cursor and same-day reread', async () => {
  const current = Array.from({ length: 26 }, (_, index) => catalogCaption(701 + index,
    `2026-12-12T16:${String(59 - index).padStart(2, '0')}:00Z`, index % 4 === 0 ? 'absurd' : 'dry'));
  const older = catalogCaption(727, '2026-11-30T16:00:00Z');
  const promoted = [current[24].id, current[0].id, current[1].id, current[18].id];
  const scores = Object.fromEntries(promoted.map((memeId, index) => [memeId, 12 - index]));
  const captions = [...current, older];
  const mock = actionHarness({ captions, scores, realisticPaging: true });
  const asOf = '2026-12-13T17:00:00.000Z';
  const highlights = await feed.loadMonthlyMemeHighlights(mock.client, asOf, false);
  const excludeIds = highlights.map(item => item.caption.id);
  assert.deepEqual(excludeIds, promoted);

  const firstRequest = mock.requests.length;
  const request = { filters: filters(), asOf, excludeIds };
  const first = await loadCaptionFeedBatch(mock.client, { ...request, offset: 0 }, false);
  assert.equal(first.error, undefined);
  assert.equal(first.items.length, FEED_PAGE_SIZE);
  assert.equal(first.nextOffset, FEED_PAGE_SIZE);
  assert.equal(first.hasMore, true);

  // Ranking changes or posts made after the visit must not move the continuation.
  scores[current[25].id] = 99;
  captions.push(catalogCaption(728, '2026-12-13T18:00:00Z'));
  const last = await mock.get({ ...request, offset: first.nextOffset });
  assert.equal(last.error, undefined);
  assert.equal(last.hasMore, false);
  const regular = [...first.items, ...last.items].map(item => item.caption.id);
  const expected = [...current, older].map(meme => meme.id).filter(memeId => !promoted.includes(memeId));
  assert.deepEqual(regular.slice().sort(), expected.sort());
  assert.equal(regular.at(-1), older.id);
  assert.equal(last.nextOffset, expected.length);

  const continuationRequests = mock.requests.slice(firstRequest);
  const captionReads = continuationRequests.filter(entry => entry.url.pathname.endsWith('/ai_generations'));
  assert.ok(captionReads.length > 2, 'both ranges and the complete same-day group must honor exclusions');
  assert.ok(captionReads.every(entry => entry.url.searchParams.get('id') === `not.in.(${promoted.join(',')})`));
  assert.ok(continuationRequests.every(entry => !entry.url.pathname.endsWith('/caption_scores')));
});

test('monthly highlights only apply to the first default All memes page', async () => {
  assert.equal(feed.shouldShowMonthlyHighlights(), true);
  assert.equal(feed.shouldShowMonthlyHighlights(filters()), true);
  const otherViews = [
    filters({ source: 'campus' }), filters({ source: 'news' }), filters({ source: 'events' }),
    filters({ keywords: [keywordId] }), filters({ topic: 'coffee' }), filters({ style: 'dry' }),
    filters({ from: '2026-12-11' }), filters({ to: '2026-12-12' }), filters({ page: 2 }),
  ];
  const included = catalogCaption(801, '2026-12-11T16:00:00Z');
  for (const view of otherViews) {
    assert.equal(feed.shouldShowMonthlyHighlights(view), false);
    const mock = mockClient({ captions: [included], realisticPaging: true, campusIds: [included.id] });
    const page = await loadCaptionFeedBatch(mock.client, { filters: view, offset: 0, excludeIds: [included.id] }, false);
    assert.equal(page.error, undefined);
    assert.deepEqual(page.items.map(item => item.caption.id), [included.id]);
    assert.ok(mock.requests.every(request => !request.url.pathname.endsWith('/caption_scores')));
  }
});
