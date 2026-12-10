import type { SupabaseClient } from '@supabase/supabase-js';
import { validCaptionSelection } from './caption-options';
import { CAPTION_IMAGE_BUCKET, IMAGE_TYPES, MAX_IMAGE_BYTES, matchesImageSignature } from './images';
import { classifyMemeKeywords } from './meme-keyword-client';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function publishWithKeywords(client: SupabaseClient, draftId: string, index: number): Promise<string> {
  if (!validCaptionSelection(draftId, index)) throw new Error('Choose one of the generated captions.');
  // This owner-checked RPC also resolves consumed drafts on publication retries.
  const { data: context, error } = await client.rpc('personal_meme_publication_context', {
    p_draft_id: draftId, p_choice_index: index,
  });
  if (error || !context || typeof context !== 'object' || Array.isArray(context)) {
    throw new Error('Your caption could not be loaded for publishing. Please try again.');
  }
  if (typeof context.published_id === 'string' && uuid.test(context.published_id)) return context.published_id;
  if (typeof context.caption !== 'string' || !context.caption.trim() || context.caption.length > 280
    || typeof context.image_path !== 'string' || !context.image_path || context.image_path.length > 200) {
    throw new Error('Your caption could not be verified. Please try again.');
  }
  const photo = await client.storage.from(CAPTION_IMAGE_BUCKET).download(context.image_path,
    { cacheNonce: crypto.randomUUID() }, { cache: 'no-store' });
  if (photo.error || !photo.data || photo.data.size > MAX_IMAGE_BYTES) throw new Error('Your photo could not be opened. Please retry publishing.');
  const bytes = new Uint8Array(await photo.data.arrayBuffer());
  const mimeType = IMAGE_TYPES.find(type => matchesImageSignature(bytes, type));
  if (!mimeType) throw new Error('Your photo could not be verified. Please retry publishing.');
  const keywordIds = await classifyMemeKeywords(client, 'humor_project', context.caption,
    { mimeType, base64: Buffer.from(bytes).toString('base64') });
  // Publication and keyword insertion happen in one transaction. No second write
  // can race with Admin edits or leave a successfully published meme untagged.
  const published = await client.rpc('publish_caption_choice_with_keywords', {
    draft_id: draftId, choice_index: index, p_keyword_ids: keywordIds,
    p_expected_caption: context.caption, p_expected_image_path: context.image_path,
  });
  if (published.error || typeof published.data !== 'string' || !uuid.test(published.data)) {
    throw new Error('Your caption and keywords could not be saved. Please retry publishing.');
  }
  return published.data;
}
