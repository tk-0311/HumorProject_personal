// Server-only cache attestations. Keep identical in all three repositories.
import { createHmac, hkdfSync } from 'node:crypto';

export type CaptionImageDescriptionPayload = {
  image_hash: string; image_path: string; image_updated_at: string; description: string;
};

export function deriveCaptionDescriptionSigningKey(secret = process.env.AI_MODEL_ENCRYPTION_KEY): string {
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret)) throw new Error('Image description signing is not configured.');
  return Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'hex'), Buffer.from('caption-image-descriptions-v1'), Buffer.from('cache-attestation'), 32)).toString('hex');
}

export function signCaptionImageDescription(input: CaptionImageDescriptionPayload, secret = process.env.AI_MODEL_ENCRYPTION_KEY): { payload: string; signature: string } {
  const payload = JSON.stringify({
    version: 1, image_hash: input.image_hash, image_path: input.image_path,
    image_updated_at: input.image_updated_at, description: input.description,
  });
  const signature = createHmac('sha256', Buffer.from(deriveCaptionDescriptionSigningKey(secret), 'hex')).update(payload).digest('hex');
  return { payload, signature };
}
