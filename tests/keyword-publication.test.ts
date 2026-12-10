import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { publishWithKeywords } from '../lib/ai/publish-with-keywords';
import { classifyMemeKeywords } from '../lib/ai/meme-keyword-client';
import { verifyServiceRequest } from '../lib/ai/service-signature';

const draftId = '11111111-1111-4111-8111-111111111111';
const generationId = '22222222-2222-4222-8222-222222222222';
const keywordId = '33333333-3333-4333-8333-333333333333';
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);

test('publication classifies the selected saved caption and photo, then saves its tags atomically', async t => {
  process.env.AI_MODEL_ENCRYPTION_KEY = 'ab'.repeat(32);
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const request = new Request(input, init);
    assert.equal(new URL(request.url).pathname, '/api/v1/meme-keywords');
    const raw = String(init.body);
    assert.equal(verifyServiceRequest(request, raw), 'user-token');
    assert.deepEqual(JSON.parse(raw), {
      version: 1, surface: 'humor_project', caption: 'The selected ninth caption',
      image: { mime_type: 'image/png', base64: Buffer.from(png).toString('base64') },
    });
    calls.push('classify');
    return Response.json({ version: 1, keyword_ids: [keywordId] });
  });
  const client = createClient('https://project.supabase.co', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input));
      calls.push(url.pathname);
      if (url.pathname.endsWith('/personal_meme_publication_context')) {
        assert.deepEqual(JSON.parse(String(init?.body)), { p_draft_id: draftId, p_choice_index: 8 });
        return Response.json({ caption: 'The selected ninth caption', image_path: 'owner/photo.png' });
      }
      if (url.pathname.includes('/storage/')) return new Response(png, { headers: { 'content-type': 'image/png' } });
      assert.equal(url.pathname, '/rest/v1/rpc/publish_caption_choice_with_keywords');
      assert.deepEqual(JSON.parse(String(init?.body)), {
        draft_id: draftId, choice_index: 8, p_keyword_ids: [keywordId],
        p_expected_caption: 'The selected ninth caption', p_expected_image_path: 'owner/photo.png',
      });
      return Response.json(generationId);
    } },
  });
  t.mock.method(client.auth, 'getSession', async () => ({ data: { session: { access_token: 'user-token' } }, error: null }) as never);
  assert.equal(await publishWithKeywords(client, draftId, 8), generationId);
  assert.equal(calls[0], '/rest/v1/rpc/personal_meme_publication_context');
  assert.equal(calls[2], 'classify');
  assert.equal(calls[3], '/rest/v1/rpc/publish_caption_choice_with_keywords');
});

test('a retry of an already published draft never classifies or writes again', async () => {
  let calls = 0;
  const client = createClient('https://project.supabase.co', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async input => {
      calls++;
      assert.equal(new URL(String(input)).pathname, '/rest/v1/rpc/personal_meme_publication_context');
      return Response.json({ published_id: generationId });
    } },
  });
  assert.equal(await publishWithKeywords(client, draftId, 0), generationId);
  assert.equal(calls, 1);
});

test('invalid selection and inaccessible draft never reach image loading or classification', async () => {
  let calls = 0;
  const client = createClient('https://project.supabase.co', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async () => {
      calls++;
      return Response.json({ code: '42501', message: 'Draft unavailable' }, { status: 403 });
    } },
  });
  await assert.rejects(publishWithKeywords(client, draftId, 9), /Choose one/);
  assert.equal(calls, 0);
  await assert.rejects(publishWithKeywords(client, draftId, 0), /could not be loaded/);
  assert.equal(calls, 1);
});

test('invalid classifier results and provider failures cannot become an empty successful tag set', async t => {
  process.env.AI_MODEL_ENCRYPTION_KEY = 'ab'.repeat(32);
  const client = { auth: { getSession: async () => ({ data: { session: { access_token: 'user-token' } }, error: null }) } } as never;
  for (const keyword_ids of [null, ['bad'], [keywordId, keywordId.toUpperCase()], Array(5).fill(keywordId)]) {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ version: 1, keyword_ids }));
    await assert.rejects(classifyMemeKeywords(client, 'humor_project', 'Selected', { mimeType: 'image/png', base64: 'photo' }), /could not be verified/);
    t.mock.restoreAll();
  }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ version: 1, error: 'Unavailable' }, { status: 503 }));
  await assert.rejects(classifyMemeKeywords(client, 'humor_project', 'Selected', { mimeType: 'image/png', base64: 'photo' }), /Unavailable/);
});

test('no-match publishes an empty tag set, but classification failure never calls publication', async t => {
  process.env.AI_MODEL_ENCRYPTION_KEY = 'ab'.repeat(32);
  for (const fail of [false, true]) {
    let publications = 0;
    t.mock.method(globalThis, 'fetch', async () => fail
      ? Response.json({ version: 1, error: 'Classification unavailable' }, { status: 503 })
      : Response.json({ version: 1, keyword_ids: [] }));
    const client = createClient('https://project.supabase.co', 'test-key', {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith('/personal_meme_publication_context')) return Response.json({ caption: 'Selected', image_path: 'owner/photo.png' });
        if (path.includes('/storage/')) return new Response(png);
        assert.equal(path, '/rest/v1/rpc/publish_caption_choice_with_keywords');
        publications++;
        assert.deepEqual(JSON.parse(String(init?.body)).p_keyword_ids, []);
        return Response.json(generationId);
      } },
    });
    t.mock.method(client.auth, 'getSession', async () => ({ data: { session: { access_token: 'user-token' } }, error: null }) as never);
    if (fail) await assert.rejects(publishWithKeywords(client, draftId, 0), /Classification unavailable/);
    else assert.equal(await publishWithKeywords(client, draftId, 0), generationId);
    assert.equal(publications, fail ? 0 : 1);
    t.mock.restoreAll();
  }
});
