// Keep identical to HP_admin_panel/lib/meme-keyword-client.ts.
import type { SupabaseClient } from '@supabase/supabase-js';
import { callPromptChain } from './prompt-chain-client';
import { ProviderError } from './ai-provider';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function classifyMemeKeywords(
  client: Pick<SupabaseClient, 'auth'>,
  surface: 'humor_project' | 'admin_panel',
  caption: string,
  image: { mimeType: string; base64: string },
): Promise<string[]> {
  const result = await callPromptChain(client, '/api/v1/meme-keywords', {
    surface, caption, image: { mime_type: image.mimeType, base64: image.base64 },
  });
  const ids = result.keyword_ids;
  if (!Array.isArray(ids) || ids.length > 4 || ids.some(id => typeof id !== 'string' || !uuid.test(id))
    || new Set(ids.map(id => id.toLowerCase())).size !== ids.length) {
    throw new ProviderError('Keywords could not be verified. Please retry publishing.', 502);
  }
  return ids.map(id => id.toLowerCase());
}
