import type { SupabaseClient } from '@supabase/supabase-js';
import type { Caption } from '../app/components/CaptionCard';
import { compareNewestMemes, memePostedDay, mixMemeDay } from './meme-feed-order';

export const MONTHLY_HIGHLIGHT_LIMIT = 4;
const CANDIDATE_PAGE_SIZE = 500;
const SCORE_BATCH_SIZE = 100;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type MemeCandidate = Pick<Caption, 'id' | 'created_at' | 'style' | 'image_path'>;
type RankedMeme = MemeCandidate & { score: number; day: string };

function validCandidate(row: unknown): row is MemeCandidate {
  if (!row || typeof row !== 'object') return false;
  const { id, created_at, style, image_path } = row as Record<string, unknown>;
  return typeof id === 'string' && uuidPattern.test(id)
    && typeof created_at === 'string' && Number.isFinite(Date.parse(created_at))
    && typeof style === 'string' && (image_path === null || typeof image_path === 'string');
}

async function scoreCandidates(client: Pick<SupabaseClient, 'rpc'>, memes: MemeCandidate[]): Promise<RankedMeme[] | null> {
  const byId = new Map(memes.map(meme => [meme.id, meme]));
  const { data, error } = await client.rpc('caption_scores', { generation_ids: [...byId.keys()] });
  if (error || !Array.isArray(data) || data.length !== memes.length) return null;

  const ranked: RankedMeme[] = [];
  for (const row of data) {
    if (!row || typeof row !== 'object') return null;
    const { generation_id, score } = row as Record<string, unknown>;
    const meme = typeof generation_id === 'string' ? byId.get(generation_id) : undefined;
    const value = typeof score === 'string' && /^-?\d+$/.test(score) ? Number(score) : score;
    if (!meme || typeof value !== 'number' || !Number.isSafeInteger(value)) return null;
    byId.delete(meme.id);
    if (value > 0) ranked.push({ ...meme, score: value, day: memePostedDay(meme.created_at) });
  }
  return ranked;
}

function selectLeaders(ranked: RankedMeme[]): string[] {
  ranked.sort((a, b) => b.score - a.score || compareNewestMemes(a, b));
  const leaders: string[] = [];
  for (let start = 0; start < ranked.length && leaders.length < MONTHLY_HIGHLIGHT_LIMIT;) {
    const { day, score } = ranked[start];
    let end = start + 1;
    while (end < ranked.length && ranked[end].score === score && ranked[end].day === day) end++;
    const tied = mixMemeDay(ranked.slice(start, end), false, MONTHLY_HIGHLIGHT_LIMIT - leaders.length);
    leaders.push(...tied.map(({ id }) => id));
    start = end;
  }
  return leaders;
}

export async function loadMonthlyMemeLeaderIds(client: Pick<SupabaseClient, 'from' | 'rpc'>, asOf: string): Promise<string[]> {
  const now = new Date(asOf);
  if (!Number.isFinite(now.getTime())) return [];
  const through = now.toISOString();
  const month = through.slice(0, 7);
  const from = `${month}-01T00:00:00.000Z`;
  const ranked: RankedMeme[] = [];
  const seen = new Set<string>();

  try {
    for (let offset = 0; ; offset += CANDIDATE_PAGE_SIZE) {
      const { data, error } = await client.from('ai_generations').select('id,created_at,style,image_path')
        .gte('created_at', from).lte('created_at', through)
        .order('created_at', { ascending: false }).order('id', { ascending: false })
        .range(offset, offset + CANDIDATE_PAGE_SIZE - 1);
      if (error || !Array.isArray(data) || data.length > CANDIDATE_PAGE_SIZE || !data.every(validCandidate)) return [];
      for (const meme of data) {
        if (seen.has(meme.id) || !memePostedDay(meme.created_at).startsWith(month) || Date.parse(meme.created_at) > now.getTime()) return [];
        seen.add(meme.id);
      }

      const requests = [];
      for (let start = 0; start < data.length; start += SCORE_BATCH_SIZE) {
        requests.push(scoreCandidates(client, data.slice(start, start + SCORE_BATCH_SIZE)));
      }
      for (const results of await Promise.all(requests)) {
        if (!results) return [];
        ranked.push(...results);
      }
      if (data.length < CANDIDATE_PAGE_SIZE) return selectLeaders(ranked);
    }
  } catch {
    return [];
  }
}
