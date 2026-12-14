import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { loadMonthlyMemeLeaderIds, MONTHLY_HIGHLIGHT_LIMIT } from '../lib/monthly-meme-ranking';

type Fixture = {
  id: string;
  created_at: string;
  style: string;
  image_path: string | null;
  score: number;
};

const asOf = '2026-12-13T20:30:00.000Z';
const december = '2026-12-01T00:00:00.000Z';
const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
function meme(number: number, score: number, fields: Partial<Fixture> = {}): Fixture {
  return { id: id(number), created_at: '2026-12-12T12:00:00.000Z', style: 'dry', image_path: null, score, ...fields };
}

function clientFor(fixtures: Fixture[], faults: { failCandidateOffset?: number; missingScoreId?: string } = {}) {
  const candidateQueries: URL[] = [];
  const scoreBatches: string[][] = [];
  const client = createClient('https://monthly-feed.test', 'mock-publishable-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/rest/v1/ai_generations') {
        assert.equal(init?.method, 'GET');
        candidateQueries.push(url);
        const offset = Number(url.searchParams.get('offset') ?? 0);
        if (offset === faults.failCandidateOffset) return Response.json({ code: '42703' }, { status: 400 });
        const limit = Number(url.searchParams.get('limit'));
        const [lower, upper] = url.searchParams.getAll('created_at');
        assert.match(lower, /^gte\./);
        assert.match(upper, /^lte\./);
        const matching = fixtures.filter(meme => Date.parse(meme.created_at) >= Date.parse(lower.slice(4))
          && Date.parse(meme.created_at) <= Date.parse(upper.slice(4)));
        matching.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id.localeCompare(a.id));
        return Response.json(matching.slice(offset, offset + limit).map(({ id, created_at, style, image_path }) => (
          { id, created_at, style, image_path }
        )));
      }

      assert.equal(url.pathname, '/rest/v1/rpc/caption_scores');
      const { generation_ids: ids } = JSON.parse(String(init?.body)) as { generation_ids: string[] };
      assert.ok(ids.length > 0 && ids.length <= 100);
      scoreBatches.push(ids);
      return Response.json(ids.flatMap(generation_id => {
        if (generation_id === faults.missingScoreId) return [];
        const match = fixtures.find(row => row.id === generation_id);
        assert.ok(match, `unexpected generation ${generation_id}`);
        return [{ generation_id, score: String(match.score) }];
      }));
    } },
  });
  return { client, candidateQueries, scoreBatches };
}

test('ranked highlights follow positive scores and mix equal scores on the same UTC posted day', async () => {
  const mock = clientFor([
    meme(10, 99, { created_at: '2026-11-30T23:59:59.000Z' }),
    meme(9, 98, { created_at: '2026-12-13T20:30:01.000Z' }),
    meme(8, -3),
    meme(7, 12, { created_at: december }),
    meme(6, 4, { image_path: 'same-template.png' }),
    meme(5, 4, { image_path: 'same-template.png' }),
    meme(4, 4, { style: 'absurd', image_path: 'another-template.png' }),
    meme(3, 4, { style: 'wholesome', created_at: '2026-12-11T23:59:59.000Z' }),
    meme(2, 0),
  ]);

  assert.deepEqual(await loadMonthlyMemeLeaderIds(mock.client, asOf), [id(7), id(6), id(4), id(5)]);
  assert.equal(MONTHLY_HIGHLIGHT_LIMIT, 4);
  const [query] = mock.candidateQueries;
  assert.equal(query.searchParams.get('select'), 'id,created_at,style,image_path');
  assert.equal(query.searchParams.get('order'), 'created_at.desc,id.desc');
  assert.deepEqual(query.searchParams.getAll('created_at'), [`gte.${december}`, `lte.${asOf}`]);
  assert.equal(mock.scoreBatches[0].includes(id(10)), false);
  assert.equal(mock.scoreBatches[0].includes(id(9)), false);
});

test('the month boundary follows the UTC date used on meme cards', async () => {
  const mock = clientFor([
    meme(1, 10, { created_at: '2026-12-31T23:59:59.000Z' }),
    meme(2, 1, { created_at: '2027-01-01T00:29:59.000Z' }),
    meme(3, 2, { created_at: '2027-01-01T00:30:01.000Z' }),
  ]);
  assert.deepEqual(await loadMonthlyMemeLeaderIds(mock.client, '2026-12-31T19:30:00-05:00'), [id(2)]);
  assert.deepEqual(mock.candidateQueries[0].searchParams.getAll('created_at'), [
    'gte.2027-01-01T00:00:00.000Z', 'lte.2027-01-01T00:30:00.000Z',
  ]);
});

test('a winner found past the first candidate page is still ranked, using bounded public score batches', async () => {
  const mock = clientFor(Array.from({ length: 525 }, (_, i) => meme(i + 1, i === 0 ? 11 : 0)));
  assert.deepEqual(await loadMonthlyMemeLeaderIds(mock.client, asOf), [id(1)]);
  assert.deepEqual(mock.candidateQueries.map(query => Number(query.searchParams.get('offset'))), [0, 500]);
  assert.deepEqual(mock.scoreBatches.map(ids => ids.length).sort((a, b) => b - a), [100, 100, 100, 100, 100, 25]);
  assert.equal(new Set(mock.scoreBatches.flat()).size, 525);
});

test('incomplete candidate or score reads suppress the whole ranking', async () => {
  const fixtures = Array.from({ length: 501 }, (_, i) => meme(i + 1, i + 1));
  for (const faults of [{ failCandidateOffset: 500 }, { missingScoreId: id(1) }]) {
    assert.deepEqual(await loadMonthlyMemeLeaderIds(clientFor(fixtures, faults).client, asOf), []);
  }
});

test('an invalid cutoff does not query Supabase, and zero or negative totals do not earn highlights', async () => {
  const mock = clientFor([meme(1, 0), meme(2, -1)]);
  assert.deepEqual(await loadMonthlyMemeLeaderIds(mock.client, 'invalid'), []);
  assert.equal(mock.candidateQueries.length, 0);
  assert.deepEqual(await loadMonthlyMemeLeaderIds(mock.client, asOf), []);
});
