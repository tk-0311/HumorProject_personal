import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { test } from 'node:test';
import ts from 'typescript';
import * as diagnostics from '../lib/ai/chain-diagnostics';
import type * as Telemetry from '../lib/telemetry';

const source = ts.transpileModule(readFileSync(resolve(__dirname, '../lib/telemetry.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
function fixture() {
  const events: Record<string, unknown>[] = [];
  const client = {};
  const dependencies: Record<string, unknown> = {
    'node:async_hooks': { AsyncLocalStorage },
    'next/headers': { cookies: async () => ({}) },
    '@/utils/supabase/server': { createClient: () => client },
    '@/lib/ai/chain-diagnostics': diagnostics,
    './telemetry-writer': { writeTelemetry: async (actual: unknown, event: Record<string, unknown>) => { assert.equal(actual, client); events.push(event); } },
  };
  const module = { exports: {} as typeof Telemetry };
  new Function('require', 'module', 'exports', source)((name: string) => {
    assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency ${name}`);
    return dependencies[name];
  }, module, module.exports);
  return { events, telemetry: module.exports };
}

test('handled action results keep transport 200 while distinguishing operation success', async () => {
  const { events, telemetry } = fixture();
  const result = await telemetry.measurePersonalAction('profile.save', async () => ({ error: 'Profile could not be saved.' }));
  assert.equal(result.error, 'Profile could not be saved.');
  assert.equal(events.length, 1);
  assert.equal(events[0].httpStatus, 200);
  assert.equal(events[0].success, false);
  assert.equal(events[0].surface, 'humor_project');
  assert.equal(events[0].activity, 'request');
  assert.doesNotMatch(JSON.stringify(events), /Profile could/);
});

test('explicit handled metrics are not counted a second time at the action boundary', async () => {
  const { events, telemetry } = fixture();
  await telemetry.measurePersonalAction('caption.generate', async () => {
    await telemetry.recordTelemetry({ route: 'caption.generate', method: 'SERVER_ACTION', success: true, httpStatus: 200, durationMs: 230000, model: 'final-model' });
    return { captions: ['Private caption'], error: '' };
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].durationMs, 230000);
  assert.equal(events[0].activity, 'ai');
  assert.equal(events[0].providerStatus, undefined);
  assert.doesNotMatch(JSON.stringify(events), /Private caption/);
});

test('unexpected failures record one 500 event and preserve the original exception', async () => {
  const { events, telemetry } = fixture(), failure = new Error('Private database detail');
  await assert.rejects(telemetry.measurePersonalAction('vote.submit', async () => { throw failure; }), error => error === failure);
  assert.equal(events.length, 1);
  assert.equal(events[0].httpStatus, 500);
  assert.equal(events[0].success, false);
  assert.equal(events[0].errorCategory, 'unexpected');
  assert.doesNotMatch(JSON.stringify(events), /Private/);
});

test('anonymous feed reads skip the authenticated telemetry writer', async () => {
  const { events, telemetry } = fixture();
  await telemetry.measurePersonalAction('feed.load', async () => { telemetry.skipActionTelemetry(); return { items: [], error: '' }; });
  assert.equal(events.length, 0);
});
