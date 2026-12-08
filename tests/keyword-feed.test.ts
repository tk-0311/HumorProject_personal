import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { loadKeywordCaptionIds } from '../lib/meme-keywords';
import { parseMemeFilters } from '../lib/meme-search';

const keyword = { id: '11111111-1111-4111-8111-111111111111', name: 'Academics', sort_order: 0 };
const captionIds = Array.from({ length: 31 }, (_, index) => `22222222-2222-4222-8222-${String(index).padStart(12, '0')}`);

test('keyword search passes UUID strings to the caption query and keeps the extra result for pagination', async () => {
  const paths: string[] = [];
  const client = createClient('https://project.supabase.co', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input));
      paths.push(url.pathname);
      if (url.pathname === '/rest/v1/rpc/personal_keyword_caption_feed') {
        assert.deepEqual(JSON.parse(String(init?.body)), {
          p_keyword_ids: [keyword.id], p_text_query: null, p_style: null,
          p_from: null, p_to: null, p_limit: 31, p_offset: 30,
        });
        return Response.json(captionIds.map(id => ({ id })));
      }
      assert.equal(url.pathname, '/rest/v1/ai_generations');
      assert.equal(url.searchParams.get('id'), `in.(${captionIds.slice(0, 30).join(',')})`);
      return Response.json(captionIds.slice(0, 30).map(id => ({ id })));
    } },
  });
  const { filters } = parseMemeFilters({ keyword: keyword.id, page: '2' }, [keyword]);
  const result = await loadKeywordCaptionIds(client, filters, 30);
  assert.equal(result.error, null);
  assert.equal(result.hasMore, true);
  const captions = await client.from('ai_generations').select('id').in('id', result.ids);
  assert.equal(captions.error, null);
  assert.equal(captions.data?.length, 30);
  assert.deepEqual(paths, ['/rest/v1/rpc/personal_keyword_caption_feed', '/rest/v1/ai_generations']);
});

test('empty keyword results and RPC errors do not produce caption IDs or another page', async () => {
  for (const fail of [false, true]) {
    const client = createClient('https://project.supabase.co', 'test-key', {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: async () => fail
        ? Response.json({ code: '42501', message: 'Denied' }, { status: 403 })
        : Response.json([]) },
    });
    const { filters } = parseMemeFilters({ keyword: keyword.id }, [keyword]);
    const result = await loadKeywordCaptionIds(client, filters, 30);
    assert.deepEqual(result.ids, []);
    assert.equal(result.hasMore, false);
    assert.equal(result.error?.code ?? null, fail ? '42501' : null);
  }
});
