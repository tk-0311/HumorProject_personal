import type { SupabaseClient } from '@supabase/supabase-js';
import { imageFingerprint } from '../storage/image-deduplication';
import { signCaptionImageDescription } from './image-description-signature';

const imageHashPattern = /^[a-f0-9]{64}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type DescriptionSource = { id: string; name: string; updatedAt: string };

async function descriptionSource(client: SupabaseClient, imagePath: string): Promise<DescriptionSource | null> {
  const { data, error } = await client.rpc('caption_image_description_source', { p_image_path: imagePath });
  if (error) throw new Error('Could not confirm the saved image version.');
  if (!data) return null;
  if (typeof data.id !== 'string' || !uuid.test(data.id) || data.name !== imagePath
    || typeof data.updatedAt !== 'string' || !Number.isFinite(Date.parse(data.updatedAt))) {
    throw new Error('Could not confirm the saved image version.');
  }
  return data;
}

export async function getCaptionImageDescription(client: SupabaseClient, imageHash: string): Promise<string | null> {
  if (!imageHashPattern.test(imageHash)) throw new Error('Invalid image fingerprint.');
  const { data, error } = await client.from('caption_image_descriptions')
    .select('description').eq('image_hash', imageHash).maybeSingle();
  if (error) throw new Error('Could not load the saved image description.');
  if (!data) return null;
  if (typeof data.description !== 'string' || !data.description.trim() || data.description.length > 10000) {
    throw new Error('The saved image description is invalid.');
  }
  return data.description;
}

export async function saveCaptionImageDescription(
  client: SupabaseClient, imageHash: string, imagePath: string, description: string,
  expectedUpdatedAt?: string,
): Promise<boolean> {
  if (!imageHashPattern.test(imageHash) || !imagePath || imagePath.length > 2000 || imagePath.includes('\u0000')
    || !description.trim() || description.length > 10000 || description.includes('\u0000')) return false;
  const source = await descriptionSource(client, imagePath);
  if (!source || (expectedUpdatedAt !== undefined && source.updatedAt !== expectedUpdatedAt)) return false;
  // Legacy names and hash-named files can both be replaced in place. Only the
  // current downloaded bytes establish which global description is reusable.
  const { data: image, error: downloadError } = await client.storage.from('caption-images')
    .download(imagePath, { cacheNonce: crypto.randomUUID() }, { cache: 'no-store' });
  if (downloadError || !image) throw new Error('Could not confirm the saved image contents.');
  if (await imageFingerprint(new Uint8Array(await image.arrayBuffer())) !== imageHash) return false;
  const current = await descriptionSource(client, imagePath);
  if (!current || current.id !== source.id || current.updatedAt !== source.updatedAt) return false;
  const attestation = signCaptionImageDescription({
    image_hash: imageHash, image_path: imagePath, image_updated_at: source.updatedAt, description: description.trim(),
  });
  // The RPC authenticates the server's byte checks, then locks the version check
  // before binding. A signed-in browser alone cannot poison the shared cache.
  const { data, error } = await client.rpc('save_caption_image_description', {
    p_payload: attestation.payload, p_signature: attestation.signature,
  });
  if (error) throw new Error('Could not save the image description.');
  return data === true;
}
