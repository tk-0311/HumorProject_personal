import type { SupabaseClient } from '@supabase/supabase-js';
import { CAPTION_IMAGE_BUCKET, IMAGE_TYPES, MAX_IMAGE_BYTES, matchesImageSignature } from './images';
import { mockMemeImageUrl } from './mock-meme-images';

const imageHeaders = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };

export function captionImageUrl(id: string): string {
  return `/api/caption-images/${encodeURIComponent(id)}`;
}

async function rasterResponse(stream: ReadableStream<Uint8Array<ArrayBuffer>>): Promise<Response> {
  const reader = stream.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_IMAGE_BYTES) {
        await reader.cancel();
        return new Response(null, { status: 502, headers: imageHeaders });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const image = new Blob(chunks);
  const signature = new Uint8Array(await image.slice(0, 12).arrayBuffer());
  const type = IMAGE_TYPES.find(candidate => matchesImageSignature(signature, candidate));
  if (!type) return new Response(null, { status: 502, headers: imageHeaders });

  return new Response(image, { headers: {
    ...imageHeaders,
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  } });
}

async function exportPhoto(client: SupabaseClient, path: string, mockImage: string | null, requestSignal?: AbortSignal) {
  const timeout = AbortSignal.timeout(10_000);
  const signal = requestSignal ? AbortSignal.any([timeout, requestSignal]) : timeout;
  try {
    if (mockImage) {
      const response = await fetch(mockImage, { signal, cache: 'no-store', redirect: 'error' });
      if (response.ok && response.body) return await rasterResponse(response.body);
      await response.body?.cancel();
    } else {
      const segments = path.split('/');
      if (segments.some(segment => !segment || segment === '.' || segment === '..' || segment.includes('\\'))) {
        return new Response(null, { status: 404, headers: imageHeaders });
      }
      const objectPath = segments.map(encodeURIComponent).join('/');
      const { data, error } = await client.storage.from(CAPTION_IMAGE_BUCKET).download(objectPath, {}, { signal, cache: 'no-store' }).asStream();
      if (!error && data) return await rasterResponse(data);
    }
  } catch {
    // Keep upstream details private from the public export request.
  }
  return new Response(null, { status: 502, headers: imageHeaders });
}

// Resolve by a published caption ID, never by a client-supplied storage path.
// The caller's normal RLS and storage permissions still apply.
export async function captionImageResponse(client: SupabaseClient, id: string, options?: { forExport?: boolean; signal?: AbortSignal }): Promise<Response> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return new Response(null, { status: 404, headers: imageHeaders });
  }
  const { data: caption, error } = await client.from('ai_generations')
    .select('image_path').eq('id', id).maybeSingle();
  if (error) return new Response(null, { status: 502, headers: imageHeaders });
  if (!caption?.image_path) return new Response(null, { status: 404, headers: imageHeaders });
  const mockImage = mockMemeImageUrl(caption.image_path);
  // Other external paths are neither redirected to nor fetched for export.
  if (!mockImage && (caption.image_path.includes('://') || caption.image_path.startsWith('//'))) {
    return new Response(null, { status: 404, headers: imageHeaders });
  }
  if (options?.forExport) return exportPhoto(client, caption.image_path, mockImage, options.signal);
  if (mockImage) {
    return new Response(null, { status: 307, headers: { ...imageHeaders, Location: mockImage, 'Referrer-Policy': 'no-referrer' } });
  }
  const { data: image, error: imageError } = await client.storage.from(CAPTION_IMAGE_BUCKET)
    .createSignedUrl(caption.image_path, 60);
  if (imageError || !image?.signedUrl) {
    return new Response(null, { status: 502, headers: imageHeaders });
  }
  // This redirect must not be cached: a photo loaded hours after its page
  // was opened still needs a newly signed URL.
  return new Response(null, { status: 307, headers: { ...imageHeaders, Location: image.signedUrl } });
}

