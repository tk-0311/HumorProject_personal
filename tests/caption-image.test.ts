import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { captionImageResponse, captionImageUrl } from '../lib/ai/caption-image';
import { MAX_IMAGE_BYTES } from '../lib/ai/images';

const id = '11111111-1111-4111-8111-111111111111';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZsAAAAASUVORK5CYII=', 'base64');
function fixture({ missing = false, signFailure = false, queryFailure = false, imagePath = 'owner/photo.jpg', download }: {
  missing?: boolean; signFailure?: boolean; queryFailure?: boolean; imagePath?: string; download?: () => Response;
} = {}) {
  let queries = 0;
  let signs = 0;
  const client = createClient('https://project.supabase.co', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/rest/v1/ai_generations') {
        queries++;
        assert.equal(url.searchParams.get('select'), 'image_path');
        assert.equal(url.searchParams.get('id'), `eq.${id}`);
        if (queryFailure) return Response.json({ code: '42501', message: 'Denied' }, { status: 403 });
        return Response.json(missing ? null : { image_path: imagePath });
      }
      if (url.pathname === '/storage/v1/object/caption-images/owner/photo.jpg' && download) {
        assert.equal(init?.method, 'GET');
        assert.equal(init?.cache, 'no-store');
        return download();
      }
      assert.equal(url.pathname, '/storage/v1/object/sign/caption-images/owner/photo.jpg');
      assert.equal(JSON.parse(String(init?.body)).expiresIn, 60);
      signs++;
      if (signFailure) return Response.json({ message: 'Unavailable' }, { status: 500 });
      return Response.json({ signedURL: `/object/sign/caption-images/owner/photo.jpg?token=fresh-${signs}` });
    } },
  });
  return { client, counts: () => ({ queries, signs }) };
}

test('each image load resolves a fresh uncached link, including a later retry from the same page', async () => {
  const { client, counts } = fixture();
  assert.equal(captionImageUrl(id), `/api/caption-images/${id}`);
  const first = await captionImageResponse(client, id);
  const later = await captionImageResponse(client, id);
  for (const response of [first, later]) {
    assert.equal(response.status, 307);
    assert.match(response.headers.get('cache-control')!, /no-store/);
    assert.equal(response.headers.get('vary'), 'Cookie');
  }
  assert.notEqual(first.headers.get('location'), later.headers.get('location'));
  assert.deepEqual(counts(), { queries: 2, signs: 2 });
});

test('arbitrary paths and unpublished or missing captions cannot be signed', async () => {
  const normal = fixture();
  for (const invalid of ['../owner/photo.jpg', 'owner/photo.jpg', 'not-a-caption-id']) {
    const response = await captionImageResponse(normal.client, invalid);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('location'), null);
  }
  assert.deepEqual(normal.counts(), { queries: 0, signs: 0 });
  const missing = fixture({ missing: true });
  assert.equal((await captionImageResponse(missing.client, id)).status, 404);
  assert.deepEqual(missing.counts(), { queries: 1, signs: 0 });
});

test('query and signing failures return uncached errors without leaking storage details', async () => {
  for (const options of [{ queryFailure: true }, { signFailure: true }]) {
    const { client } = fixture(options);
    const response = await captionImageResponse(client, id);
    assert.equal(response.status, 502);
    assert.match(response.headers.get('cache-control')!, /no-store/);
    assert.equal(response.headers.get('location'), null);
    assert.equal(await response.text(), '');
  }
});

test('published mock images redirect only to the approved image CDN without signing storage', async () => {
  for (const imagePath of ['https://i.imgflip.com/30b1gx.jpg', 'https://i.imgflip.com/46e43q.png']) {
    const { client, counts } = fixture({ imagePath });
    const response = await captionImageResponse(client, id);
    assert.equal(response.status, 307);
    assert.equal(response.headers.get('location'), imagePath);
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.deepEqual(counts(), { queries: 1, signs: 0 });
  }
});

test('external image redirects reject lookalike hosts, credentials, query strings, and unsafe formats', async () => {
  for (const imagePath of [
    'https://example.com/photo.jpg', 'https://i.imgflip.com.evil.test/photo.jpg',
    'https://i.imgflip.com@evil.test/photo.jpg', '//i.imgflip.com/photo.jpg',
    'http://i.imgflip.com/photo.jpg', 'https://i.imgflip.com/photo.svg',
    'https://i.imgflip.com/photo.jpg?next=https://evil.test',
  ]) {
    const { client, counts } = fixture({ imagePath });
    const response = await captionImageResponse(client, id);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('location'), null);
    assert.deepEqual(counts(), { queries: 1, signs: 0 });
  }
});

test('meme export serves published raster bytes at the application origin without signing a URL', async () => {
  const { client, counts } = fixture({ download: () => new Response(png, { headers: { 'Content-Type': 'application/octet-stream' } }) });
  const result = await captionImageResponse(client, id, { forExport: true });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('content-type'), 'image/png');
  assert.equal(result.headers.get('x-content-type-options'), 'nosniff');
  assert.match(result.headers.get('cache-control')!, /no-store/);
  assert.equal(result.headers.get('location'), null);
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), png);
  assert.deepEqual(counts(), { queries: 1, signs: 0 });
});

test('meme export rejects oversized or non-raster data and invalid paths without exposing storage details', async () => {
  for (const download of [
    () => new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', { headers: { 'Content-Type': 'image/png' } }),
    () => new Response(Buffer.concat([png, Buffer.alloc(MAX_IMAGE_BYTES)])),
    () => Response.json({ message: 'Private storage error' }, { status: 403 }),
  ]) {
    const check = fixture({ download });
    const response = await captionImageResponse(check.client, id, { forExport: true });
    assert.equal(response.status, 502);
    assert.equal(await response.text(), '');
    assert.deepEqual(check.counts(), { queries: 1, signs: 0 });
  }
  for (const imagePath of ['../private/photo.jpg', 'owner/../photo.jpg', 'https://i.imgflip.com.evil.test/photo.jpg']) {
    const check = fixture({ imagePath });
    assert.equal((await captionImageResponse(check.client, id, { forExport: true })).status, 404);
    assert.deepEqual(check.counts(), { queries: 1, signs: 0 });
  }
});

test('allowlisted mock memes can be exported without following another remote redirect', async (t) => {
  const imagePath = 'https://i.imgflip.com/30b1gx.jpg';
  const fetchImage = t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    assert.equal(String(url), imagePath);
    assert.equal(init.redirect, 'error');
    return new Response(png);
  });
  const { client, counts } = fixture({ imagePath });
  const result = await captionImageResponse(client, id, { forExport: true });
  assert.equal(result.status, 200);
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), png);
  assert.equal(fetchImage.mock.callCount(), 1);
  assert.deepEqual(counts(), { queries: 1, signs: 0 });
});

