import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { deriveCaptionDescriptionSigningKey, signCaptionImageDescription } from '../lib/ai/image-description-signature';

const secret = 'ab'.repeat(32);
const input = {
  image_hash: 'a'.repeat(64), image_path: '11111111-1111-4111-8111-111111111111/legacy.png',
  image_updated_at: '2026-12-11T12:00:00.000001+00:00', description: 'Two astronauts looking at Earth.',
};

test('cache signing uses the purpose-specific HKDF key and an independent known HMAC vector', () => {
  const key = deriveCaptionDescriptionSigningKey(secret);
  assert.equal(key, '40275835f29008f46cd1c23566a70041b888d80a541e0e273cc77e35e53d2c59');
  assert.notEqual(key, secret);
  assert.equal(deriveCaptionDescriptionSigningKey(secret.toUpperCase()), key);
  const signed = signCaptionImageDescription(input, secret);
  assert.deepEqual(JSON.parse(signed.payload), { version: 1, ...input });
  assert.equal(signed.signature, 'f01a95387b81d7627fd5f091c45c500582569d713ea13076a656d04ce377a09a');
  assert.equal(signed.signature, createHmac('sha256', Buffer.from(key, 'hex')).update(signed.payload).digest('hex'));
});

test('attestations bind every cache fact, exact timestamp and UTF-8 JSON bytes', () => {
  const signed = signCaptionImageDescription(input, secret);
  for (const changes of [
    { image_hash: 'b'.repeat(64) }, { image_path: 'another-owner/legacy.png' },
    { image_updated_at: '2026-12-11T12:00:00.000002+00:00' }, { description: 'Different contents.' },
  ]) assert.notEqual(signCaptionImageDescription({ ...input, ...changes }, secret).signature, signed.signature);
  const unicode = signCaptionImageDescription({ ...input, description: 'A café, a cat 🐈, and a "quote".\nA second line.' }, secret);
  assert.equal(unicode.signature, createHmac('sha256', Buffer.from(deriveCaptionDescriptionSigningKey(secret), 'hex')).update(Buffer.from(unicode.payload, 'utf8')).digest('hex'));
  assert.equal(JSON.parse(unicode.payload).description, 'A café, a cat 🐈, and a "quote".\nA second line.');
  assert.doesNotMatch(unicode.payload, new RegExp(secret));
});

test('signing requires a 64-character hexadecimal server configuration and never returns it in errors', () => {
  for (const key of ['', 'short', 'g'.repeat(64), 'a'.repeat(63), 'a'.repeat(65)]) {
    assert.throws(() => deriveCaptionDescriptionSigningKey(key), /^Error: Image description signing is not configured\.$/);
    assert.throws(() => signCaptionImageDescription(input, key), /^Error: Image description signing is not configured\.$/);
  }
  const previous = process.env.AI_MODEL_ENCRYPTION_KEY;
  try {
    delete process.env.AI_MODEL_ENCRYPTION_KEY;
    assert.throws(() => signCaptionImageDescription(input), /not configured/);
    process.env.AI_MODEL_ENCRYPTION_KEY = secret;
    assert.deepEqual(signCaptionImageDescription(input), signCaptionImageDescription(input, secret));
  } finally {
    if (previous === undefined) delete process.env.AI_MODEL_ENCRYPTION_KEY;
    else process.env.AI_MODEL_ENCRYPTION_KEY = previous;
  }
});
