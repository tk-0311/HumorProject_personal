import { cookies } from 'next/headers';
import GenerateCaptionButton from './components/GenerateCaptionButton';
import { createClient } from '@/utils/supabase/server';
import NavBar from './components/NavBar';
import CaptionFeed from './components/CaptionFeed';
import MemeBrowser from './meme/MemeBrowser';
import { parseMemeFilters, type MemeSearchParams } from '@/lib/meme-search';
import { loadMemeKeywords } from '@/lib/meme-keywords';
import MemeFeedShell from './components/MemeFeedShell';
import { loadColumbiaNowPreview } from '@/lib/caption-feed';
import CaptionVoteProvider from './components/CaptionVoteProvider';
import ColumbiaNow from './components/ColumbiaNow';

export const metadata = { title: 'Memes | HumorProject', description: 'Browse the latest campus memes.' };

export default async function Page({ searchParams }: { searchParams: Promise<MemeSearchParams> }) {
  const supabase = createClient(await cookies());
  const [{ data: { user } }, params, keywordResult] = await Promise.all([
    supabase.auth.getUser(), searchParams, loadMemeKeywords(supabase),
  ]);
  const keywords = keywordResult.keywords;
  const { filters, errors } = parseMemeFilters({ keyword: params.keyword, topic: params.topic, page: params.page }, keywords);
  const featuredItems = await loadColumbiaNowPreview(supabase, !!user);

  return (
    <>
      <NavBar />
      <MemeFeedShell>
        <h1 className="sr-only">Memes</h1>
        <CaptionVoteProvider>
          <ColumbiaNow items={featuredItems} canVote={!!user} />
          <section aria-labelledby="feed-title">
            <h2 id="feed-title" className="mb-5 text-3xl font-extrabold tracking-tight sm:text-4xl">All memes</h2>
            <MemeBrowser filters={filters} errors={errors} keywords={keywords} keywordError={keywordResult.error} showFilters={false} browsePath="/">
              <CaptionFeed canVote={!!user} filters={filters} keywords={keywords} layout="grid" browsePath="/" />
            </MemeBrowser>
            <GenerateCaptionButton floatingOnly canGenerate={!!user} />
          </section>
        </CaptionVoteProvider>
      </MemeFeedShell>
    </>
  );
}
