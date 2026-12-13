import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { createHmac } from 'node:crypto';
import { getCaptionImageDescription, saveCaptionImageDescription } from '../lib/ai/caption-image-descriptions';
import { imageFingerprint } from '../lib/storage/image-deduplication';
import { deriveCaptionDescriptionSigningKey } from '../lib/ai/image-description-signature';

const owner = '11111111-1111-4111-8111-111111111111';
const imageId = '22222222-2222-4222-8222-222222222222';
const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
const legacyPath = `${owner}/legacy-template.png`;
const updatedAt = '2026-12-11T12:00:00.000001+00:00';
const description = 'Two astronauts looking at Earth.';
const signingSecret = 'ab'.repeat(32);

function fixture(options: {
  sourcePath?: string; storedBytes?: Uint8Array; missingSource?: boolean; sourceError?: boolean;
  changedVersion?: boolean; changedId?: boolean; downloadError?: boolean; saveError?: boolean;
  saved?: boolean; cached?: unknown; readError?: boolean;
} = {}) {
  process.env.AI_MODEL_ENCRYPTION_KEY = signingSecret;
  const sourcePath = options.sourcePath ?? legacyPath;
  let metadataReads = 0, downloads = 0, saves = 0;
  const client = createClient('https://project.supabase.co', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input));
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      if (url.pathname === '/rest/v1/caption_image_descriptions') {
        assert.equal(init?.method, 'GET');
        assert.equal(url.searchParams.get('select'), 'description');
        assert.match(url.searchParams.get('image_hash')!, /^eq\.[a-f0-9]{64}$/);
        return options.readError ? Response.json({ message: 'Private database detail' }, { status: 500 })
          : Response.json(options.cached === undefined ? [] : [{ description: options.cached }]);
      }
      if (url.pathname === '/rest/v1/rpc/caption_image_description_source') {
        metadataReads++;
        assert.deepEqual(body, { p_image_path: sourcePath });
        if (options.sourceError) return Response.json({ message: 'Private database detail' }, { status: 500 });
        return Response.json(options.missingSource ? null : {
          id: options.changedId && metadataReads > 1 ? '33333333-3333-4333-8333-333333333333' : imageId,
          name: sourcePath,
          updatedAt: options.changedVersion && metadataReads > 1 ? '2026-12-11T12:00:00.000002+00:00' : updatedAt,
        });
      }
      if (url.pathname.startsWith('/storage/v1/object/')) {
        downloads++;
        assert.equal(init?.method ?? 'GET', 'GET');
        assert.equal(decodeURIComponent(url.pathname), `/storage/v1/object/caption-images/${sourcePath}`);
        assert.ok(url.searchParams.get('cacheNonce'));
        assert.equal(init?.cache, 'no-store');
        return options.downloadError ? Response.json({ message: 'Private storage detail' }, { status: 500 })
          : new Response(new Uint8Array(options.storedBytes ?? bytes));
      }
      assert.equal(url.pathname, '/rest/v1/rpc/save_caption_image_description');
      saves++;
      assert.deepEqual(Object.keys(body).sort(), ['p_payload', 'p_signature']);
      assert.deepEqual(JSON.parse(body.p_payload), {
        version: 1, image_hash: await imageFingerprint(bytes), image_path: sourcePath,
        image_updated_at: updatedAt, description,
      });
      assert.equal(body.p_signature, createHmac('sha256', Buffer.from(deriveCaptionDescriptionSigningKey(signingSecret), 'hex')).update(body.p_payload).digest('hex'));
      return options.saveError ? Response.json({ message: 'Private database detail' }, { status: 500 })
        : Response.json(options.saved ?? true);
    } },
  });
  return { client, counts: () => ({ metadataReads, downloads, saves }) };
}

test('cache reads reuse a valid description by byte hash and distinguish a miss from failure', async () => {
  const hash = await imageFingerprint(bytes);
  assert.equal(await getCaptionImageDescription(fixture({ cached: description }).client, hash), description);
  assert.equal(await getCaptionImageDescription(fixture().client, hash), null);
  await assert.rejects(getCaptionImageDescription(fixture({ readError: true }).client, hash), /^Error: Could not load the saved image description\.$/);
  for (const cached of ['', ' ', null, 10, 'x'.repeat(10001)]) {
    await assert.rejects(getCaptionImageDescription(fixture({ cached }).client, hash), /saved image description is invalid/);
  }
  await assert.rejects(getCaptionImageDescription(fixture().client, 'not-a-hash'), /Invalid image fingerprint/);
});

test('legacy saved images bind a verified current object version without relying on filenames', async () => {
  const f = fixture();
  assert.equal(await saveCaptionImageDescription(f.client, await imageFingerprint(bytes), legacyPath, `  ${description}  `, updatedAt), true);
  assert.deepEqual(f.counts(), { metadataReads: 2, downloads: 1, saves: 1 });
});

test('legacy paths beyond the old 200-character limit remain cacheable', async () => {
  const sourcePath = `${owner}/${'legacy-template-'.repeat(20)}.png`;
  assert.ok(sourcePath.length > 200 && sourcePath.length <= 2000);
  assert.equal(await saveCaptionImageDescription(fixture({ sourcePath }).client, await imageFingerprint(bytes), sourcePath, description), true);
});

test('a missing or already replaced source never downloads or binds an old description', async () => {
  const hash = await imageFingerprint(bytes);
  const missing = fixture({ missingSource: true });
  assert.equal(await saveCaptionImageDescription(missing.client, hash, legacyPath, description), false);
  assert.deepEqual(missing.counts(), { metadataReads: 1, downloads: 0, saves: 0 });
  const stale = fixture();
  assert.equal(await saveCaptionImageDescription(stale.client, hash, legacyPath, description, '2026-12-11T12:00:00.000000+00:00'), false);
  assert.deepEqual(stale.counts(), { metadataReads: 1, downloads: 0, saves: 0 });
});

test('same-path replacements, changed bytes and delete/recreate races cannot poison the shared cache', async () => {
  const hash = await imageFingerprint(bytes);
  for (const options of [{ changedVersion: true }, { changedId: true }, { storedBytes: new Uint8Array(12) }]) {
    const f = fixture(options);
    assert.equal(await saveCaptionImageDescription(f.client, hash, legacyPath, description), false);
    assert.equal(f.counts().saves, 0);
  }
  const sourcePath = `${owner}/${hash}.png`;
  const staleHashName = fixture({ sourcePath, storedBytes: new Uint8Array(12) });
  assert.equal(await saveCaptionImageDescription(staleHashName.client, hash, sourcePath, description), false);
  assert.equal(staleHashName.counts().saves, 0);
});

test('metadata, storage and binding failures are safe errors while a rejected final version is a cache miss', async () => {
  const hash = await imageFingerprint(bytes);
  for (const options of [{ sourceError: true }, { downloadError: true }, { saveError: true }]) {
    await assert.rejects(saveCaptionImageDescription(fixture(options).client, hash, legacyPath, description), error => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(error.message, /Private/);
      return true;
    });
  }
  assert.equal(await saveCaptionImageDescription(fixture({ saved: false }).client, hash, legacyPath, description), false);
});

test('invalid cache values never issue metadata, storage or mutation requests', async () => {
  const f = fixture(), hash = await imageFingerprint(bytes);
  for (const [fingerprint, path, text] of [['invalid', legacyPath, description], [hash, '', description], [hash, 'x'.repeat(2001), description], [hash, legacyPath, ' '], [hash, legacyPath, 'x'.repeat(10001)]]) {
    assert.equal(await saveCaptionImageDescription(f.client, fingerprint, path, text), false);
  }
  assert.deepEqual(f.counts(), { metadataReads: 0, downloads: 0, saves: 0 });
});
