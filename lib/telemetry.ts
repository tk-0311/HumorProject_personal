import { cookies } from 'next/headers';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createClient } from '@/utils/supabase/server';
import { ChainFailure, telemetryChainContext, type ChainFailureContext } from '@/lib/ai/chain-diagnostics';
import { writeTelemetry, type TelemetryActivity } from './telemetry-writer';

export type TelemetryEvent = {
  route: string;
  method: 'SERVER_ACTION' | 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  success: boolean;
  httpStatus: number;
  durationMs: number;
  errorCategory?: string;
  providerStatus?: number;
  model?: string;
  chainContext?: ChainFailureContext;
  activity?: TelemetryActivity;
};
const actions = new AsyncLocalStorage<{ recorded: boolean; skip: boolean }>();

export function skipActionTelemetry() {
  const action = actions.getStore();
  if (action) action.skip = true;
}

/** One action metric, including unexpected exceptions that bypass a handled result. */
export async function measurePersonalAction<T>(route: string, execute: () => Promise<T>): Promise<T> {
  const state = { recorded: false, skip: false }, startedAt = performance.now();
  return actions.run(state, async () => {
    try {
      const result = await execute();
      if (!state.recorded && !state.skip) {
        const failed = !!(result && typeof result === 'object' && 'error' in result && result.error);
        await recordTelemetry({ route, method: 'SERVER_ACTION', success: !failed, httpStatus: 200,
          durationMs: performance.now() - startedAt, errorCategory: failed ? 'request_failed' : undefined });
      }
      return result;
    } catch (error) {
      if (!state.recorded && !state.skip) await recordTelemetry({ route, method: 'SERVER_ACTION', success: false,
        httpStatus: 500, durationMs: performance.now() - startedAt,
        errorCategory: error instanceof ChainFailure ? error.errorCategory : 'unexpected',
        ...(error instanceof ChainFailure ? { model: error.model, providerStatus: error.status, chainContext: error.context } : {}) });
      throw error;
    }
  });
}

/** Best-effort, allow-listed telemetry. Never pass request or user data here. */
export async function recordTelemetry(event: TelemetryEvent): Promise<void> {
  const action = actions.getStore();
  if (action?.recorded || action?.skip) return;
  if (action) action.recorded = true;
  try {
    const supabase = createClient(await cookies());
    await writeTelemetry(supabase, {
      ...event, surface: 'humor_project', activity: event.activity ?? (event.route === 'caption.generate' ? 'ai' : 'request'),
      chainContext: event.success ? null : telemetryChainContext(event.chainContext),
    });
  } catch {
    // Telemetry is deliberately non-critical to product requests.
  }
}
