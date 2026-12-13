import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as pagination from '../lib/comment-pagination';
import { COMMENT_PAGE_SIZE, commentCursorFilter, commentPage, parseCommentCursor, type CommentCursor } from '../lib/comment-pagination';
import type { getCaptionComments } from '../app/captions/actions';
import type { TelemetryEvent } from '../lib/telemetry';

const generationId = '22222222-2222-4222-8222-222222222222';
const userId = '11111111-1111-4111-8111-111111111111';
const id = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const cursor: CommentCursor = { createdAt: '2026-12-09T12:00:00.123456+00:00', id: id(10) };

test('cursor parsing preserves PostgreSQL microseconds and timezone offsets', () => {
  assert.equal(parseCommentCursor(null), null);
  for (const createdAt of [cursor.createdAt, '2026-12-09T12:00:00Z', '2024-02-29T23:59:59.000001-05:00', '2026-12-09T12:00:00+14:00']) {
    assert.deepEqual(parseCommentCursor({ ...cursor, createdAt }), { ...cursor, createdAt });
  }
  assert.equal(parseCommentCursor(cursor)?.createdAt, '2026-12-09T12:00:00.123456+00:00');
});

test('cursor parsing rejects offsets, invalid dates, and raw-filter injection', () => {
  for (const invalid of [undefined, 0, 10, [], {}, { id: cursor.id }, { createdAt: cursor.createdAt },
    { ...cursor, id: 'not-a-uuid' }, { ...cursor, id: cursor.id + ',id.not.is.null' }]) {
    assert.equal(parseCommentCursor(invalid), undefined);
  }
  for (const createdAt of ['', '2026-12-09', '2026-12-09T12:00:00', '2026-02-29T12:00:00Z',
    '2026-02-30T12:00:00Z', '2026-13-01T12:00:00Z', '2026-12-09T24:00:00Z',
    '2026-12-09T12:60:00Z', '2026-12-09T12:00:60Z', '2026-12-09T12:00:00+25:00',
    '2026-12-09T12:00:00+14:30', '2026-12-09T12:00:00.1234567Z',
    '2026-12-09T12:00:00Z),id.not.is.null', ' 2026-12-09T12:00:00Z']) {
    assert.equal(parseCommentCursor({ ...cursor, createdAt }), undefined, createdAt);
  }
});

test('the cursor filter applies both tuple comparisons without timestamp conversion', () => {
  assert.equal(commentCursorFilter(cursor),
    `created_at.lt.2026-12-09T12:00:00.123456+00:00,and(created_at.eq.2026-12-09T12:00:00.123456+00:00,id.lt.${cursor.id})`);
  assert.throws(() => commentCursorFilter({ ...cursor, id: 'unsafe,filter' }), /Invalid comment cursor/);
});

type CommentRow = { id: string; generation_id: string; content: string; created_at: string };
const row = (index: number, created_at = '2026-12-09T12:00:00.123456+00:00'): CommentRow => ({
  id: id(index), generation_id: generationId, content: `Comment ${index}`, created_at,
});

test('ten returned comments use the tenth row as the cursor and never expose the lookahead', () => {
  const rows = Array.from({ length: 11 }, (_, index) => row(20 - index));
  const page = commentPage(rows);
  assert.equal(COMMENT_PAGE_SIZE, 10);
  assert.equal(page.comments.length, 10);
  assert.deepEqual(page.nextCursor, { createdAt: rows[9].created_at, id: rows[9].id });
  assert.equal(page.hasMore, true);
  assert.equal(rows.length, 11, 'pagination must not mutate the database result');
  assert.equal(page.comments.some(comment => comment.id === rows[10].id), false);
});

test('empty and final ten-comment batches cannot claim a following page', () => {
  for (const size of [0, 1, 9, 10]) {
    const rows = Array.from({ length: size }, (_, index) => row(index));
    assert.deepEqual(commentPage(rows), { comments: rows, hasMore: false, nextCursor: null });
  }
});

// Execute the actual server-action source with local dependency replacements.
// This avoids Next's request context while every Supabase request is intercepted.
// Telemetry is replaced too, so the tests cannot write fixtures or live metrics.
const actionCode = ts.transpileModule(
  readFileSync(resolve(__dirname, '../app/captions/actions.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;

function micros(value: string): bigint {
  const fraction = /\.(\d+)(?=Z|[+-]\d{2}:\d{2}$)/.exec(value)?.[1] ?? '';
  const wholeSeconds = value.replace(/\.\d+(?=Z|[+-]\d{2}:\d{2}$)/, '');
  return BigInt(Date.parse(wholeSeconds)) * BigInt(1000) + BigInt(fraction.padEnd(6, '0'));
}

function actionHarness(initialRows: CommentRow[], options: { signedIn?: boolean; fail?: 'comments' | 'counts' | 'own-likes' } = {}) {
  const rows = [...initialRows];
  const requests: { url: URL; method: string; body: unknown }[] = [];
  const events: TelemetryEvent[] = [];
  let clientCalls = 0, userCalls = 0;
  const client = createClient('https://pagination-test.supabase.co', 'mock-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input)), method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      requests.push({ url, method, body });
      const fail = () => Response.json({ code: '42501', message: 'Mocked access denied' }, { status: 403 });
      if (url.pathname === '/rest/v1/caption_comments') {
        assert.equal(method, 'GET');
        assert.equal(url.searchParams.get('select'), 'id,generation_id,content,created_at');
        assert.equal(url.searchParams.get('generation_id'), `eq.${generationId}`);
        assert.equal(url.searchParams.get('order'), 'created_at.desc,id.desc');
        assert.equal(url.searchParams.get('limit'), '11');
        assert.equal(url.searchParams.has('offset'), false);
        if (options.fail === 'comments') return fail();
        let selected = [...rows].sort((a, b) => {
          const aTime = micros(a.created_at), bTime = micros(b.created_at);
          return aTime === bTime ? b.id.localeCompare(a.id) : aTime > bTime ? -1 : 1;
        });
        const filter = url.searchParams.get('or');
        if (filter) {
          const parts = /^\(created_at\.lt\.([^,]+),and\(created_at\.eq\.([^,]+),id\.lt\.([0-9a-f-]+)\)\)$/i.exec(filter);
          assert.ok(parts, `unexpected keyset expression: ${filter}`);
          assert.equal(parts[1], parts[2], 'both tuple comparisons must share one timestamp');
          const beforeTime = micros(parts[1]), beforeId = parts[3];
          selected = selected.filter(comment => micros(comment.created_at) < beforeTime ||
            (micros(comment.created_at) === beforeTime && comment.id < beforeId));
        }
        return Response.json(selected.slice(0, 11));
      }
      if (url.pathname === '/rest/v1/rpc/caption_comment_like_counts') {
        assert.equal(method, 'POST');
        assert.ok(body.comment_ids.length <= 10, 'only visible comments may be enriched');
        if (options.fail === 'counts') return fail();
        return Response.json(body.comment_ids.map((comment_id: string) => ({ comment_id, likes: 3 })));
      }
      assert.equal(url.pathname, '/rest/v1/caption_comment_likes', 'unexpected network destination');
      assert.equal(method, 'GET', 'the action must never write comment reactions');
      assert.equal(url.searchParams.get('select'), 'comment_id');
      if (options.fail === 'own-likes') return fail();
      const ids = url.searchParams.get('comment_id')!.slice(4, -1).split(',');
      assert.ok(ids.length <= 10, 'the lookahead must not enter the own-like lookup');
      return Response.json(ids.slice(0, 1).map(comment_id => ({ comment_id })));
    } },
  });
  client.auth.getUser = async () => {
    userCalls++;
    return { data: { user: options.signedIn ? { id: userId } : null }, error: null } as never;
  };
  const dependencies: Record<string, unknown> = {
    'next/headers': { cookies: async () => ({}) },
    '@/utils/supabase/server': { createClient: () => { clientCalls++; return client; } },
    '@/lib/ai/captions': { parseVote: () => { throw new Error('Unexpected vote action'); } },
    '@/lib/telemetry': { measurePersonalAction: async (_route: string, execute: () => Promise<unknown>) => execute(), recordTelemetry: async (event: TelemetryEvent) => { events.push(event); } },
    '@/lib/comment-pagination': pagination,
  };
  const actionModule = { exports: {} as { getCaptionComments: typeof getCaptionComments } };
  const execute = new Function('require', 'module', 'exports', actionCode);
  execute((name: string) => {
    assert.ok(Object.hasOwn(dependencies, name), `unexpected action dependency: ${name}`);
    return dependencies[name];
  }, actionModule, actionModule.exports);
  return { rows, requests, events, get: actionModule.exports.getCaptionComments,
    clientCalls: () => clientCalls, userCalls: () => userCalls };
}

test('the server returns ten enriched comments and enriches neither lookahead nor unrelated records', async () => {
  const harness = actionHarness(Array.from({ length: 11 }, (_, index) => row(20 - index)), { signedIn: true });
  const result = await harness.get(generationId);
  assert.equal(result.comments?.length, 10);
  assert.equal(result.hasMore, true);
  assert.deepEqual(result.nextCursor, { createdAt: cursor.createdAt, id: id(11) });
  assert.equal(result.comments?.[0].likes, 3);
  assert.equal(result.comments?.[0].likedByMe, true);
  assert.equal(result.comments?.[1].likedByMe, false);
  const countRequest = harness.requests.find(request => request.url.pathname.endsWith('caption_comment_like_counts'))!;
  assert.deepEqual(countRequest.body, { comment_ids: result.comments?.map(comment => comment.id) });
  assert.equal(harness.events[0].route, 'comments.list');
  assert.equal(harness.events[0].method, 'SERVER_ACTION');
  assert.equal(harness.events[0].success, true);
});

test('keyset scrolling keeps every original comment once when a new comment arrives between fetches', async () => {
  const originals = [
    ...Array.from({ length: 15 }, (_, index) => row(index + 1)),
    ...Array.from({ length: 10 }, (_, index) => row(index + 16, `2026-12-09T12:00:00.${123455 - index}+00:00`)),
  ];
  const harness = actionHarness(originals);
  const first = await harness.get(generationId);
  assert.equal(first.comments?.length, 10);
  assert.ok(first.nextCursor);
  harness.rows.push(row(100, '2026-12-09T12:00:01.000001+00:00'));
  const second = await harness.get(generationId, first.nextCursor);
  assert.equal(second.comments?.length, 10);
  assert.ok(second.nextCursor);
  const third = await harness.get(generationId, second.nextCursor);
  assert.equal(third.comments?.length, 5);
  assert.equal(third.hasMore, false);
  assert.equal(third.nextCursor, null);
  const loadedIds = [...first.comments!, ...second.comments!, ...third.comments!].map(comment => comment.id);
  assert.equal(new Set(loadedIds).size, 25, 'new comments must not shift the next page and duplicate a prior item');
  assert.deepEqual([...loadedIds].sort(), originals.map(comment => comment.id).sort());
  const commentRequests = harness.requests.filter(request => request.url.pathname.endsWith('/caption_comments'));
  assert.equal(commentRequests[1].url.searchParams.get('or'), `(${commentCursorFilter(first.nextCursor)})`);
  assert.equal(commentRequests[2].url.searchParams.get('or'), `(${commentCursorFilter(second.nextCursor)})`);
  assert.equal(harness.requests.some(request => request.url.pathname.endsWith('/caption_comment_likes')), false, 'guests must not request private own-like data');
});

test('a microsecond cursor includes earlier comments in the same millisecond', async () => {
  const harness = actionHarness([
    row(1, '2026-12-09T12:00:00.123455+00:00'),
    row(2, '2026-12-09T12:00:00.123456+00:00'),
    row(3, '2026-12-09T12:00:00.123457+00:00'),
  ]);
  const result = await harness.get(generationId, { createdAt: cursor.createdAt, id: id(2) });
  assert.deepEqual(result.comments?.map(comment => comment.id), [id(1)]);
  assert.equal(result.hasMore, false);
  assert.equal(result.nextCursor, null);
});

test('empty pages stop immediately without authentication or heart-count queries', async () => {
  const harness = actionHarness([]);
  assert.deepEqual(await harness.get(generationId), { comments: [], hasMore: false, nextCursor: null });
  assert.equal(harness.requests.length, 1);
  assert.equal(harness.userCalls(), 0);
});

test('invalid cursor or generation input never reaches Supabase and retains validation telemetry', async () => {
  const harness = actionHarness([]);
  for (const [generation, before] of [[generationId, 10], [generationId, { ...cursor, createdAt: 'unsafe)' }], ['bad-id', null]] as const) {
    const result = await harness.get(generation, before as CommentCursor | null);
    assert.equal(result.error, 'Invalid comment request.');
  }
  assert.equal(harness.clientCalls(), 0);
  assert.equal(harness.requests.length, 0);
  assert.equal(harness.events.length, 3);
  assert.ok(harness.events.every(event => event.route === 'comments.list' && !event.success && event.errorCategory === 'validation'));
});

test('database and enrichment failures return errors without a successful continuation cursor', async () => {
  for (const fail of ['comments', 'counts', 'own-likes'] as const) {
    const harness = actionHarness(Array.from({ length: 11 }, (_, index) => row(index + 1)), { signedIn: true, fail });
    const result = await harness.get(generationId);
    assert.ok(result.error);
    assert.equal(result.comments, undefined);
    assert.equal(result.nextCursor, undefined);
    assert.equal(harness.events[0].success, false);
    assert.equal(harness.events[0].errorCategory, 'database');
    if (fail === 'comments') assert.equal(harness.requests.length, 1);
  }
});
