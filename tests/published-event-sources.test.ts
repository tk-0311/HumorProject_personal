import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { loadPublishedEventSources, parsePublishedEventSource } from '../lib/published-event-sources';

const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const source = (generation = id(1), suffix = 'one') => ({ generation_id: generation, title: `Event ${suffix}`, url: `https://events.columbia.edu/cal/event/${suffix}?b=de&guid=${suffix}` });
type Read = { url: URL; method: string; body: Record<string, unknown> };
function fixture(options: { rows?: unknown; pages?: unknown[]; failAt?: number; code?: string; throws?: boolean } = {}) {
  const calls: Read[] = [];
  const client = createClient('https://event-source-fixture.supabase.co', 'public-fixture-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input));
      calls.push({ url, method: init?.method ?? 'GET', body: JSON.parse(String(init?.body ?? '{}')) });
      assert.equal(url.pathname, '/rest/v1/rpc/published_event_sources');
      assert.equal(init?.method, 'POST', 'the only destination is a read-only RPC');
      if (options.throws) throw new Error('secret transport detail');
      if (options.failAt === calls.length) return Response.json({ code: options.code ?? '42501', message: 'secret database detail' }, { status: 403 });
      return Response.json(options.pages ? options.pages[calls.length - 1] : Object.hasOwn(options, 'rows') ? options.rows : []);
    } },
  });
  return { client, calls };
}

test('event source parsing retains the original safe URL and accepts only bounded public event details', () => {
  const value = source();
  assert.deepEqual(parsePublishedEventSource({ title: '  A campus event  ', url: value.url }), { title: 'A campus event', url: value.url });
  assert.deepEqual(parsePublishedEventSource({ title: '<script>event title</script>', url: value.url }), { title: '<script>event title</script>', url: value.url });
  for (const value of [null, [], {}, { title: '', url: source().url }, { title: '  ', url: source().url },
    { title: 'x'.repeat(501), url: source().url }, { title: 'bad\u0000title', url: source().url },
    { title: 'bad\ud800title', url: source().url }, { title: 'Event', url: 'x'.repeat(2049) }]) {
    assert.equal(parsePublishedEventSource(value), null);
  }
  for (const url of ['javascript:alert(1)', 'http://events.columbia.edu/calendar', '//events.columbia.edu/calendar',
    'https://events.columbia.edu.evil.test/calendar', 'https://events.columbia.edu@evil.test/calendar',
    'https://user:secret@events.columbia.edu/calendar', 'https://events.columbia.edu:443/calendar',
    'https://events.columbia.edu/calendar#fragment', 'https://events.columbia.edu/with space',
    'https://events.columbia.edu/with\nline', 'https://events.columbia.edu/with\\slash']) {
    assert.equal(parsePublishedEventSource({ title: 'Event', url }), null, url);
  }
});

test('source reads batch only normalized requested IDs and retain multiple distinct event links per caption', async () => {
  const first = source(), another = source(id(1), 'two'), otherCaption = source(id(2));
  const f = fixture({ rows: [first, { ...first, title: 'Repeated association' }, another, otherCaption] });
  const result = await loadPublishedEventSources(f.client, [id(1), id(2), id(1)]);
  assert.equal(result.error, undefined); assert.equal(result.setupRequired, false);
  assert.deepEqual(result.byGeneration.get(id(1)), [
    { title: first.title, url: first.url }, { title: another.title, url: another.url },
  ]);
  assert.deepEqual(result.byGeneration.get(id(2)), [{ title: otherCaption.title, url: otherCaption.url }]);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].body, { p_generation_ids: [id(1), id(2)] });
  assert.equal(f.calls[0].url.searchParams.get('order'), 'generation_id.asc,url.asc');
  assert.equal(f.calls[0].url.searchParams.get('offset'), '0');
  assert.equal(f.calls[0].url.searchParams.get('limit'), '1000');
  assert.doesNotMatch(JSON.stringify(f.calls[0].body), /prompt|source_snapshot|model|user_id|token|password/);
});

test('empty or invalid ID batches never contact the database', async () => {
  const empty = fixture();
  const none = await loadPublishedEventSources(empty.client, []);
  assert.equal(none.byGeneration.size, 0); assert.equal(none.error, undefined); assert.equal(empty.calls.length, 0);
  for (const ids of [['bad'], [id(1), 'bad'], Array.from({ length: 101 }, (_, n) => id(n + 1))]) {
    const f = fixture(); const result = await loadPublishedEventSources(f.client, ids);
    assert.equal(result.byGeneration.size, 0); assert.ok(result.error); assert.equal(f.calls.length, 0);
  }
});

test('missing setup is distinct from unavailable reads and private failure messages are never returned', async () => {
  for (const code of ['PGRST202', '42883']) {
    const f = fixture({ failAt: 1, code });
    const result = await loadPublishedEventSources(f.client, [id(1)]);
    assert.equal(result.setupRequired, true); assert.equal(result.error, undefined); assert.equal(result.byGeneration.size, 0);
  }
  for (const options of [{ failAt: 1 }, { throws: true }]) {
    const f = fixture(options); const result = await loadPublishedEventSources(f.client, [id(1)]);
    assert.equal(result.setupRequired, false); assert.equal(result.byGeneration.size, 0); assert.ok(result.error);
    assert.doesNotMatch(result.error!, /secret|42501|fixture|database detail|transport detail/);
    assert.equal(f.calls.length, 1);
  }
});

test('foreign captions, malformed rows and unsafe event details invalidate only attribution data', async () => {
  const first = source();
  for (const rows of [null, {}, [null], [{ ...first, generation_id: id(99) }], [{ ...first, generation_id: 'bad' }],
    [{ ...first, body: 'private source facts' }], [{ ...first, title: '' }], [{ ...first, url: 'javascript:alert(1)' }]]) {
    const f = fixture({ rows }); const result = await loadPublishedEventSources(f.client, [id(1)]);
    assert.ok(result.error); assert.equal(result.byGeneration.size, 0); assert.equal(result.setupRequired, false);
    assert.doesNotMatch(result.error!, /private source facts|javascript|bad/);
  }
});

test('event association pagination preserves every link and drops partial data when a later read fails', async () => {
  const page = Array.from({ length: 1000 }, (_, n) => source(id(1), `event-${String(n).padStart(4, '0')}`));
  const last = source(id(1), 'last');
  const f = fixture({ pages: [page, [last]] });
  const result = await loadPublishedEventSources(f.client, [id(1)]);
  assert.equal(result.byGeneration.get(id(1))?.length, 1001); assert.equal(result.error, undefined);
  assert.equal(f.calls.length, 2); assert.equal(f.calls[1].url.searchParams.get('offset'), '1000');
  assert.deepEqual(result.byGeneration.get(id(1))?.at(-1), { title: last.title, url: last.url });
  const failed = fixture({ pages: [page], failAt: 2 });
  const incomplete = await loadPublishedEventSources(failed.client, [id(1)]);
  assert.ok(incomplete.error); assert.equal(incomplete.byGeneration.size, 0); assert.equal(failed.calls.length, 2);
  const repeated = fixture({ pages: [page, page] });
  const ignoredRange = await loadPublishedEventSources(repeated.client, [id(1)]);
  assert.ok(ignoredRange.error); assert.equal(ignoredRange.byGeneration.size, 0); assert.equal(repeated.calls.length, 2);
});
