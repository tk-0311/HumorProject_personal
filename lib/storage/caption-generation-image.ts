import type { SupabaseClient } from '@supabase/supabase-js';
import { saveCaptionImageDescription } from '../ai/caption-image-descriptions';
import { CAPTION_IMAGE_BUCKET } from '../ai/images';
import { uploadUniqueImage } from './image-deduplication';
import { assertImageInputUnchanged, type ResolvedImageInput } from './saved-images';

export async function persistCaptionGenerationImage(client: SupabaseClient, input: {
  userId: string; photo: ResolvedImageInput; imageHash: string;
  imageDescription: string; cachedImageDescription: string | null;
}): Promise<{ path: string; warning: string }> {
  const { photo, userId, imageHash, imageDescription, cachedImageDescription } = input;
  await assertImageInputUnchanged(client, photo);
  // Reading a shared image does not grant permission to write its cache binding.
  // A first description is attached to an owned, deduplicated copy instead.
  const useSavedPath = photo.path && (cachedImageDescription || photo.path.split('/')[0].toLowerCase() === userId.toLowerCase());
  const path = useSavedPath ? photo.path! : (await uploadUniqueImage(client, {
    bucket: CAPTION_IMAGE_BUCKET, userId, bytes: photo.bytes, contentType: photo.mime,
  })).path;
  if (cachedImageDescription) return { path, warning: '' };
  try {
    const saved = await saveCaptionImageDescription(client, imageHash, path, imageDescription, path === photo.path ? photo.updatedAt : undefined);
    return { path, warning: saved ? '' : 'Your captions are ready, but this photo description could not be cached.' };
  } catch (error) {
    console.error('[caption-image-description] Cache write failed:', (error as { code?: string }).code ?? 'unknown');
    return { path, warning: 'Your captions are ready, but the photo description could not be saved for reuse.' };
  }
}
