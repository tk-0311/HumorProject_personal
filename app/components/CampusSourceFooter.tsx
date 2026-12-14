import { parsePublishedCampusSource, type PublishedCampusSource } from '@/lib/published-campus-sources';
import { parsePublishedEventSource } from '@/lib/published-event-sources';

export default function CampusSourceFooter({ sources, eventSources }: { sources?: unknown; eventSources?: unknown }) {
  const published = Array.isArray(sources) ? sources.map(parsePublishedCampusSource) : [];
  const legacyEvents = Array.isArray(eventSources) ? eventSources.map(value => {
    const event = parsePublishedEventSource(value);
    return event ? { kind: 'event' as const, ...event } : null;
  }) : [];
  const unique = new Map<string, PublishedCampusSource>();
  for (const source of [...published, ...legacyEvents]) {
    if (source && !unique.has(source.url)) unique.set(source.url, source);
  }
  if (!unique.size) return null;

  const links = [...unique.values()];
  return <footer aria-label={links.every(source => source.kind === 'event') ? 'Event details' : 'Campus sources'} className="mb-3 space-y-1.5 text-sm leading-snug text-[var(--muted)]">
    {links.map(source => <div key={source.url} className="flex min-w-0 items-start gap-2">
      <span className={`shrink-0 rounded px-1.5 py-0.5 text-xs font-semibold text-[var(--foreground)] ${source.kind === 'event' ? 'bg-[color-mix(in_srgb,var(--accent)_34%,var(--background))]' : 'bg-[color-mix(in_srgb,#83b7ff_28%,var(--background))]'}`}>{source.kind === 'event' ? 'Event' : 'News'}</span>
      <a href={source.url} target="_blank" rel="noopener noreferrer" className="min-w-0 break-words rounded py-0.5 font-medium underline decoration-[var(--border)] underline-offset-2 hover:text-[var(--accent-strong)] hover:decoration-current focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-strong)]">{source.title} <span aria-hidden="true">↗</span><span className="sr-only"> (opens in a new tab)</span></a>
    </div>)}
  </footer>;
}
