import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { test } from 'node:test';
import CampusSourceFooter from '../app/components/CampusSourceFooter';

const event = {
  title: 'Campus film screening & conversation',
  url: 'https://events.columbia.edu/cal/event/eventView.do?b=de&guid=CAL-123&recurrenceId=',
};
const render = (eventSources?: unknown) => renderToStaticMarkup(createElement(CampusSourceFooter, { eventSources }));

test('a published event footer links its title to the original source', () => {
  const markup = render([event]);
  assert.match(markup, /aria-label="Event details"/);
  assert.match(markup, />Event<\/span>/);
  assert.match(markup, />Campus film screening &amp; conversation <span/);
  assert.match(markup, /href="https:\/\/events\.columbia\.edu\/cal\/event\/eventView\.do\?b=de&amp;guid=CAL-123&amp;recurrenceId="/);
  assert.match(markup, /target="_blank" rel="noopener noreferrer"/);
  assert.doesNotMatch(markup, />https:\/\//);
  assert.doesNotMatch(markup, /<button/);
});

test('the campus footer renders verified news and event titles once per original source', () => {
  const article = { kind: 'article', title: 'New dining hall hours', url: 'https://www.columbiaspectator.com/news/2026/12/12/new-dining-hall-hours/' };
  const sources = [article, { kind: 'event', ...event }];
  const markup = renderToStaticMarkup(createElement(CampusSourceFooter, { sources, eventSources: [event] }));
  assert.match(markup, /aria-label="Campus sources"/);
  assert.match(markup, />News<\/span><a href="https:\/\/www\.columbiaspectator\.com\//);
  assert.match(markup, />New dining hall hours <span/);
  assert.equal((markup.match(/<a /g) ?? []).length, 2);
});

test('footer titles are escaped and unsafe or malformed event links never become anchors', () => {
  const title = '<img src=x onerror=alert(1)> "Event"';
  const markup = render([{ ...event, title }]);
  assert.match(markup, /&lt;img src=x onerror=alert\(1\)&gt; &quot;Event&quot;/);
  assert.doesNotMatch(markup, /<img|onerror="/);
  for (const url of [
    'javascript:alert(1)', 'data:text/html,bad', '//events.columbia.edu/event',
    'http://events.columbia.edu/event', 'https://events.columbia.edu.attacker.example/event',
    'https://events.columbia.edu@attacker.example/event', 'https://user:secret@events.columbia.edu/event',
    'https://events.columbia.edu:8443/event', 'https://events.columbia.edu/event#fragment',
    'https://events.columbia.edu/event\nspoofed',
  ]) assert.equal(render([{ ...event, url }]), '', url);
  for (const value of [null, 'text', {}, { url: event.url }, { ...event, title: '' }, { ...event, title: 'x'.repeat(501) }]) {
    assert.equal(render([value]), '');
  }
});

test('distinct event associations remain visible while duplicate links render once', () => {
  const second = { title: 'Another associated event', url: 'https://events.columbia.edu/cal/event/eventView.do?guid=CAL-456' };
  const markup = render([event, { ...event, title: 'A duplicate attribution' }, second]);
  assert.equal((markup.match(/<a /g) ?? []).length, 2);
  assert.match(markup, /Campus film screening/);
  assert.match(markup, /Another associated event/);
  assert.doesNotMatch(markup, /A duplicate attribution/);
  for (const value of [undefined, null, [], {}, 'not published event metadata']) assert.equal(render(value), '');
});

test('the published card keeps its joke and renders the event footer outside the caption button before reactions', async () => {
  // CSS is bundled by Next; SSR must not invoke a server action or make reads.
  const require = createRequire(import.meta.url);
  require.extensions['.css'] = () => {};
  const { default: CaptionCard } = await import('../app/components/CaptionCard');
  const caption = { id: '11111111-1111-4111-8111-111111111111', situation: 'Original topic', caption: 'A short original joke.',
    style: 'dry', created_at: '2026-12-12T12:00:00Z', event_sources: [event] };
  const props = { caption, likes: 4, dislikes: 1, myVote: 0, canVote: false };
  for (const compact of [false, true]) {
    const markup = renderToStaticMarkup(createElement(CaptionCard, { ...props, compact }));
    assert.match(markup, />A short original joke\.<\/button><\/h3><footer /);
    assert.ok(markup.indexOf('aria-label="Event details"') < markup.indexOf('aria-label="Meme reactions"'));
    let openButtons = 0;
    for (const [tag] of markup.matchAll(/<\/?button\b[^>]*>|<a\b[^>]*>/g)) {
      if (tag.startsWith('</button')) openButtons--;
      else if (tag.startsWith('<button')) openButtons++;
      else assert.equal(openButtons, 0, 'external and login links must remain outside buttons');
    }
    assert.match(markup, /Log in to like this meme/);
  }
  const ordinary = renderToStaticMarkup(createElement(CaptionCard, { ...props, caption: { ...caption, event_sources: undefined } }));
  assert.match(ordinary, /A short original joke\./); assert.doesNotMatch(ordinary, /Event details|events\.columbia\.edu/);
  const featured = renderToStaticMarkup(createElement(CaptionCard, { ...props, featured: true }));
  assert.match(featured, new RegExp(`id="columbia-now-caption-${caption.id}"`));
  assert.doesNotMatch(featured, /<time|AI caption/);
  assert.match(featured, /aria-label="Event details"/);
});
