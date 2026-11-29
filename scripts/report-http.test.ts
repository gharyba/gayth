import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { demoNowMs } from '../src/domain/fixture.ts';
import { openFoundation } from '../src/server/foundation.ts';
import { openDatabase } from '../src/server/db.ts';
import { parseExtraction } from '../src/server/extraction.ts';
import { createReportHandlers } from '../src/server/report-http.ts';

const origin = 'http://127.0.0.1:3000';
const text = "L'irrigation est coupée aujourd'hui.";
const models = { requestedModel: 'gemini-4-hydrogen', returnedModel: 'gemini-4-hydrogen' } as const;
const extraction = {
  language: 'fr',
  facts: [{ category: 'resource_issue', code: 'irrigation_interrupted', polarity: 'present', certainty: 'explicit', quote: "L'irrigation est coupée" }],
  missing: ['observed_at', 'affected_extent'], reviewFlags: [],
} as const;

function request(body: unknown, headers: Record<string, string> = {}) {
  return new Request(`${origin}/api/reports`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, ...headers }, body: JSON.stringify(body),
  });
}

function setup(t: TestContext, interpret?: NonNullable<Parameters<typeof createReportHandlers>[0]>['interpret']) {
  const directory = mkdtempSync(join(tmpdir(), 'ghayth-dev02-tests-'));
  const path = join(directory, 'test.sqlite');
  const foundation = openFoundation({ path });
  t.after(() => {
    foundation.close();
    for (const file of readdirSync(directory)) unlinkSync(join(directory, file));
    rmdirSync(directory);
  });
  const handlers = createReportHandlers({ open: () => openDatabase(path), interpret, wallNow: () => demoNowMs + 60_000 });
  return { foundation, ...handlers };
}

test('origin, JSON, Unicode, fact provenance, and farm validation precede any analysis', async (t) => {
  let calls = 0;
  const { analyze, submit } = setup(t, async () => {
    calls++;
    return { ...models, requestAttempted: true, ok: false, error: 'quota_exhausted' };
  });
  assert.equal((await analyze(request({ farmId: 'A', text }, { Origin: 'https://wrong.invalid' }))).status, 403);
  assert.equal((await analyze(request({ farmId: 'A', text }, { Origin: '' }))).status, 403);
  assert.equal((await analyze(request({ farmId: 'A', text }, { Host: 'other.invalid:3000' }))).status, 403);
  assert.equal((await analyze(request({ farmId: 'A', text }, { 'Content-Type': 'text/plain' }))).status, 400);
  assert.equal((await analyze(request({ farmId: 'Z', text }))).status, 404);
  for (const invalid of ['🌿'.repeat(1501), '\0', '\ud800', ' ']) {
    assert.equal((await analyze(request({ farmId: 'A', text: invalid }))).status, 400);
  }
  assert.equal((await analyze(request({ farmId: 'A', text, mode: 'structured_fixture' }))).status, 400);
  assert.equal((await submit(request({ draftId: 'invalid', observedAt: null, facts: [{code: 'dry_soil', polarity: 'present', provenance: 'accepted'}],
    reviewState: 'confirmed_signals', requestId: 'invalid' }))).status, 400);
  assert.equal(calls, 0);
});

test('failure returns a bound manual draft, and confirmation is idempotent in SQLite', async (t) => {
  const { foundation, analyze, submit } = setup(t, async () => ({ ...models, requestAttempted: true, ok: false, error: 'quota_exhausted' }));
  const before = foundation.readDecisionRoom().round.revision;
  const raw = 'الماء تقصّ اليوم\n<em>zone A</em>';
  const response = await analyze(request({ farmId: 'A', text: raw }));
  const draft = await response.json();
  assert.equal(response.status, 200);
  assert.equal(draft.origin, 'manual');
  assert.equal(draft.status, 'failed');
  assert.equal(draft.errorCode, 'quota_exhausted');
  assert.equal(draft.attemptedAt, demoNowMs + 60_000);
  assert.equal(foundation.readDecisionRoom().round.revision, before);
  const payload = { draftId: draft.draftId, observedAt: null, facts: [{ code: 'irrigation_interrupted', polarity: 'present' }],
    reviewState: 'confirmed_signals', supersedesReportId: draft.supersedesReportId, requestId: 'same' };
  const accepted = await submit(request(payload));
  const receipt = await accepted.json();
  assert.equal(accepted.status, 200);
  assert.equal(receipt.receipt.farmId, 'A');
  assert.equal(receipt.receipt.observedAt, null);
  assert.equal(receipt.receipt.facts[0].provenance, 'added');
  assert.deepEqual(await (await submit(request(payload))).json(), receipt);
  assert.equal((await submit(request({ ...payload, observedAt: demoNowMs }))).status, 409);
  const farm = foundation.readDecisionRoom().farms.find(({ farm }) => farm.id === 'A')!;
  assert.equal(farm.assessment?.text, raw);
  assert.equal(farm.evaluation.urgency.known, 6);
});

test('saved recovery uses the exact text and original recorded timestamp from a trusted adapter result', async (t) => {
  let fail = false;
  // This test injects synthetic transport results into an isolated database.
  // No outcomes from this test are recorded as genuine provider evidence.
  const { analyze } = setup(t, async () => fail
    ? { ...models, requestAttempted: true, ok: false, error: 'provider_refusal' }
    : { ...models, requestAttempted: true, ok: true, httpStatus: 200, extraction: parseExtraction(extraction, text) });
  const initial = await (await analyze(request({ farmId: 'A', text }))).json();
  assert.equal(initial.origin, 'ai_live');
  fail = true;
  const failure = await (await analyze(request({ farmId: 'A', text }))).json();
  assert.equal(failure.savedAvailable, true);
  const saved = await (await analyze(request({ farmId: 'A', text, mode: 'saved' }))).json();
  assert.equal(saved.origin, 'ai_saved');
  assert.equal(saved.attemptedAt, initial.attemptedAt);
  assert.deepEqual(saved.extraction, initial.extraction);
  assert.notEqual(saved.draftId, initial.draftId);
  assert.equal((await analyze(request({ farmId: 'A', text: `${text} `, mode: 'saved' }))).status, 404);
});
