import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { assessFarm, assertFeasible, diffPlans, planVisits, RULE_VERSION } from '../domain/engine.ts';
import { accessStates, type Assessment, type Farm, type FarmInput, type Limits, type Weather } from '../domain/types.ts';
import { openDatabase, transaction } from './db.ts';
import { createReports } from './reports.ts';
import { bumpRevision, canonicalJson, FoundationError, getRound, requireRevision, type Round, withRequest } from './state.ts';

const requestId = z.string().min(1).max(128);
const integer = z.int().nonnegative();
const revisionRequest = z.strictObject({ requestId, expectedRevision: integer });
const accessRequest = revisionRequest.extend({ access: z.enum(accessStates) });
const planRequest = revisionRequest.extend({ budgetMillimes: integer, inspectionSlots: integer });
const decisionRequest = revisionRequest.extend({
  decision: z.enum(['approved', 'rejected']),
  acknowledgedEscalationIds: z.array(z.string().min(1).max(128)).max(8).readonly(),
  acknowledgeMissing: z.boolean(),
});
const weatherRequest = z.strictObject({
  origin: z.enum(['simulated', 'forecast']),
  sourceRef: z.string().trim().min(1).max(256).refine((value) => value.isWellFormed() && !value.includes('\0')),
  validFrom: integer, validUntil: integer, retrievedAt: integer.nullable(), maxCelsius: z.number(), unit: z.literal('C'),
}).refine((weather) => weather.validUntil > weather.validFrom).nullable();

export function parseTnd(input: string): number {
  if (typeof input !== 'string' || !/^\d{1,16}(?:\.\d{1,3})?$/.test(input)) {
    throw new FoundationError(400, 'invalid_tnd_amount');
  }
  const [whole, fraction = ''] = input.split('.');
  const value = BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, '0'));
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new FoundationError(400, 'invalid_tnd_amount');
  return Number(value);
}

function validate<T>(schema: z.ZodType<T>, input: unknown): T {
  const checked = schema.safeParse(input);
  if (!checked.success) throw new FoundationError(400, 'invalid_request');
  return checked.data;
}

type Snapshot = ReturnType<typeof planVisits>;
type Diff = ReturnType<typeof diffPlans>;

type Plan = {
  planId: string;
  roundId: string;
  version: number;
  revision: number;
  previousPlanId: string | null;
  ruleVersion: string;
  evaluatedAt: number;
  expiresAt: number;
  limits: Limits;
  snapshot: Snapshot;
  inputs: FarmInput[];
  diff: Diff;
};

type Decision = {
  planId: string;
  decision: 'approved' | 'rejected';
  decidedAt: number;
  acknowledgedEscalationIds: readonly string[];
  acknowledgeMissing: boolean;
};

function latestInputs(db: DatabaseSync, round: Round): FarmInput[] {
  const farms = db.prepare(`
    SELECT id, name, active, access, irrigation_access AS irrigationAccess, cost_millimes AS costMillimes
    FROM farms WHERE scenario_id = ? ORDER BY id
  `).all(round.scenarioId) as (Omit<Farm, 'active'> & { active: 0 | 1 })[];
  const assessments = db.prepare(`
    SELECT a.id, a.farm_id AS farmId, a.draft_id AS draftId, a.supersedes_id AS supersedesId,
           a.version, a.text, a.submitted_at AS submittedAt, a.observed_at AS observedAt,
           a.affected_extent AS affectedExtent, a.review_state AS reviewState, a.retracted,
           a.facts_json, a.missing_json, COALESCE(d.origin, 'manual') AS draftOrigin
    FROM assessments a
    LEFT JOIN drafts d ON a.draft_id = d.id
    JOIN farms f ON a.farm_id = f.id
    WHERE f.scenario_id = ?
      AND a.version = (SELECT MAX(newest.version) FROM assessments newest WHERE newest.farm_id = a.farm_id)
  `).all(round.scenarioId) as (Omit<Assessment, 'retracted' | 'facts' | 'missing'> & {
    retracted: 0 | 1; facts_json: string; missing_json: string;
  })[];
  const weather = db.prepare(`
    SELECT w.id, w.farm_id AS farmId, w.origin, w.source_ref AS sourceRef, w.valid_from AS validFrom,
           w.valid_until AS validUntil, w.retrieved_at AS retrievedAt, w.max_celsius AS maxCelsius, w.unit
    FROM weather w JOIN weather_current c ON c.weather_id = w.id JOIN farms f ON w.farm_id = f.id
    WHERE f.scenario_id = ?
  `).all(round.scenarioId) as Weather[];

  const byAssessment = new Map(assessments.map(({ facts_json, missing_json, retracted, ...assessment }) => [
    assessment.farmId, { ...assessment, facts: JSON.parse(facts_json), missing: JSON.parse(missing_json), retracted: retracted === 1 } as Assessment,
  ]));
  const byWeather = new Map(weather.map((entry) => [entry.farmId, { ...entry }]));
  return farms.map(({ active, ...farm }) => ({
    farm: { ...farm, active: active === 1 },
    assessment: byAssessment.get(farm.id) ?? null,
    weather: byWeather.get(farm.id) ?? null,
  }));
}

function loadPlan(db: DatabaseSync, planId: string): Plan {
  const row = db.prepare(`
    SELECT id AS planId, round_id AS roundId, version, revision, previous_plan_id AS previousPlanId,
           rule_version AS ruleVersion, budget_millimes AS budgetMillimes, inspection_slots AS inspectionSlots,
           evaluated_at AS evaluatedAt, expires_at AS expiresAt, snapshot_json, diff_json
    FROM plans WHERE id = ? AND round_id = (SELECT id FROM rounds WHERE id = ?)
  `).get(planId, getRound(db).id) as (Omit<Plan, 'limits' | 'snapshot' | 'inputs' | 'diff'> & Limits & {
    snapshot_json: string; diff_json: string;
  }) | undefined;
  if (row === undefined) throw new FoundationError(404, 'plan_not_found');

  const { budgetMillimes, inspectionSlots, snapshot_json, diff_json, ...metadata } = row;
  const { inputs, snapshot } = JSON.parse(snapshot_json) as Pick<Plan, 'inputs' | 'snapshot'>;
  return { ...metadata, limits: { budgetMillimes, inspectionSlots }, inputs, snapshot, diff: JSON.parse(diff_json) as Diff };
}

function readDecision(db: DatabaseSync, planId: string): Decision | null {
  const row = db.prepare(`
    SELECT plan_id AS planId, decision, decided_at AS decidedAt, ack_escalations_json, ack_missing
    FROM decisions WHERE plan_id = ?
  `).get(planId) as (Pick<Decision, 'planId' | 'decision' | 'decidedAt'> & { ack_escalations_json: string; ack_missing: 0 | 1 }) | undefined;
  if (!row) return null;
  const { ack_escalations_json, ack_missing, ...event } = row;
  return { ...event, acknowledgedEscalationIds: JSON.parse(ack_escalations_json), acknowledgeMissing: ack_missing === 1 };
}

function applicable(plan: Plan, round: Round, now: number): boolean {
  return plan.planId === round.currentPlanId && plan.revision === round.revision
    && plan.ruleVersion === RULE_VERSION && now >= plan.evaluatedAt && now < plan.expiresAt;
}

function planView(db: DatabaseSync, plan: Plan, round: Round, now: number) {
  const decision = readDecision(db, plan.planId);
  const current = applicable(plan, round, now);
  const status = current ? decision?.decision ?? 'pending' : 'stale';
  return { ...plan, decision, status, approvalApplicable: current && decision?.decision === 'approved' };
}

export function openFoundation({ path, now: readClock }: { path?: string; now?: () => number } = {}) {
  const db = openDatabase(path);
  const now = readClock ?? (() => getRound(db).fixtureNowMs ?? Date.now());
  const reports = createReports(db, now);

  function getPlan(planId: string) {
    return transaction(db, () => planView(db, loadPlan(db, planId), getRound(db), now()));
  }

  function readDecisionRoom() {
    return transaction(db, () => {
      const round = getRound(db);
      const evaluatedAt = now();
      const farms = latestInputs(db, round).map((input) => ({ ...input, evaluation: assessFarm(input, round, evaluatedAt) }));
      const all = db.prepare('SELECT id FROM plans WHERE round_id = ? ORDER BY version DESC').all(round.id);
      const views = all.map(({ id }) => planView(db, loadPlan(db, String(id)), round, evaluatedAt));
      const history = views.map(({ planId, version, revision, status, decision, expiresAt, approvalApplicable }) => (
        { planId, version, revision, status, decision, expiresAt, approvalApplicable }
      ));
      return { round, evaluatedAt, farms, currentPlan: views.find(({ planId }) => planId === round.currentPlanId) ?? null, history };
    });
  }

  function recalculate(raw: z.input<typeof planRequest>): Plan {
    const { requestId, expectedRevision, budgetMillimes, inspectionSlots } = validate(planRequest, raw);
    const limits = { budgetMillimes, inspectionSlots };
    return withRequest(db, 'plan', requestId, { expectedRevision, ...limits }, () => {
      const round = getRound(db);
      requireRevision(round, expectedRevision);
      const evaluatedAt = now();
      if (evaluatedAt < round.anchorMs || evaluatedAt >= round.endMs) throw new FoundationError(422, 'round_closed');

      const previous = round.currentPlanId ? loadPlan(db, round.currentPlanId) : null;
      const limitsChanged = budgetMillimes !== round.budgetMillimes || inspectionSlots !== round.inspectionSlots;
      if (!limitsChanged && previous && applicable(previous, round, evaluatedAt)) return previous;

      const inputs = latestInputs(db, round);
      const snapshot = planVisits(inputs, round, limits, evaluatedAt);
      assertFeasible(snapshot.selectedFarmIds, snapshot.rows, limits);
      const diff = diffPlans(previous?.snapshot ?? null, snapshot);
      const ruleChanged = previous && previous.ruleVersion !== RULE_VERSION && previous.revision === round.revision;
      const revision = limitsChanged || ruleChanged ? bumpRevision(db) : round.revision;
      const plan: Plan = {
        planId: randomUUID(), roundId: round.id, version: (previous?.version ?? 0) + 1, revision,
        previousPlanId: previous?.planId ?? null, ruleVersion: RULE_VERSION,
        evaluatedAt, expiresAt: snapshot.expiresAt, limits, inputs, snapshot, diff,
      };

      db.prepare(`
        INSERT INTO plans (id, round_id, version, revision, previous_plan_id, rule_version, budget_millimes, inspection_slots,
                           evaluated_at, expires_at, snapshot_json, diff_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(plan.planId, plan.roundId, plan.version, revision, plan.previousPlanId, plan.ruleVersion,
        budgetMillimes, inspectionSlots, plan.evaluatedAt, plan.expiresAt, JSON.stringify({ inputs, snapshot }), JSON.stringify(diff));
      db.prepare('UPDATE rounds SET budget_millimes = ?, inspection_slots = ?, current_plan_id = ? WHERE id = ?')
        .run(budgetMillimes, inspectionSlots, plan.planId, round.id);
      return plan;
    });
  }

  function decide(planId: string, raw: z.input<typeof decisionRequest>) {
    const { requestId, acknowledgedEscalationIds, ...input } = validate(decisionRequest, raw);
    const acknowledgments = [...new Set(acknowledgedEscalationIds)].sort();
    const event = withRequest(db, 'decision', requestId, { planId, ...input, acknowledgments }, () => {
      const round = getRound(db);
      requireRevision(round, input.expectedRevision);
      const plan = loadPlan(db, planId);
      const decidedAt = now();
      if (!applicable(plan, round, decidedAt)) throw new FoundationError(409, 'stale_plan');
      if (readDecision(db, planId)) throw new FoundationError(409, 'decision_already_recorded');

      const currentInputs = latestInputs(db, round);
      assertFeasible(plan.snapshot.selectedFarmIds, currentInputs.map((entry) => assessFarm(entry, round, decidedAt)), round);
      const openEscalations = new Set(plan.snapshot.escalations.map(({ id }) => id));
      if (acknowledgments.some((id) => !openEscalations.has(id))) throw new FoundationError(422, 'invalid_escalation_acknowledgment');
      if (input.decision === 'approved') {
        if (plan.snapshot.selectedFarmIds.length === 0) throw new FoundationError(422, 'empty_plan');
        if (plan.snapshot.escalations.some(({ id, kind }) => kind === 'high' && !acknowledgments.includes(id))) {
          throw new FoundationError(422, 'unacknowledged_escalation');
        }
        if (plan.snapshot.materialMissing.length && !input.acknowledgeMissing) {
          throw new FoundationError(422, 'unacknowledged_missing_evidence');
        }
      }
      db.prepare('INSERT INTO decisions (plan_id, decision, decided_at, ack_escalations_json, ack_missing) VALUES (?, ?, ?, ?, ?)')
        .run(planId, input.decision, decidedAt, JSON.stringify(acknowledgments), input.acknowledgeMissing ? 1 : 0);
      return { planId, decision: input.decision, decidedAt, acknowledgedEscalationIds: acknowledgments, acknowledgeMissing: input.acknowledgeMissing } satisfies Decision;
    });

    return transaction(db, () => {
      const round = getRound(db);
      const current = round.currentPlanId ? planView(db, loadPlan(db, round.currentPlanId), round, now()) : null;
      return {
        event, currentPlanId: round.currentPlanId, currentPlanStatus: current?.status ?? null,
        approvalApplicable: current?.planId === planId && current.approvalApplicable,
      };
    });
  }

  function updateFarmAccess(farmId: string, raw: z.input<typeof accessRequest>) {
    const { requestId, expectedRevision, access } = validate(accessRequest, raw);
    return withRequest(db, 'access', requestId, { farmId, expectedRevision, access }, () => {
      const round = getRound(db);
      requireRevision(round, expectedRevision);
      const farm = db.prepare('SELECT access FROM farms WHERE id = ? AND scenario_id = ?').get(farmId, round.scenarioId);
      if (!farm) throw new FoundationError(404, 'farm_not_found');
      if (farm.access === access) return { farmId, access, revision: round.revision };
      db.prepare('UPDATE farms SET access = ? WHERE id = ?').run(access, farmId);
      return { farmId, access, revision: bumpRevision(db) };
    });
  }

  function replaceWeather(farmId: string, rawWeather: z.input<typeof weatherRequest>, rawRequest: z.input<typeof revisionRequest>) {
    const weather = validate(weatherRequest, rawWeather);
    const { requestId, expectedRevision } = validate(revisionRequest, rawRequest);
    return withRequest(db, 'weather', requestId, { farmId, expectedRevision, weather }, () => {
      const round = getRound(db);
      requireRevision(round, expectedRevision);
      const input = latestInputs(db, round).find(({ farm }) => farm.id === farmId);
      if (!input) throw new FoundationError(404, 'farm_not_found');
      const evaluatedAt = now();
      if (weather?.retrievedAt != null && weather.retrievedAt > evaluatedAt) {
        throw new FoundationError(400, 'future_weather_retrieval');
      }

      if (canonicalJson(input.weather) === canonicalJson(weather && { ...weather, id: input.weather?.id, farmId })) {
        return { farmId, weatherId: input.weather?.id ?? null, revision: round.revision };
      }

      const weatherId = weather ? randomUUID() : null;
      if (weather && weatherId) {
        db.prepare(`
          INSERT INTO weather (id, farm_id, origin, source_ref, valid_from, valid_until, retrieved_at, max_celsius, unit)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(weatherId, farmId, weather.origin, weather.sourceRef, weather.validFrom,
          weather.validUntil, weather.retrievedAt, weather.maxCelsius, weather.unit);
        db.prepare(`
          INSERT INTO weather_current (farm_id, weather_id) VALUES (?, ?)
          ON CONFLICT(farm_id) DO UPDATE SET weather_id = excluded.weather_id
        `).run(farmId, weatherId);
      } else {
        db.prepare('DELETE FROM weather_current WHERE farm_id = ?').run(farmId);
      }
      const next = weather && weatherId ? { ...weather, id: weatherId, farmId } : null;
      const previousStatus = assessFarm(input, round, evaluatedAt).evidence.weatherStatus;
      const nextStatus = assessFarm({ ...input, weather: next }, round, evaluatedAt).evidence.weatherStatus;
      const relevant = previousStatus !== nextStatus || nextStatus === 'usable';
      return { farmId, weatherId, revision: relevant ? bumpRevision(db) : round.revision };
    });
  }

  return { reports, getPlan, readDecisionRoom, recalculate, decide, updateFarmAccess, replaceWeather, close: () => db.close() };
}
