import { cookies } from 'next/headers';
import { createClient } from '@/utils/supabase/server';
import { savedImagesResponse } from '@/lib/storage/saved-images';
import { writeTelemetry } from '@/lib/telemetry-writer';

export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const startedAt = performance.now();
  const client = createClient(await cookies());
  const { data: { user } } = await client.auth.getUser();
  let status = 500;
  try {
    const response = await savedImagesResponse(request, client, user?.id ?? null, ['caption-images', 'profile-photos']);
    status = response.status;
    return response;
  } finally {
    if (user) await writeTelemetry(client, { route: 'images.saved', method: 'GET', surface: 'humor_project', activity: 'request',
      success: status < 400, httpStatus: status, durationMs: performance.now() - startedAt,
      errorCategory: status >= 500 ? 'server_error' : status >= 400 ? 'request_failed' : undefined });
  }
}
