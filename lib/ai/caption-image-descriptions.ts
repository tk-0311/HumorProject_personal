import type { SupabaseClient } from '@supabase/supabase-js';

const imageHashPattern = /^[a-f0-9]{64}$/;
const cacheablePathPattern = /^[0-9a-f-]{36}\/([a-f0-9]{64})(?:-[0-9]+)?\.(?:jpg|png|webp)$/i;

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
): Promise<boolean> {
  const pathHash = cacheablePathPattern.exec(imagePath)?.[1];
  if (!imageHashPattern.test(imageHash) || pathHash?.toLowerCase() !== imageHash
    || !description.trim() || description.length > 10000) return false;
  const { error } = await client.from('caption_image_descriptions').upsert(
    { image_hash: imageHash, source_image_path: imagePath, description: description.trim() },
    { onConflict: 'image_hash', ignoreDuplicates: true },
  );
  if (error) throw new Error('Could not save the image description.');
  return true;
}
