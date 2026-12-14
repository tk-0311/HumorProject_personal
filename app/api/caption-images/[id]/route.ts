import { cookies } from 'next/headers';
import { createClient } from '@/utils/supabase/server';
import { captionImageResponse } from '@/lib/ai/caption-image';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const forExport = new URL(request.url).searchParams.get('export') === '1';
  return captionImageResponse(createClient(await cookies()), id, { forExport, signal: request.signal });
}
