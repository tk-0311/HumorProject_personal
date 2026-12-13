import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { persistCaptionGenerationImage } from '../lib/storage/caption-generation-image';
import { imageFingerprint } from '../lib/storage/image-deduplication';
import type { ResolvedImageInput } from '../lib/storage/saved-images';

const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const imageId = '33333333-3333-4333-8333-333333333333';
const copyId = '44444444-4444-4444-8444-444444444444';
const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
const description = 'Two astronauts looking at Earth.';
const updatedAt = '2026-12-11T12:00:00.000001+00:00';
const copyUpdatedAt = '2026-12-11T12:00:01.000002+00:00';

function fixture({ owned = false, ownDuplicate = false, replaced = false } = {}) {
  process.env.AI_MODEL_ENCRYPTION_KEY = 'ab'.repeat(32);
  const path = `${owned ? owner : other}/original-template.png`;
  const assets = new Map([[path, { id: imageId, updatedAt }]]);
  if (ownDuplicate) assets.set(`${owner}/old-owned-template.png`, { id: copyId, updatedAt: copyUpdatedAt });
  const writes: string[] = [], bindings: string[] = [];
  const photo: ResolvedImageInput = { bytes, mime: 'image/png', path, imageId, updatedAt };
  const client = createClient('https://project.supabase.co', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input));
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      if (url.pathname === '/rest/v1/rpc/get_saved_image') {
        assert.equal(body.p_image_id, imageId);
        return Response.json({ id: imageId, bucket: 'caption-images', name: path, mime: 'image/png', updatedAt: replaced ? copyUpdatedAt : updatedAt });
      }
      if (url.pathname === '/rest/v1/rpc/caption_image_description_source') {
        const object = assets.get(body.p_image_path);
        return Response.json(object ? { ...object, name: body.p_image_path } : null);
      }
      if (url.pathname === '/rest/v1/rpc/save_caption_image_description') {
        const payload = JSON.parse(body.p_payload);
        assert.ok(payload.image_path.startsWith(`${owner}/`), 'a reader must not write a foreign cache binding');
        assert.equal(payload.image_updated_at, assets.get(payload.image_path)?.updatedAt);
        bindings.push(payload.image_path);
        return Response.json(true);
      }
      if (url.pathname === '/storage/v1/object/list/caption-images') {
        assert.equal(body.prefix, owner, 'duplicate lookup remains owner-scoped');
        const own = [...assets].filter(([name]) => name.startsWith(`${owner}/`));
        return Response.json(own.map(([name, object]) => ({ id: object.id, name: name.slice(owner.length + 1), metadata: { size: bytes.length } })));
      }
      const objectPath = decodeURIComponent(url.pathname).replace('/storage/v1/object/caption-images/', '');
      if ((init?.method ?? 'GET') === 'GET') {
        assert.ok(assets.has(objectPath));
        assert.equal(init?.cache, 'no-store');
        assert.ok(url.searchParams.get('cacheNonce'));
        return new Response(new Uint8Array(bytes));
      }
      assert.equal(init?.method, 'POST');
      assert.ok(objectPath.startsWith(`${owner}/`));
      assert.equal(new Headers(init.headers).get('x-upsert'), 'false');
      writes.push(objectPath);
      assets.set(objectPath, { id: copyId, updatedAt: copyUpdatedAt });
      return Response.json({ Id: copyId, Key: `caption-images/${objectPath}` });
    } },
  });
  return { client, photo, writes, bindings };
}

test('a foreign saved image with a cached description keeps its original path without any cache or Storage write', async () => {
  const f = fixture();
  const result = await persistCaptionGenerationImage(f.client, { userId: owner, photo: f.photo, imageHash: await imageFingerprint(bytes), imageDescription: description, cachedImageDescription: description });
  assert.deepEqual(result, { path: f.photo.path, warning: '' });
  assert.deepEqual(f.writes, []); assert.deepEqual(f.bindings, []);
});

test('a foreign image cache miss saves an owned copy and binds the new version without reusing the foreign timestamp', async () => {
  const f = fixture(), hash = await imageFingerprint(bytes);
  const result = await persistCaptionGenerationImage(f.client, { userId: owner, photo: f.photo, imageHash: hash, imageDescription: description, cachedImageDescription: null });
  assert.deepEqual(result, { path: `${owner}/${hash}.png`, warning: '' });
  assert.deepEqual(f.writes, [result.path]); assert.deepEqual(f.bindings, [result.path]);
});

test('an owned duplicate satisfies a foreign cache miss without creating another Storage object', async () => {
  const f = fixture({ ownDuplicate: true });
  const result = await persistCaptionGenerationImage(f.client, { userId: owner, photo: f.photo, imageHash: await imageFingerprint(bytes), imageDescription: description, cachedImageDescription: null });
  assert.deepEqual(result, { path: `${owner}/old-owned-template.png`, warning: '' });
  assert.deepEqual(f.writes, []); assert.deepEqual(f.bindings, [result.path]);
});

test('an owned saved image cache miss binds its current version and preserves the selected object', async () => {
  const f = fixture({ owned: true });
  const result = await persistCaptionGenerationImage(f.client, { userId: owner, photo: f.photo, imageHash: await imageFingerprint(bytes), imageDescription: description, cachedImageDescription: null });
  assert.deepEqual(result, { path: f.photo.path, warning: '' });
  assert.deepEqual(f.writes, []); assert.deepEqual(f.bindings, [result.path]);
});

test('the original foreign image version is still checked before an owned copy can be saved', async () => {
  const f = fixture({ replaced: true });
  await assert.rejects(persistCaptionGenerationImage(f.client, { userId: owner, photo: f.photo, imageHash: await imageFingerprint(bytes), imageDescription: description, cachedImageDescription: null }), /saved image changed/);
  assert.deepEqual(f.writes, []); assert.deepEqual(f.bindings, []);
});
