import type { SupabaseClient } from '@supabase/supabase-js';

export type TelemetryActivity = 'request' | 'ai' | 'job';
export type TelemetryMethod = 'SERVER_ACTION' | 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type TelemetryEvent = {
  route: string; method: TelemetryMethod; success: boolean; httpStatus: number; durationMs: number;
  surface: 'admin_panel' | 'humor_project' | 'prompt_studio'; activity: TelemetryActivity;
  errorCategory?: string; providerStatus?: number; model?: string; chainContext?: Record<string, unknown> | null;
};
type RpcError = { code?: string };
const missingFunction = (error: RpcError | null | undefined) => error?.code === 'PGRST202' || error?.code === '42883';
const duration = (value: number, limit: number) => Number.isFinite(value) ? Math.min(limit, Math.max(0, Math.round(value))) : 0;
const boundedText = (value: unknown, limit: number) => typeof value === 'string' && value.trim() ? value.slice(0, limit) : null;
const httpStatus = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
const phases = new Set(['input_validation', 'chain_configuration', 'credentials', 'provider_request', 'provider_response', 'output_validation', 'image_upload', 'draft_save']);
const providers = new Set(['gemini', 'openai', 'grok', 'anthropic', 'openai_compatible']);

/** Only bounded diagnostic metadata crosses this boundary; never send exception messages or inputs. */
export function safeTelemetryContext(value: unknown, success: boolean): Record<string, unknown> | null {
  if (success || !value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  if (typeof input.phase !== 'string' || !phases.has(input.phase)) return null;
  const result: Record<string, unknown> = { phase: input.phase };
  if (['admin_panel', 'humor_project', 'prompt_studio'].includes(String(input.surface))) result.surface = input.surface;
  if (typeof input.stepId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.stepId)) result.stepId = input.stepId;
  const title = boundedText(input.stepTitle, 80);
  if (title) result.stepTitle = title;
  for (const key of ['stepIndex', 'stepCount', 'stepPosition']) {
    const number = input[key];
    if (typeof number === 'number' && Number.isInteger(number) && number >= 1 && number <= 20) result[key] = number;
  }
  if (result.stepIndex && (!result.stepCount || !title || Number(result.stepIndex) > Number(result.stepCount))) delete result.stepIndex;
  if (typeof input.stepDurationMs === 'number' && Number.isFinite(input.stepDurationMs)) result.stepDurationMs = duration(input.stepDurationMs, 3600000);
  if (typeof input.provider === 'string' && providers.has(input.provider)) result.provider = input.provider;
  if (typeof input.includeImage === 'boolean') result.includeImage = input.includeImage;
  return result;
}

function legacyContext(route: string, context: Record<string, unknown> | null) {
  if (route !== 'caption.generate' || !context || !['admin_panel', 'humor_project'].includes(String(context.surface))) return null;
  if (['stepIndex', 'stepCount', 'stepPosition'].some(key => typeof context[key] === 'number' && Number(context[key]) > 5)) return null;
  return { ...context, ...(typeof context.stepDurationMs === 'number' ? { stepDurationMs: duration(context.stepDurationMs, 120000) } : {}) };
}

/** Best effort, one bounded attempt; fall back only when the new RPC is absent. */
export async function writeTelemetry(client: Pick<SupabaseClient, 'rpc'>, event: TelemetryEvent, timeoutMs = 1500): Promise<void> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const context = safeTelemetryContext(event.chainContext ? { ...event.chainContext, surface: event.surface } : null, event.success);
    const payload = {
      p_route: event.route, p_method: event.method, p_success: event.success,
      p_duration_ms: duration(event.durationMs, 3600000), p_http_status: httpStatus(event.httpStatus),
      p_error_category: event.success ? null : boundedText(event.errorCategory, 80),
      p_provider_status: httpStatus(event.providerStatus), p_model: boundedText(event.model, 100), p_chain_context: context,
    };
    const call = async (name: string, args: Record<string, unknown>) => {
      const pending = client.rpc(name, args);
      return await (typeof pending.abortSignal === 'function' ? pending.abortSignal(controller.signal) : pending);
    };
    const work = async () => {
      let result = await call('record_app_telemetry_v4', { ...payload, p_surface: event.surface, p_activity: event.activity });
      if (controller.signal.aborted) return;
      if (missingFunction(result.error)) {
        result = await call('record_app_telemetry_v3', { ...payload, p_duration_ms: duration(event.durationMs, 120000), p_chain_context: legacyContext(event.route, context) });
      }
      if (!controller.signal.aborted && result.error) console.warn('[telemetry] Metric write was rejected.', /^[A-Z0-9]{2,16}$/.test(result.error.code ?? '') ? result.error.code : 'unknown');
    };
    await Promise.race([work(), new Promise<void>(resolve => { timer = setTimeout(() => { controller.abort(); resolve(); }, Math.max(1, timeoutMs)); })]);
  } catch {
    console.warn('[telemetry] Metric write could not complete.');
  } finally {
    if (timer) clearTimeout(timer);
    controller.abort();
  }
}
