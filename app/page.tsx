import { cookies } from 'next/headers';
import GenerateCaptionButton from './components/GenerateCaptionButton';
import { createClient } from '@/utils/supabase/server';
import NavBar from './components/NavBar';
import CaptionFeed from './components/CaptionFeed';
import MemeBrowser from './meme/MemeBrowser';
import { parseMemeFilters, type MemeSearchParams } from '@/lib/meme-search';
import { loadMemeKeywords } from '@/lib/meme-keywords';
import MemeFeedShell from './components/MemeFeedShell';

export const metadata = { title: 'Memes | HumorProject', description: 'Browse the latest campus memes.' };

export default async function Page({ searchParams }: { searchParams: Promise<MemeSearchParams> }) {
  const supabase = createClient(await cookies());
  const { data: { user } } = await supabase.auth.getUser();
  const params = await searchParams;
  const keywordResult = await loadMemeKeywords(supabase);
  const keywords = keywordResult.keywords;
  const { filters, errors } = parseMemeFilters({ keyword: params.keyword, topic: params.topic, page: params.page }, keywords);

  return (
    <>
      <NavBar />
      <MemeFeedShell>
        <section aria-labelledby="feed-title">
          <h1 id="feed-title" className="sr-only">Latest memes</h1>
          <MemeBrowser filters={filters} errors={errors} keywords={keywords} keywordError={keywordResult.error} showFilters={false} browsePath="/">
            <CaptionFeed canVote={!!user} filters={filters} keywords={keywords} layout="grid" browsePath="/" />
          </MemeBrowser>
          <GenerateCaptionButton floatingOnly canGenerate={!!user} />
        </section>
      </MemeFeedShell>
    </>
  );
}
