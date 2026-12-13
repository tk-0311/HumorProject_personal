import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';
import * as reports from '../lib/content-reports';
import type * as Actions from '../app/reports/actions';

const targetId = '22222222-2222-4222-8222-222222222222';
const receipt = { id: '33333333-3333-4333-8333-333333333333', status: 'needs_review', already_reported: false };
const input = { targetType: 'comment', targetId, reason: 'harassment', details: '  Please review this comment.  ' };

const actionSource = ts.transpileModule(readFileSync(resolve(__dirname, '../app/reports/actions.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

// Every Auth/RPC/telemetry dependency is intercepted; these tests cannot write live reports.
function fixture(options: { signedIn?: boolean; authError?: boolean; data?: unknown; error?: { code?: string; message?: string } } = {}) {
  let clients = 0, authCalls = 0;
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const operations: string[] = [];
  const client = {
    auth: { getUser: async () => {
      authCalls++;
      return { data: { user: options.signedIn === false ? null : { id: '11111111-1111-4111-8111-111111111111' } }, error: options.authError ? { message: 'Private Auth detail' } : null };
    } },
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return { data: Object.hasOwn(options, 'data') ? options.data : receipt, error: options.error ?? null };
    },
  };
  const dependencies: Record<string, unknown> = {
    'next/headers': { cookies: async () => ({}) },
    '@/utils/supabase/server': { createClient: () => { clients++; return client; } },
    '@/lib/telemetry': { measurePersonalAction: async (name: string, run: () => Promise<unknown>) => { operations.push(name); return run(); } },
    '@/lib/content-reports': reports,
  };
  const loadedModule = { exports: {} as typeof Actions };
  new Function('require', 'module', 'exports', actionSource)((name: string) => {
    assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency ${name}`);
    return dependencies[name];
  }, loadedModule, loadedModule.exports);
  return { actions: loadedModule.exports, calls, operations, clientCount: () => clients, authCount: () => authCalls };
}

test('report validation bounds reasons, target references and optional details', () => {
  for (const value of [null, [], {}, { ...input, targetType: 'profile' }, { ...input, targetId: targetId + ',unsafe' },
    { ...input, reason: 'delete' }, { ...input, details: [] }, { ...input, details: 'a'.repeat(1001) }]) {
    assert.equal(reports.parseContentReportInput(value), null);
  }
  assert.deepEqual(reports.parseContentReportInput(input), { ...input, details: 'Please review this comment.' });
  assert.equal(reports.parseContentReportInput({ ...input, details: undefined })?.details, '');
  assert.equal(reports.parseContentReportInput({ ...input, details: 'a'.repeat(1000) })?.details.length, 1000);
  assert.equal(reports.parseContentReportInput({ ...input, targetType: 'meme' })?.targetType, 'meme');
});

test('invalid report input never creates a Supabase client or invokes Auth/RPC', async () => {
  const f = fixture();
  assert.ok((await f.actions.submitContentReport({ ...input, targetId: 'not-a-uuid' })).error);
  assert.equal(f.clientCount(), 0);
  assert.equal(f.authCount(), 0);
  assert.equal(f.calls.length, 0);
});

test('reporting requires a verified signed-in user', async () => {
  for (const options of [{ signedIn: false }, { authError: true }]) {
    const f = fixture(options);
    assert.match((await f.actions.submitContentReport(input)).error, /log in/i);
    assert.equal(f.authCount(), 1);
    assert.equal(f.calls.length, 0);
  }
});

test('protected report RPC receives only normalized target and user-supplied report fields', async () => {
  const f = fixture({ data: { ...receipt, reporter_id: 'private-future-field' } });
  const result = await f.actions.submitContentReport({ ...input, reporterId: 'forged-user', status: 'reviewed' });
  assert.deepEqual(f.calls, [{ name: 'submit_content_report', args: {
    p_target_type: 'comment', p_target_id: targetId, p_reason: 'harassment', p_details: 'Please review this comment.',
  } }]);
  assert.deepEqual(result, { error: '', report: receipt });
  assert.deepEqual(f.operations, ['reports.create']);
});

test('duplicate or previously reviewed report receipts are acknowledged without client resubmission', async () => {
  const existing = { ...receipt, status: 'reviewed', already_reported: true };
  const f = fixture({ data: existing });
  assert.deepEqual(await f.actions.submitContentReport({ ...input, targetType: 'meme' }), { error: '', report: existing });
  assert.equal(f.calls.length, 1);
});

test('missing setup, reporting limits and unavailable targets return safe actionable messages', async () => {
  for (const [code, expected] of [['PGRST202', /not available/i], ['42883', /not available/i], ['54000', /limit/i], ['P0002', /no longer available/i], ['42501', /log in/i], ['XX000', /could not be submitted/i]] as const) {
    const f = fixture({ error: { code, message: 'Private database diagnostic and reporter details' } });
    const result = await f.actions.submitContentReport(input);
    assert.match(result.error, expected);
    assert.equal(result.report, undefined);
    assert.doesNotMatch(result.error, /Private|reporter details|diagnostic/);
  }
});

test('malformed or empty RPC receipts never claim a successful report', async () => {
  for (const data of [null, [], {}, { ...receipt, id: 'bad' }, { ...receipt, status: 'deleted' }, { ...receipt, already_reported: undefined }]) {
    const f = fixture({ data });
    const result = await f.actions.submitContentReport(input);
    assert.match(result.error, /could not be confirmed/i);
    assert.equal(result.report, undefined);
  }
});
