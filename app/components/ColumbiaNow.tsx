import Link from 'next/link';
import { FEATURED_MEME_COUNT, type FeedItem } from '@/lib/caption-feed';
import CaptionCard from './CaptionCard';

export default function ColumbiaNow({ items, canVote }: { items: FeedItem[]; canVote: boolean }) {
  if (!items.length) return null;

  return (
    <section aria-labelledby="columbia-now-title" className="mb-9 sm:mb-11">
      <header className="mb-5 flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
        <div>
          <h2 id="columbia-now-title" className="text-2xl leading-tight font-extrabold tracking-tight sm:text-4xl">Columbia Now</h2>
          <p className="mt-1 text-sm text-[var(--muted)] sm:text-base">Campus news and events, in memes.</p>
        </div>
        <Link
          href="/meme?source=campus"
          aria-label="See all Columbia Now memes"
          className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded text-sm font-semibold underline underline-offset-4 hover:text-[var(--accent-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-strong)] sm:text-base"
        >
          See all <span aria-hidden="true">→</span>
        </Link>
      </header>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-5 lg:grid-cols-4">
        {items.slice(0, FEATURED_MEME_COUNT).map(({ caption, imageUrl, likes, dislikes, myVote }) => (
          <CaptionCard
            key={caption.id}
            caption={caption}
            imageUrl={imageUrl}
            likes={likes}
            dislikes={dislikes}
            myVote={myVote}
            canVote={canVote}
            compact
            featured
          />
        ))}
      </div>
    </section>
  );
}
