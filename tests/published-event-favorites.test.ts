import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { createElement, type ReactNode } from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as campusSources from '../lib/published-campus-sources';
import type { Caption } from '../app/components/CaptionCard';

const id = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`;
const caption = (n: number): Caption => ({ id: id(n), situation: `Saved event ${n}`, caption: `Original joke ${n}`,
  style: 'dry', created_at: '2026-12-12T12:00:00Z', image_path: n === 2 ? null : `owner/image-${n}.png` });
const event = (n: number) => ({ generation_id: id(n), title: `Published event ${n}`, url: `https://events.columbia.edu/cal/event/${n}?guid=CAL-${n}` });
type LikedEntry = { caption: Caption; likes: number; dislikes: number; imageUrl?: string };
type RecordedRead = { url: URL; method: string; body: Record<string, unknown> | null };
const pageCode = ts.transpileModule(readFileSync(resolve(__dirname, '../app/favorite/page.tsx'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
}).outputText;

function harness(options: { ids?: number[]; signedOut?: boolean; sourcesMissing?: boolean; sourcesFailure?: boolean } = {}) {
  const numbers = options.ids ?? [2, 1, 3];
  const reads: RecordedRead[] = [];
  let rendered: LikedEntry[] | undefined;
  const client = createClient('https://favorite-events-fixture.supabase.co', 'public-fixture-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input)), body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
      const method = init?.method ?? 'GET'; reads.push({ url, method, body });
      if (url.pathname === '/rest/v1/caption_votes') {
        assert.equal(method, 'GET'); assert.equal(url.searchParams.get('user_id'), `eq.${id(900)}`);
        assert.equal(url.searchParams.get('value'), 'eq.1'); assert.equal(url.searchParams.get('select'), 'generation_id');
        return Response.json(numbers.map(n => ({ generation_id: id(n) })));
      }
      if (url.pathname === '/rest/v1/ai_generations') {
        assert.equal(method, 'GET'); assert.equal(url.searchParams.get('select'), 'id,situation,caption,style,created_at,image_path');
        const selected = url.searchParams.get('id')!.slice(4, -1).split(',');
        return Response.json(numbers.filter(n => selected.includes(id(n))).reverse().map(caption));
      }
      assert.equal(method, 'POST');
      if (url.pathname === '/rest/v1/rpc/caption_vote_counts') {
        const ids = body?.generation_ids as string[]; assert.ok(ids.length <= 100);
        return Response.json(ids.map(generation_id => ({ generation_id, likes: '7', dislikes: '2' })));
      }
      if (url.pathname === '/rest/v1/rpc/published_campus_sources') {
        return Response.json({ code: 'PGRST202', message: 'Fixture reader is unavailable' }, { status: 404 });
      }
      assert.equal(url.pathname, '/rest/v1/rpc/published_event_sources');
      const ids = body?.p_generation_ids as string[]; assert.ok(ids.length <= 100);
      if (options.sourcesMissing || options.sourcesFailure) return Response.json({ code: options.sourcesMissing ? 'PGRST202' : '42501', message: 'Private fixture error' }, { status: 403 });
      return Response.json([1, 101].filter(n => ids.includes(id(n))).map(event));
    } },
  });
  client.auth.getUser = async () => ({ data: { user: options.signedOut ? null : { id: id(900) } }, error: null }) as never;
  const LikedCaptionsList = ({ initialCaptions }: { initialCaptions: LikedEntry[] }) => {
    rendered = initialCaptions;
    return createElement('div', { 'data-liked-count': initialCaptions.length });
  };
  const dependencies: Record<string, unknown> = {
    'react/jsx-runtime': jsxRuntime,
    'next/link': ({ children, href }: { children: ReactNode; href: string }) => createElement('a', { href }, children),
    'next/headers': { cookies: async () => ({}) },
    '@/utils/supabase/server': { createClient: () => client },
    '@/lib/ai/caption-image': { captionImageUrl: (generationId: string) => `/api/caption-images/${generationId}` },
    '@/lib/published-campus-sources': campusSources,
    './LikedCaptionsList': LikedCaptionsList,
    '../components/NavBar': () => createElement('nav'),
    '../components/MemeFeedShell': ({ children }: { children: ReactNode }) => createElement('main', null, children),
  };
  const pageModule = { exports: {} as { default: () => Promise<ReactNode> } };
  new Function('require', 'module', 'exports', pageCode)((name: string) => {
    assert.ok(Object.hasOwn(dependencies, name), `unexpected page dependency: ${name}`);
    return dependencies[name];
  }, pageModule, pageModule.exports);
  return { reads, liked: () => rendered, render: async () => renderToStaticMarkup(await pageModule.exports.default()) };
}

test('the actual favorites loader batches attribution and preserves liked order, jokes, votes and image URLs', async () => {
  const numbers = Array.from({ length: 101 }, (_, index) => 101 - index);
  const f = harness({ ids: numbers });
  const markup = await f.render(); const liked = f.liked()!;
  assert.equal(liked.length, 101); assert.deepEqual(liked.map(item => item.caption.id), numbers.map(id));
  for (const n of [1, 101]) {
    const entry = liked.find(item => item.caption.id === id(n))!;
    assert.equal(entry.caption.caption, caption(n).caption); assert.equal(entry.caption.situation, caption(n).situation);
    assert.deepEqual(entry.caption.event_sources, [{ title: event(n).title, url: event(n).url }]);
    assert.equal(entry.likes, 7); assert.equal(entry.dislikes, 2); assert.equal(entry.imageUrl, `/api/caption-images/${id(n)}`);
  }
  assert.equal(liked.find(item => item.caption.id === id(2))?.imageUrl, undefined);
  assert.ok(!liked.find(item => item.caption.id === id(3))?.caption.event_sources?.length);
  const eventReads = f.reads.filter(read => read.url.pathname.endsWith('/published_event_sources'));
  assert.equal(eventReads.length, 2);
  assert.deepEqual(eventReads.map(read => (read.body?.p_generation_ids as string[]).length).sort((a, b) => a - b), [1, 100]);
  assert.doesNotMatch(markup, /could not be loaded|couldn.t be loaded|Private fixture/);
  assert.ok(liked.every(item => !('prompt' in item.caption) && !('source_snapshot' in item.caption)));
});

test('missing attribution setup and attribution read failures keep favorites visible without changing jokes or reactions', async () => {
  for (const options of [{ sourcesMissing: true }, { sourcesFailure: true }]) {
    const f = harness(options); const markup = await f.render(); const liked = f.liked()!;
    assert.deepEqual(liked.map(item => item.caption.id), [id(2), id(1), id(3)]);
    assert.ok(liked.every(item => item.likes === 7 && item.dislikes === 2 && !item.caption.event_sources?.length));
    assert.equal(liked[1].caption.caption, caption(1).caption);
    assert.equal(markup.includes('Event details could not be loaded'), 'sourcesFailure' in options);
    assert.doesNotMatch(markup, /Private fixture|42501|Some liked captions couldn/);
  }
});

test('signed-out favorites do not query captions, votes or attribution', async () => {
  const f = harness({ signedOut: true });
  const markup = await f.render();
  assert.match(markup, /Log in to see the memes/); assert.equal(f.liked(), undefined); assert.equal(f.reads.length, 0);
});
