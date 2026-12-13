'use server';
import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { createClient } from '@/utils/supabase/server';
import { ImageSelectionError, resolveImageInput } from '@/lib/storage/saved-images';
import { persistCaptionGenerationImage } from '@/lib/storage/caption-generation-image';
import { validCaptionSelection } from '@/lib/ai/caption-options';
import { parseCaptionPromptChain } from '@/lib/ai/prompt-chain';
import { generateWithChain } from '@/lib/ai/generate-captions';
import { ProviderError } from '@/lib/ai/ai-provider';
import { ChainFailure, type ChainFailureContext } from '@/lib/ai/chain-diagnostics';
import { recordTelemetry, measurePersonalAction } from '@/lib/telemetry';
import { publishWithKeywords } from '@/lib/ai/publish-with-keywords';
import { getCaptionImageDescription } from '@/lib/ai/caption-image-descriptions';
import { imageFingerprint } from '@/lib/storage/image-deduplication';


export type CaptionOptionsState = { error: string; warning?: string; draftId: string; captions: string[] };
async function generateCaptionOptionsImpl(form: FormData): Promise<CaptionOptionsState> {
  const startedAt = performance.now();
  let telemetryRecorded = false;
  let telemetryContext: ChainFailureContext | undefined = { surface: 'humor_project', phase: 'input_validation' };
  let telemetryModel: string | undefined;
  let telemetryProviderStatus: number | undefined;
  const finish = async (state: CaptionOptionsState, success: boolean, errorCategory?: string): Promise<CaptionOptionsState> => {
    if (!telemetryRecorded) {
      telemetryRecorded = true;
      await recordTelemetry({ route: 'caption.generate', method: 'SERVER_ACTION', success, httpStatus: 200, durationMs: performance.now() - startedAt, errorCategory, providerStatus: telemetryProviderStatus, model: telemetryModel, chainContext: telemetryContext });
    }
    return state;
  };
  const failure = (error: string, category = 'validation'): Promise<CaptionOptionsState> => finish({ error, draftId: '', captions: [] }, false, category);
  const supabase = createClient(await cookies());
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return failure('Please log in before generating captions.', 'authentication');
  let photo;
  try { photo = await resolveImageInput(supabase, form); }
  catch (error) { return failure((error as Error).message); }
  const imageBytes = Buffer.from(photo.bytes);
  let imageHash: string;
  let cachedImageDescription: string | null;
  try {
    imageHash = await imageFingerprint(imageBytes);
    cachedImageDescription = await getCaptionImageDescription(supabase, imageHash);
  } catch (error) {
    return failure((error as Error).message, 'image_description_cache');
  }
  telemetryContext = { surface: 'humor_project', phase: 'chain_configuration' };
  const { data: allowed, error: limitError } = await supabase.rpc('claim_caption_attempt');
  if (limitError) return failure('Could not check your generation allowance. Please try again.', 'database');
  if (!allowed) return failure('You’ve generated your 10 caption sets for today. Come back tomorrow (UTC).', 'rate_limit');
  const configuredChainResult = await supabase.rpc('get_prompt_chain_for_surface', { p_surface: 'humor_project', p_include_disabled: false });
  const promptChain = parseCaptionPromptChain(configuredChainResult.data);
  if (configuredChainResult.error || !promptChain) return failure('Caption generation is temporarily unavailable. Please try again later.', 'configuration');
  const prompt = `Caption chain: ${promptChain.steps.map(step => step.title).join(' → ')}`;
  let captions: string[];
  let modelUsed: string;
  let imageDescription: string;
  try {
    const result = await generateWithChain(supabase, promptChain, 'all',
      { mimeType: photo.mime, base64: imageBytes.toString('base64') },
      imageHash,
      (model, status) => { telemetryModel = model; telemetryProviderStatus = status; },
      cachedImageDescription ?? undefined);
    captions = result.captions; modelUsed = result.model;
    imageDescription = result.imageDescription;
  } catch (error) {
    if (error instanceof ChainFailure) {
      telemetryContext = { ...error.context, surface: 'humor_project' };
      telemetryModel = error.model; telemetryProviderStatus = error.status;
      return failure(error.status === 429 ? 'Caption generation is busy. Please try again shortly.' : 'Could not generate captions. Please try again later.', error.errorCategory);
    }
    if (error instanceof ProviderError) {
      telemetryContext = undefined;
      return failure(error.status === 429
        ? 'Caption generation is busy. Please try again shortly.'
        : 'Could not generate captions. Please try again or use another photo.', error.status === 429 ? 'rate_limit' : 'prompt_studio_error');
    }
    telemetryContext = undefined;
    return failure('Caption generation is temporarily unavailable. Please try again later.', 'caption_generation_error');
  }
  telemetryContext = { surface: 'humor_project', phase: 'image_upload' };
  let storedImage: { path: string; warning: string };
  try {
    storedImage = await persistCaptionGenerationImage(supabase, { userId: user.id, photo, imageHash, imageDescription, cachedImageDescription });
  } catch (error) { return failure(error instanceof ImageSelectionError ? error.message : 'Your photo could not be checked or saved. Please try again.', 'image_upload'); }
  const imagePath = storedImage.path, warning = storedImage.warning;
  telemetryContext = { surface: 'humor_project', phase: 'draft_save' };
  // Options, prompt, and image stay private until the owner chooses a caption.
  const { data, error } = await supabase.rpc('save_caption_draft',{p_image_path:imagePath,p_prompt:prompt,p_style:'mixed',p_model:modelUsed,p_captions:captions});
  if (error || !data) {
    // This photo may be shared with a simultaneous draft save. Unused files can
    // be removed from the admin image library without deleting another draft's photo.
    return failure(error?.code === 'P0001'
      ? 'You’ve generated your 10 caption sets for today. Come back tomorrow (UTC).'
      : 'Your caption options could not be saved. Please try again.', error?.code === 'P0001' ? 'rate_limit' : 'database');
  }
  return finish({ error: '', warning, draftId: data as string, captions }, true);
}

async function publishCaptionChoiceImpl(draftId: string, index: number): Promise<{ error: string; id: string }> {
  const startedAt = performance.now();
  const finish = async (result: { error: string; id: string }, success: boolean, errorCategory?: string) => {
    await recordTelemetry({ route: 'caption.publish', method: 'SERVER_ACTION', success, httpStatus: 200, durationMs: performance.now() - startedAt, errorCategory });
    return result;
  };
  if (!validCaptionSelection(draftId, index)) return finish({ error: 'Choose one of the generated captions.', id: '' }, false, 'validation');
  const supabase = createClient(await cookies());
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return finish({ error: 'Please log in before publishing.', id: '' }, false, 'authentication');
  let id: string;
  try { id = await publishWithKeywords(supabase, draftId, index); }
  catch { return finish({ error: 'Your caption could not be confirmed with keywords. Please retry publishing.', id: '' }, false, 'publication'); }
  revalidatePath('/'); revalidatePath('/captions'); revalidatePath('/meme');
  return finish({ error: '', id }, true);
}

export async function generateCaptionOptions(form: FormData): Promise<CaptionOptionsState> {
  return measurePersonalAction('caption.generate', () => generateCaptionOptionsImpl(form));
}

export async function publishCaptionChoice(draftId: string, index: number): Promise<{ error: string; id: string }> {
  return measurePersonalAction('caption.publish', () => publishCaptionChoiceImpl(draftId, index));
}
