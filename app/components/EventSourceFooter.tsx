import { parsePublishedEventSource } from '../../lib/published-event-sources';

export default function EventSourceFooter({ sources }: { sources?: unknown }) {
  if (!Array.isArray(sources)) return null;
  const seen = new Set<string>();
  const events = sources.flatMap(value => {
    const event = parsePublishedEventSource(value);
    if (!event || seen.has(event.url)) return [];
    seen.add(event.url);
    return [event];
  });
  if (!events.length) return null;

  return <footer aria-label="Event details" className="mb-4 space-y-3 text-sm leading-relaxed text-[var(--muted)]">
    {events.map(event => <div key={event.url} className="min-w-0">
      <p className="break-words font-medium text-[var(--foreground)]">{event.title}</p>
      <a href={event.url} target="_blank" rel="noopener noreferrer" className="block break-all rounded underline underline-offset-2 hover:text-[var(--accent-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-strong)]">{event.url}</a>
    </div>)}
  </footer>;
}
