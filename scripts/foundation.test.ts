import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { demoWindow } from '../src/domain/fixture.ts';
import { HOUR_MS, ROUND_MS } from '../src/domain/types.ts';
import { openFoundation, parseTnd } from '../src/server/foundation.ts';
import { FoundationError } from '../src/server/state.ts';

const assertFoundationError = (status: number, code?: string) => (error: unknown) => (
  error instanceof FoundationError && error.status === status && (code === undefined || error.code === code)
);

function setup(t: { after: (close: () => void) => void }) {
  let now = demoWindow.anchorMs;
  const foundation = openFoundation({ path: ':memory:', now: () => now });
  t.after(() => foundation.close());
  return { foundation, setNow: (value: number) => { now = value; } };
}

function recalculate(foundation: ReturnType<typeof openFoundation>, requestId: string, budgetMillimes = 300_000, inspectionSlots = 2) {
  return foundation.recalculate({ requestId, expectedRevision: foundation.readDecisionRoom().round.revision, budgetMillimes, inspectionSlots });
}

function approve(foundation: ReturnType<typeof openFoundation>, plan: ReturnType<typeof recalculate>, requestId: string) {
  return foundation.decide(plan.planId, {
    requestId, expectedRevision: plan.revision, decision: 'approved', acknowledgeMissing: true,
    acknowledgedEscalationIds: plan.snapshot.escalations.filter(({ kind }) => kind === 'high').map(({ id }) => id),
  });
}

const interruptionText = "L'irrigation est coupée aujourd'hui.";
const structuredFixture = {
  kind: 'structured_fixture',
  extraction: {
    language: 'fr',
    facts: [{
      category: 'resource_issue', code: 'irrigation_interrupted', polarity: 'present', certainty: 'explicit',
      quote: "L'irrigation est coupée",
    }],
    missing: ['observed_at', 'affected_extent'], reviewFlags: [],
  },
} as const;

test('applies limits atomically and keeps V1 approval as stale history when V2 is opened', (t) => {
  const { foundation } = setup(t);
  const v1 = recalculate(foundation, 'v1');
  assert.deepEqual(v1.snapshot.selectedFarmIds, ['A', 'B']);
  assert.equal(v1.snapshot.spentMillimes, 280_000);
  const approval = approve(foundation, v1, 'approve-v1');
  assert.equal(approval.approvalApplicable, true);
  const v2 = recalculate(foundation, 'v2', 300_000, 1);
  assert.equal(v2.version, 2);
  assert.equal(v2.previousPlanId, v1.planId);
  assert.deepEqual(v2.snapshot.selectedFarmIds, ['A']);
  assert.equal(v2.snapshot.spentMillimes, 160_000);
  assert(v2.snapshot.rows.find(({ farmId }) => farmId === 'B')?.reasons.some(({ text }) => text.includes('140 TND')));
  assert.deepEqual(v2.snapshot.escalations.filter(({ kind }) => kind === 'high').map(({ farmId }) => farmId), ['D']);
  assert.equal(v2.diff.spentMillimes, -120_000);
  assert(v2.diff.changes.some(({ farmId, from, to }) => farmId === 'B' && from === 'selected' && to === 'deferred'));
  assert.equal(foundation.getPlan(v1.planId).status, 'stale');
  assert.equal(foundation.getPlan(v1.planId).decision?.decision, 'approved');
  assert.equal(foundation.getPlan(v2.planId).status, 'pending');
  const replay = approve(foundation, v1, 'approve-v1');
  assert.deepEqual(replay.event, approval.event);
  assert.equal(replay.currentPlanId, v2.planId);
  assert.equal(replay.currentPlanStatus, 'pending');
  assert.equal(replay.approvalApplicable, false);
  assert.throws(() => approve(foundation, v1, 'stale-new-request'), assertFoundationError(409));
  approve(foundation, v2, 'approve-v2');
  assert.equal(approve(foundation, v1, 'approve-v1').currentPlanStatus, 'approved');
});

test('validates acknowledgments, blocks empty approval, and records just one terminal decision', (t) => {
  const { foundation } = setup(t);
  const v1 = recalculate(foundation, 'v1');
  const input = { expectedRevision: v1.revision, decision: 'approved', acknowledgeMissing: false, acknowledgedEscalationIds: [], requestId: 'no-ack' } as const;
  assert.throws(() => foundation.decide(v1.planId, input), assertFoundationError(422));
  assert.throws(() => foundation.decide(v1.planId, {
    ...input, acknowledgedEscalationIds: ['high:D'], requestId: 'only-escalation',
  }), assertFoundationError(422, 'unacknowledged_missing_evidence'));
  approve(foundation, v1, 'acknowledged');
  assert.throws(() => foundation.decide(v1.planId, { ...input, decision: 'rejected', requestId: 'second' }), assertFoundationError(409));
  const empty = recalculate(foundation, 'empty', 300_000, 0);
  assert.deepEqual(empty.snapshot.selectedFarmIds, []);
  assert.throws(() => approve(foundation, empty, 'empty-approve'), assertFoundationError(422));
  const rejected = foundation.decide(empty.planId, { ...input, expectedRevision: empty.revision, decision: 'rejected', requestId: 'empty-reject' });
  assert.equal(rejected.event.decision, 'rejected');
  assert.equal(rejected.approvalApplicable, false);
});

test('canonical budget cut and zero budget keep unknown access ineligible', (t) => {
  const { foundation } = setup(t);
  const cut = recalculate(foundation, 'cut', 100_000, 2);
  assert.deepEqual(cut.snapshot.selectedFarmIds, ['C']);
  assert.equal(cut.snapshot.spentMillimes, 90_000);
  assert.deepEqual(cut.snapshot.escalations.filter(({ kind }) => kind === 'high').map(({ farmId }) => farmId), ['A', 'D']);
  const zero = recalculate(foundation, 'zero', 0, 2);
  assert.deepEqual(zero.snapshot.selectedFarmIds, []);
  assert.equal(zero.snapshot.rows.find(({ farmId }) => farmId === 'D')?.outcome, 'ineligible');
});

test('plan requests are idempotent and stale or invalid resource edits leave saved state intact', (t) => {
  const { foundation } = setup(t);
  const input = { requestId: 'same', expectedRevision: 0, budgetMillimes: 120_000, inspectionSlots: 1 };
  const first = foundation.recalculate(input);
  assert.deepEqual(foundation.recalculate(input), first);
  assert.throws(() => foundation.recalculate({ ...input, budgetMillimes: 100_000 }), assertFoundationError(409));
  assert.throws(() => foundation.recalculate({ ...input, requestId: 'another' }), assertFoundationError(409));
  assert.throws(() => foundation.recalculate({ ...input, requestId: 'invalid', expectedRevision: first.revision, budgetMillimes: -1 }), assertFoundationError(400));
  const state = foundation.readDecisionRoom();
  assert.equal(state.history.length, 1);
  assert.equal(state.round.budgetMillimes, 120_000);
  assert.equal(state.round.currentPlanId, first.planId);
});

test('expiration at 48 hours invalidates the decision and recalculates within the round', (t) => {
  const { foundation, setNow } = setup(t);
  const first = recalculate(foundation, 'before', 300_000, 1);
  const source = first.inputs.find(({ farm }) => farm.id === 'A')?.assessment;
  assert(source?.observedAt != null);
  const boundary = source.observedAt + ROUND_MS;
  assert(boundary < demoWindow.endMs);
  approve(foundation, first, 'first-approval');
  setNow(boundary - 1);
  assert.equal(foundation.getPlan(first.planId).approvalApplicable, true);
  setNow(boundary);
  assert.equal(foundation.getPlan(first.planId).approvalApplicable, false);
  const replacement = recalculate(foundation, 'after', 300_000, 1);
  assert.equal(replacement.version, 2);
  assert(replacement.snapshot.rows.find(({ farmId }) => farmId === 'A')!.urgency.known < 10);
  assert.equal(replacement.snapshot.rows.find(({ farmId }) => farmId === 'A')?.urgency.components.field.known, null);
  assert.equal(foundation.getPlan(first.planId).inputs[0].assessment?.id, first.inputs[0].assessment?.id);
  setNow(demoWindow.endMs);
  assert.throws(() => approve(foundation, replacement, 'after-round'), assertFoundationError(409));
  assert.throws(() => recalculate(foundation, 'closed'), assertFoundationError(422));
});

test('eligibility and weather changes invalidate pending or approved plans and preserve prior inputs', (t) => {
  const { foundation } = setup(t);
  const plan = recalculate(foundation, 'v1');
  approve(foundation, plan, 'approved');
  const access = foundation.updateFarmAccess('A', { expectedRevision: plan.revision, requestId: 'deny-a', access: 'denied' });
  assert.equal(access.revision, plan.revision + 1);
  assert.equal(foundation.getPlan(plan.planId).status, 'stale');
  assert.equal(foundation.getPlan(plan.planId).inputs.find(({ farm }) => farm.id === 'A')?.farm.access, 'confirmed');
  const next = recalculate(foundation, 'new');
  assert(!next.snapshot.selectedFarmIds.includes('A'));
  const weather = foundation.replaceWeather('B', null, { expectedRevision: next.revision, requestId: 'weather-b' });
  assert.equal(weather.revision, next.revision + 1);
  assert.equal(foundation.getPlan(next.planId).status, 'stale');
  const recomputed = recalculate(foundation, 'after-weather');
  assert.equal(recomputed.snapshot.rows.find(({ farmId }) => farmId === 'B')?.urgency.components.heat.known, null);
});

test('structured fixture stays private until confirmation, moves A from 6 to 10, and retraction supersedes it', (t) => {
  const { foundation } = setup(t);
  const reports = foundation.reports;
  const initial = reports.createDraft({ farmId: 'A', text: 'Aucun signe de stress observé.' });
  const clear = reports.submitAssessment({
    draftId: initial.draftId, observedAt: demoWindow.anchorMs, facts: [],
    reviewState: 'explicit_no_signal', requestId: 'clear-a',
  });
  const first = recalculate(foundation, 'one-slot', 300_000, 1);
  assert.equal(first.snapshot.rows.find(({ farmId }) => farmId === 'A')?.urgency.known, 6);
  assert.deepEqual(first.snapshot.selectedFarmIds, ['B']);
  approve(foundation, first, 'approve-b');

  const draft = reports.createDraft({ farmId: 'A', text: interruptionText }, structuredFixture);
  assert.equal(draft.origin, 'structured_fixture');
  assert.equal(draft.provider, null);
  assert.equal(foundation.readDecisionRoom().round.revision, first.revision);
  assert.equal(foundation.getPlan(first.planId).approvalApplicable, true);
  assert.equal(foundation.readDecisionRoom().farms.find(({ farm }) => farm.id === 'A')?.evaluation.urgency.known, 6);

  const submitted = reports.submitAssessment({
    draftId: draft.draftId, observedAt: demoWindow.anchorMs,
    facts: [{ code: 'irrigation_interrupted', polarity: 'present' }], reviewState: 'confirmed_signals',
    supersedesReportId: clear.reportId, requestId: 'confirmed-a',
  });
  assert.equal(foundation.getPlan(first.planId).approvalApplicable, false);
  const updated = recalculate(foundation, 'include-a', 300_000, 1);
  const row = updated.snapshot.rows.find(({ farmId }) => farmId === 'A');
  assert.equal(row?.urgency.known, 10);
  assert.equal(row?.evidence.assessment?.draftOrigin, 'structured_fixture');
  assert.equal(row?.evidence.facts[0].provenance, 'accepted');
  assert.deepEqual(updated.snapshot.selectedFarmIds, ['A']);
  approve(foundation, updated, 'approve-a');

  reports.retractAssessment({ reportId: submitted.reportId, requestId: 'retract-a' });
  assert.equal(foundation.getPlan(updated.planId).status, 'stale');
  assert.equal(foundation.getPlan(updated.planId).decision?.decision, 'approved');
  const afterRetraction = recalculate(foundation, 'without-a-evidence', 300_000, 1);
  assert.deepEqual(afterRetraction.snapshot.selectedFarmIds, ['B']);
  assert.equal(afterRetraction.snapshot.rows.find(({ farmId }) => farmId === 'A')?.urgency.components.field.known, null);
});

for (const polarity of ['absent', 'unclear'] as const) {
  test(`farmer correction to ${polarity} drops the fixture's four field points`, (t) => {
    const { foundation } = setup(t);
    const draft = foundation.reports.createDraft({ farmId: 'A', text: interruptionText }, structuredFixture);
    const receipt = foundation.reports.submitAssessment({
      draftId: draft.draftId, observedAt: demoWindow.anchorMs, facts: [{ code: 'irrigation_interrupted', polarity }],
      reviewState: polarity === 'absent' ? 'explicit_no_signal' : 'unresolved', requestId: 'farmer-correction',
    });
    assert.equal(receipt.receipt.facts[0].provenance, 'edited');
    const plan = recalculate(foundation, 'after-correction', 300_000, 1);
    const farm = plan.snapshot.rows.find(({ farmId }) => farmId === 'A')!;
    assert.equal(farm.urgency.known, 6);
    assert.equal(farm.urgency.components.field.known, polarity === 'absent' ? 0 : null);
    assert.deepEqual(plan.snapshot.selectedFarmIds, ['B']);
  });
}

test('updated forecasts expire at the six-hour boundary and future retrieval cannot silently become usable', (t) => {
  const { foundation, setNow } = setup(t);
  const forecast = {
    origin: 'forecast', sourceRef: 'structured weather test fixture', validFrom: demoWindow.anchorMs,
    validUntil: demoWindow.endMs, retrievedAt: demoWindow.anchorMs, maxCelsius: 39, unit: 'C',
  } as const;
  assert.throws(() => foundation.replaceWeather('A', { ...forecast, retrievedAt: demoWindow.anchorMs + 1 }, {
    requestId: 'future', expectedRevision: 0,
  }), assertFoundationError(400, 'future_weather_retrieval'));
  const changed = foundation.replaceWeather('A', forecast, { requestId: 'forecast', expectedRevision: 0 });
  const plan = recalculate(foundation, 'using-forecast');
  assert.equal(plan.revision, changed.revision);
  approve(foundation, plan, 'approve-forecast');
  setNow(demoWindow.anchorMs + 6 * HOUR_MS - 1);
  assert.equal(foundation.getPlan(plan.planId).approvalApplicable, true);
  setNow(demoWindow.anchorMs + 6 * HOUR_MS);
  assert.equal(foundation.getPlan(plan.planId).approvalApplicable, false);
  const next = recalculate(foundation, 'refresh-forecast');
  assert.equal(next.snapshot.rows.find(({ farmId }) => farmId === 'A')?.urgency.components.heat.known, null);
});

test('a change in unavailable weather evidence invalidates the prior explanation', (t) => {
  const { foundation } = setup(t);
  const removed = foundation.replaceWeather('B', null, { requestId: 'remove', expectedRevision: 0 });
  const prior = recalculate(foundation, 'missing-weather');
  assert.equal(prior.revision, removed.revision);
  assert(prior.snapshot.materialMissing.some(({ farmId, code }) => farmId === 'B' && code === 'weather_missing'));
  const replacement = foundation.replaceWeather('B', {
    origin: 'simulated', sourceRef: 'incomplete simulated fixture', validFrom: demoWindow.anchorMs,
    validUntil: demoWindow.endMs - HOUR_MS, retrievedAt: null, maxCelsius: 34, unit: 'C',
  }, { requestId: 'unusable-weather', expectedRevision: prior.revision });
  assert.equal(replacement.revision, prior.revision + 1);
  assert.equal(foundation.getPlan(prior.planId).status, 'stale');
  const next = recalculate(foundation, 'unusable');
  assert(next.snapshot.materialMissing.some(({ farmId, code }) => farmId === 'B' && code === 'weather_unusable'));
});

test('two SQLite connections reject a stale write and preserve history across reopening', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'ghayth-foundation-'));
  const path = join(directory, 'test.sqlite');
  const a = openFoundation({ path });
  const b = openFoundation({ path });
  try {
    const revision = b.readDecisionRoom().round.revision;
    const first = recalculate(a, 'first');
    approve(a, first, 'approve');
    const second = recalculate(a, 'second', 300_000, 1);
    assert.throws(() => b.updateFarmAccess('A', { expectedRevision: revision, requestId: 'old', access: 'denied' }), assertFoundationError(409));
    assert.equal(b.getPlan(first.planId).decision?.decision, 'approved');
    assert.equal(b.readDecisionRoom().currentPlan?.planId, second.planId);
  } finally {
    a.close();
    b.close();
    t.after(() => {
      for (const file of readdirSync(directory)) unlinkSync(join(directory, file));
      rmdirSync(directory);
    });
  }
  const reopened = openFoundation({ path, now: () => demoWindow.anchorMs + HOUR_MS });
  try {
    assert.equal(reopened.readDecisionRoom().history.length, 2);
    assert.equal(reopened.readDecisionRoom().history[0].status, 'pending');
  } finally {
    reopened.close();
  }
});

test('converts TND decimal strings to millimes exactly and rejects noncanonical input', () => {
  assert.equal(parseTnd('300'), 300_000);
  assert.equal(parseTnd('0.001'), 1);
  assert.equal(parseTnd('1.05'), 1_050);
  for (const input of ['-1', '1.0001', '1e2', 'Infinity', '10000000000000']) {
    assert.throws(() => parseTnd(input), assertFoundationError(400));
  }
});
