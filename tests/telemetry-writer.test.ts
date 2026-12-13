import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { writeTelemetry, safeTelemetryContext, type TelemetryEvent } from '../lib/telemetry-writer';

const base: TelemetryEvent = { route: 'studio.service.source-concepts', method: 'POST', success: true,
  httpStatus: 200, durationMs: 234567, surface: 'prompt_studio', activity: 'ai', model: 'saved-model' };
function fixture() {
  const calls: { name: string; args: Record<string, unknown>; signal?: AbortSignal }[] = [];
  const client = { rpc(name: string, args: Record<string, unknown>) {
    const call = { name, args, signal: undefined as AbortSignal | undefined }; calls.push(call);
    const result = { error: null };
    return { abortSignal(signal: AbortSignal) { call.signal = signal; return Promise.resolve(result); } };
  } } as unknown as Pick<SupabaseClient, 'rpc'>;
  return { calls, client };
}

test('v4 preserves slow request timing, identifies app/activity, and never stores successful context', async () => {
  const { calls, client } = fixture();
  await writeTelemetry(client, { ...base, chainContext: { phase: 'provider_request', stepTitle: 'Never store successful context' } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'record_app_telemetry_v4');
  assert.equal(calls[0].args.p_duration_ms, 234567);
  assert.equal(calls[0].args.p_surface, 'prompt_studio');
  assert.equal(calls[0].args.p_activity, 'ai');
  assert.equal(calls[0].args.p_chain_context, null);
  assert.equal(calls[0].args.p_provider_status, null, 'remote success must not fabricate a provider status');
  assert.ok(calls[0].signal);
});

test('missing v4 alone triggers bounded legacy fallback, with compatible diagnostics only', async () => {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const client = { rpc: async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args }); return { error: calls.length === 1 ? { code: 'PGRST202' } : null };
  } } as unknown as Pick<SupabaseClient, 'rpc'>;
  await writeTelemetry(client, { ...base, success: false, chainContext: { surface: 'prompt_studio', phase: 'output_validation', stepIndex: 12, stepCount: 20, stepTitle: 'Saved title', stepDurationMs: 230000 } });
  assert.deepEqual(calls.map(call => call.name), ['record_app_telemetry_v4', 'record_app_telemetry_v3']);
  assert.equal(calls[1].args.p_duration_ms, 120000);
  assert.equal(calls[1].args.p_chain_context, null);
  assert.equal(Object.hasOwn(calls[1].args, 'p_surface'), false);
  calls.length = 0;
  await writeTelemetry(client, { ...base, route: 'caption.generate', surface: 'humor_project', success: false,
    chainContext: { surface: 'humor_project', phase: 'provider_request', stepIndex: 2, stepCount: 3, stepTitle: 'Saved title', stepDurationMs: 230000 } });
  assert.equal((calls[1].args.p_chain_context as unknown as Record<string, unknown>).stepDurationMs, 120000);
});

test('authorization and validation errors never trigger a second write or disclose private messages', async () => {
  for (const code of ['42501', '22023', 'PGRST204']) {
    const calls: string[] = [], warnings: unknown[][] = [];
    const oldWarn = console.warn;
    console.warn = (...args) => { warnings.push(args); };
    try {
      const client = { rpc: async (name: string) => { calls.push(name); return { error: { code, message: 'Private database detail', details: 'Private payload' } }; } } as unknown as Pick<SupabaseClient, 'rpc'>;
      await writeTelemetry(client, base);
      assert.deepEqual(calls, ['record_app_telemetry_v4']);
      assert.ok(warnings.length);
      assert.doesNotMatch(JSON.stringify(warnings), /Private/);
    } finally { console.warn = oldWarn; }
  }
});

test('unresponsive telemetry cannot block a product response, even without builder abort support', async () => {
  const client = { rpc: () => new Promise(() => {}) } as unknown as Pick<SupabaseClient, 'rpc'>;
  const startedAt = performance.now();
  await writeTelemetry(client, base, 15);
  assert.ok(performance.now() - startedAt < 500);
});

test('diagnostics allow only bounded metadata, including twenty links and real slow-step timing', () => {
  const result = safeTelemetryContext({ phase: 'provider_response', surface: 'prompt_studio', stepIndex: 20, stepCount: 20,
    stepTitle: 'x'.repeat(100), stepDurationMs: 234567, provider: 'gemini', includeImage: false,
    prompt: 'secret prompt', error: 'secret response', token: 'secret credential', userId: 'secret identity' }, false)!;
  assert.equal(result.stepIndex, 20);
  assert.equal(result.stepDurationMs, 234567);
  assert.equal(String(result.stepTitle).length, 80);
  assert.equal(Object.hasOwn(result, 'prompt'), false);
  assert.equal(Object.hasOwn(result, 'token'), false);
  assert.equal(safeTelemetryContext({ phase: 'unknown' }, false), null);
  assert.equal(safeTelemetryContext({ phase: 'provider_request' }, true), null);
});

test('failed contexts always identify the measured application even if incoming context lacks or names a different surface', async () => {
  for (const surface of [undefined, 'admin_panel']) {
    const { calls, client } = fixture();
    await writeTelemetry(client, { ...base, surface: 'humor_project', success: false,
      chainContext: { phase: 'provider_request', ...(surface ? { surface } : {}) } });
    assert.equal((calls[0].args.p_chain_context as Record<string, unknown>).surface, 'humor_project');
  }
});
