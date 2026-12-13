import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as feed from '../lib/caption-feed';
import * as memeKeywords from '../lib/meme-keywords';
import { FEED_PAGE_SIZE, MAX_FEED_OFFSET, loadCaptionFeedBatch, parseCaptionFeedRequest, type MoreCaptionFeedInput } from '../lib/caption-feed';
import { memeTopicFilter, type MemeFilters } from '../lib/meme-search';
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
  fail?: 'captions' | 'keywords' | 'catalog' | 'counts' | 'votes' | 'ranked';
  rankedMissing?: boolean;
  eventSources?: unknown;
  eventSourcesMissing?: boolean;
  eventSourcesFailure?: boolean;
};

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
      if (url.pathname === '/rest/v1/ai_generations') {
        assert.equal(method, 'GET', 'feed queries must never mutate captions');
        if (options.fail === 'captions') return error();
        let rows = options.captions ?? thirteen;
        const selectedId = url.searchParams.get('id');
        if (selectedId?.startsWith('eq.')) rows = rows.filter(row => row.id === selectedId.slice(3));
        if (selectedId?.startsWith('in.(')) {
          const ids = selectedId.slice(4, -1).split(',');
          rows = rows.filter(row => ids.includes(row.id));
        }
        return Response.json(rows);
      }
      assert.equal(method, url.pathname.endsWith('/caption_votes') ? 'GET' : 'POST');
      if (url.pathname === '/rest/v1/rpc/personal_keyword_caption_feed') {
        if (options.fail === 'keywords') return error();
        return Response.json((options.keywordIds ?? thirteen.map(row => row.id)).map(id => ({ id })));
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
      if (url.pathname === '/rest/v1/rpc/caption_vote_counts') {
        if (options.fail === 'counts') return error();
        const ids = body?.generation_ids as string[];
        assert.ok(ids.length <= 12, 'the lookahead must never reach enrichment');
        return Response.json(ids.map(generation_id => ({ generation_id, likes: '5', dislikes: '2' })));
      }
      if (url.pathname === '/rest/v1/rpc/published_event_sources') {
        if (options.eventSourcesMissing) return error('PGRST202');
        if (options.eventSourcesFailure) return error();
        return Response.json(options.eventSources ?? []);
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
  assert.deepEqual(mock.requests[1].body, { generation_ids: thirteen.slice(0, 12).map(row => row.id) });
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
  const mock = mockClient({ captions: thirteen.slice(1).reverse() });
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
