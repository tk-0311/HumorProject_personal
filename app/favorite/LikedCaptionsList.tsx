'use client';

import { useState } from 'react';
import Link from 'next/link';
import CaptionCard, { type Caption } from '../components/CaptionCard';

type LikedCaption = {
  caption: Caption;
  likes: number;
  dislikes: number;
  imageUrl?: string;
};

export default function LikedCaptionsList({ initialCaptions }: { initialCaptions: LikedCaption[] }) {
  const [captions, setCaptions] = useState(initialCaptions);

  if (!captions.length) {
    return (
      <section className="app-surface rounded-2xl border border-[var(--border)] p-6 text-center">
        <h2 className="text-xl font-bold">No liked memes yet</h2>
        <p className="my-3 text-[var(--muted)]">Tap the thumbs-up button on a meme and it’ll show up here.</p>
        <Link href="/meme" className="font-bold underline">Browse memes</Link>
      </section>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
      {captions.map(({ caption, likes, dislikes, imageUrl }) => (
        <CaptionCard
          key={caption.id}
          caption={caption}
          likes={likes}
          dislikes={dislikes}
          myVote={1}
          canVote
          compact
          imageUrl={imageUrl}
          onVoteChange={(value) => {
            if (value !== 1) setCaptions((current) => current.filter((item) => item.caption.id !== caption.id));
          }}
        />
      ))}
    </div>
  );
}
