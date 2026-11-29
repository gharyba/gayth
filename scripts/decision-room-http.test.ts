import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { demoWindow } from '../src/domain/fixture.ts';
import { ROUND_MS } from '../src/domain/types.ts';
import { createDecisionRoomHandlers } from '../src/server/decision-room-http.ts';
import { openFoundation } from '../src/server/foundation.ts';

const origin = 'http://127.0.0.1:3000';
const base = '/api/decision-room';
type Foundation = ReturnType<typeof openFoundation>;
type Room = ReturnType<Foundation['readDecisionRoom']>;
type Plan = ReturnType<Foundation['recalculate']>;
type Decision = ReturnType<Foundation['decide']>;

function getRequest(headers: Record<string, string> = {}) {
  return new Request(`${origin}${base}`, { headers });
}

function writeRequest(route: string, body: unknown, method = 'POST', headers: Record<string, string> = {}) {
  return new Request(`${origin}${base}${route}`, {
    method, headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
}

async function body<T>(response: Response): Promise<T> {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.json();
}

async function error(response: Response, status: number, code: string) {
  assert.equal(response.status, status);
  assert.deepEqual(await response.json(), { error: code });
}

function setup(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'ghayth-dev03-http-'));
  const path = join(directory, 'test.sqlite');
  let now = demoWindow.anchorMs;
  const open = () => openFoundation({ path, now: () => now });
  t.after(() => {
    for (const file of readdirSync(directory)) unlinkSync(join(directory, file));
    rmdirSync(directory);
  });
  const handlers = createDecisionRoomHandlers({ open });

  async function read() {
    return body<Room>(await handlers.read(getRequest()));
  }

  async function plan(requestId: string, budgetMillimes = 300_000, inspectionSlots = 2) {
    const { round } = await read();
    return body<Plan>(await handlers.plan(writeRequest('/plans', {
      requestId, expectedRevision: round.revision, budgetMillimes, inspectionSlots,
    })));
  }

  function decide(plan: Plan, requestId: string, patch: Partial<Parameters<Foundation['decide']>[1]> = {}) {
    return handlers.decide(writeRequest(`/plans/${plan.planId}/decision`, {
      requestId, expectedRevision: plan.revision, decision: 'approved', acknowledgeMissing: true,
      acknowledgedEscalationIds: plan.snapshot.escalations.filter(({ kind }) => kind === 'high').map(({ id }) => id),
      ...patch,
    }), plan.planId);
  }

  return { ...handlers, room: read, makePlan: plan, makeDecision: decide, open, setNow: (time: number) => { now = time; } };
}

test('manager routes enforce loopback, request origin and strict JSON without exposing internal errors', async () => {
  const handlers = createDecisionRoomHandlers({ open: () => { throw new Error('private error detail'); } });
  await error(await handlers.read(getRequest({ Host: 'example.invalid' })), 403, 'forbidden_origin');
  await error(await handlers.read(getRequest({ Origin: 'https://example.invalid' })), 403, 'forbidden_origin');
  await error(await handlers.read(getRequest({ 'Sec-Fetch-Site': 'cross-site' })), 403, 'forbidden_origin');
  await error(await handlers.plan(writeRequest('/plans', {}, 'POST', { Origin: '' })), 403, 'forbidden_origin');
  await error(await handlers.plan(writeRequest('/plans', {}, 'POST', { 'Content-Type': 'text/plain' })), 400, 'invalid_request');
  await error(await handlers.plan(writeRequest('/plans', { large: 'x'.repeat(26_000) })), 400, 'invalid_request');
  await error(await handlers.read(getRequest()), 500, 'internal_error');
});

test('V1 and V2 expose authoritative outcomes, acknowledgments and preserved approval history', async (t) => {
  const { room, makePlan, makeDecision } = setup(t);
  const initial = await room();
  assert.equal(initial.currentPlan, null);
  assert.deepEqual(initial.farms.map(({ farm }) => farm.id), ['A', 'B', 'C', 'D']);
  const v1 = await makePlan('plan-v1');
  assert.deepEqual(v1.snapshot.selectedFarmIds, ['A', 'B']);
  assert.equal(v1.snapshot.spentMillimes, 280_000);
  const approvedV1 = await body<Decision>(await makeDecision(v1, 'approve-v1'));
  const v2 = await makePlan('plan-v2', 300_000, 1);
  assert.equal(v2.version, 2);
  assert.deepEqual(v2.snapshot.selectedFarmIds, ['A']);
  assert.equal(v2.snapshot.spentMillimes, 160_000);
  assert.equal(v2.snapshot.slotsUsed, 1);
  const b = v2.snapshot.rows.find(({ farmId }) => farmId === 'B');
  assert.equal(b?.eligibility, 'eligible');
  assert.equal(b.outcome, 'deferred');
  assert(b.reasons.some(({ text }) => text.includes('140 TND') && text.includes('attribué à A')));
  await error(await makeDecision(v2, 'without-escalation', { acknowledgedEscalationIds: [] }), 422, 'unacknowledged_escalation');
  await error(await makeDecision(v2, 'without-missing', { acknowledgeMissing: false }), 422, 'unacknowledged_missing_evidence');
  const approvedV2 = await body<Decision>(await makeDecision(v2, 'approve-v2'));
  assert.equal(approvedV2.approvalApplicable, true);
  const history = await room();
  assert.equal(history.currentPlan?.status, 'approved');
  assert.equal(history.currentPlan.snapshot.rows.find(({ farmId }) => farmId === 'D')?.eligibility, 'ineligible');
  assert(history.currentPlan.snapshot.escalations.some(({ id }) => id === 'high:D'));
  assert.equal(history.farms.find(({ farm }) => farm.id === 'D')?.farm.access, 'unconfirmed');
  assert.equal(history.history[1].status, 'stale');
  assert.deepEqual(history.history[1].decision, approvedV1.event);
  const replay = await body<Decision>(await makeDecision(v1, 'approve-v1'));
  assert.deepEqual(replay.event, approvedV1.event);
  assert.equal(replay.approvalApplicable, false);
  assert.equal(replay.currentPlanId, v2.planId);
  await error(await makeDecision(v1, 'stale-approval'), 409, 'stale_revision');
});

test('canonical low-resource cases and strict plan inputs leave consistent persisted state', async (t) => {
  const { room, plan, makePlan, makeDecision } = setup(t);
  const invalid = { requestId: 'invalid-id', expectedRevision: 0, budgetMillimes: 300_000, inspectionSlots: 2 };
  await error(await plan(writeRequest('/plans', { ...invalid, budgetMillimes: -1 })), 400, 'invalid_request');
  await error(await plan(writeRequest('/plans', { ...invalid, inspectionSlots: 1.5 })), 400, 'invalid_request');
  await error(await plan(writeRequest('/plans', { ...invalid, extra: true })), 400, 'invalid_request');
  assert.equal((await room()).currentPlan, null);
  const cut = await makePlan('budget-cut', 100_000, 2);
  assert.deepEqual(cut.snapshot.selectedFarmIds, ['C']);
  assert.equal(cut.snapshot.spentMillimes, 90_000);
  const zeroBudget = await makePlan('no-budget', 0, 2);
  assert.deepEqual(zeroBudget.snapshot.selectedFarmIds, []);
  await error(await makeDecision(zeroBudget, 'approve-empty'), 422, 'empty_plan');
  const rejected = await body<Decision>(await makeDecision(zeroBudget, 'reject-empty', { decision: 'rejected' }));
  assert.equal(rejected.event.decision, 'rejected');
  const zeroSlots = await makePlan('no-slots', 300_000, 0);
  assert.deepEqual(zeroSlots.snapshot.selectedFarmIds, []);
  assert.deepEqual((await room()).history.map(({ status }) => status), ['pending', 'stale', 'stale']);
});

test('access writes are idempotent, invalidate existing plans and enable eligible recalculation', async (t) => {
  const { room, access, makePlan, makeDecision } = setup(t);
  const v1 = await makePlan('v1', 100_000, 2);
  assert.deepEqual(v1.snapshot.selectedFarmIds, ['C']);
  const payload = { requestId: 'confirm-access', expectedRevision: v1.revision, access: 'confirmed' };
  await error(await access(writeRequest('/farms/E/access', payload, 'PATCH'), 'E'), 404, 'farm_not_found');
  await error(await access(writeRequest('/farms/D/access', { ...payload, access: 'unknown' }, 'PATCH'), 'D'), 400, 'invalid_request');
  const change = await body<ReturnType<Foundation['updateFarmAccess']>>(await access(writeRequest('/farms/D/access', payload, 'PATCH'), 'D'));
  assert.equal(change.revision, v1.revision + 1);
  assert.deepEqual(await body(await access(writeRequest('/farms/D/access', payload, 'PATCH'), 'D')), change);
  await error(await access(writeRequest('/farms/D/access', { ...payload, access: 'denied' }, 'PATCH'), 'D'), 409, 'idempotency_mismatch');
  assert.equal((await room()).currentPlan?.status, 'stale');
  await error(await makeDecision(v1, 'stale'), 409, 'stale_revision');
  const v2 = await makePlan('v2', 100_000, 2);
  assert.deepEqual(v2.snapshot.selectedFarmIds, ['D']);
  assert.equal(v2.snapshot.rows.find(({ farmId }) => farmId === 'D')?.eligibility, 'eligible');
});

test('expiry and missing evidence appear in manager reads and invalidate decisions', async (t) => {
  const { room, makePlan, makeDecision, setNow, open } = setup(t);
  const foundation = open();
  try {
    foundation.replaceWeather('B', null, { expectedRevision: 0, requestId: 'remove-forecast' });
  } finally {
    foundation.close();
  }
  const prior = await makePlan('before-expiry');
  assert(prior.snapshot.materialMissing.some(({ farmId, code }) => farmId === 'B' && code === 'weather_missing'));
  const observed = prior.snapshot.rows.find(({ farmId }) => farmId === 'A')?.evidence.observedAt;
  assert(observed != null);
  await body(await makeDecision(prior, 'approve-before-expiry'));
  setNow(observed + ROUND_MS);
  const expired = await room();
  assert.equal(expired.currentPlan?.status, 'stale');
  assert.equal(expired.currentPlan.decision?.decision, 'approved');
  assert.equal(expired.farms.find(({ farm }) => farm.id === 'A')?.evaluation.evidence.assessmentStatus, 'stale');
  await error(await makeDecision(prior, 'expired-decision'), 409, 'stale_plan');
  const renewed = await makePlan('after-expiry');
  assert.equal(renewed.snapshot.rows.find(({ farmId }) => farmId === 'A')?.urgency.components.field.known, null);
});

test('competing terminal writes record exactly one event and unknown plan IDs return 404', async (t) => {
  const { room, makePlan, makeDecision, decide } = setup(t);
  const plan = await makePlan('before-race');
  await error(await decide(writeRequest('/plans/no-such-plan/decision', {
    requestId: 'unknown', expectedRevision: plan.revision, decision: 'rejected', acknowledgeMissing: false, acknowledgedEscalationIds: [],
  }), 'no-such-plan'), 404, 'plan_not_found');
  const responses = await Promise.all([
    makeDecision(plan, 'approve'), makeDecision(plan, 'reject', { decision: 'rejected' }),
  ]);
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409]);
  const accepted = await body<Decision>(responses.find(({ ok }) => ok)!);
  await error(responses.find(({ ok }) => !ok)!, 409, 'decision_already_recorded');
  const saved = await room();
  assert.equal(saved.history.length, 1);
  assert.deepEqual(saved.history[0].decision, accepted.event);
});
