import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assessFarm, assertFeasible, diffPlans, isUsableWeather, planVisits } from '../src/domain/engine.ts';
import { demoInputs, demoNowMs, demoWindow } from '../src/domain/fixture.ts';
import { HOUR_MS, ROUND_MS } from '../src/domain/types.ts';
import type { Assessment, FarmInput, Limits, RoundWindow, Weather } from '../src/domain/types.ts';

const now = Date.UTC(2026, 10, 29, 8);
const window: RoundWindow = { anchorMs: now, endMs: now + ROUND_MS };
const limits = (tnd: number, slots: number): Limits => ({ budgetMillimes: tnd * 1_000, inspectionSlots: slots });

function fixture(
  id: string,
  costTnd: number,
  maxCelsius: number,
  profile: FarmInput['farm']['irrigationAccess'],
  facts: Assessment['facts'],
  access: FarmInput['farm']['access'] = 'confirmed',
): FarmInput {
  return {
    farm: { id, name: `Ferme ${id}`, active: true, access, irrigationAccess: profile, costMillimes: costTnd * 1_000 },
    assessment: {
      id: `assessment-${id}`, farmId: id, observedAt: now - HOUR_MS, facts,
      reviewState: facts.length ? 'confirmed_signals' : 'explicit_no_signal',
    },
    weather: {
      id: `weather-${id}`, farmId: id, origin: 'simulated', sourceRef: 'fixture',
      validFrom: window.anchorMs, validUntil: window.endMs, maxCelsius, unit: 'C', retrievedAt: null,
    },
  };
}

function fact(code: Assessment['facts'][number]['code'], polarity: Assessment['facts'][number]['polarity'] = 'present') {
  return { code, polarity, provenance: 'added' as const };
}

const interrupted = fact('irrigation_interrupted');
const dry = fact('dry_soil');
const [a, b, c, d] = [
  fixture('A', 160, 37, 'constrained', [interrupted]),
  fixture('B', 120, 36, 'constrained', []),
  fixture('C', 90, 32, 'reliable', [dry]),
  fixture('D', 100, 32, 'constrained', [interrupted], 'unconfirmed'),
];
const farms = [a, b, c, d];

test('canonical limits produce the expected visits, spend, exclusions and escalations', () => {
  const cases = [
    { limits: limits(300, 2), selected: ['A', 'B'], spent: 280_000, high: ['D'] },
    { limits: limits(300, 1), selected: ['A'], spent: 160_000, high: ['D'] },
    { limits: limits(100, 2), selected: ['C'], spent: 90_000, high: ['A', 'D'] },
    { limits: limits(300, 0), selected: [], spent: 0, high: ['A', 'D'] },
    { limits: limits(0, 4), selected: [], spent: 0, high: ['A', 'D'] },
  ];

  for (const expected of cases) {
    const plan = planVisits(farms, window, expected.limits, now);
    assert.deepEqual(plan.selectedFarmIds, expected.selected);
    assert.equal(plan.spentMillimes, expected.spent);
    assert.equal(plan.slotsUsed, expected.selected.length);
    assert.equal(plan.rows.find((row) => row.farmId === 'D')?.outcome, 'ineligible');
    assert.deepEqual(plan.escalations.filter((item) => item.kind === 'high').map((item) => item.farmId), expected.high);
    assert.deepEqual(plan.rows.map((row) => row.urgency.known), [10, 6, 4, 8]);
  }
});

test('permuting input farms preserves all plan output and stable explanations', () => {
  const plan = planVisits(farms, window, limits(300, 1), now);
  assert.deepEqual(planVisits([d, b, a, c], window, limits(300, 1), now), plan);
  assert.deepEqual(planVisits([c, a, d, b], window, limits(300, 1), now), plan);
  assert.deepEqual(planVisits([b, d, c, a], window, limits(300, 1), now), plan);
  const deferred = plan.rows.find((row) => row.farmId === 'B');
  assert.match(plan.rows.find((row) => row.farmId === 'A')?.reasons[0].text ?? '', /160 TND.*10\/10/);
  assert.equal(deferred?.outcome, 'deferred');
  assert.deepEqual(deferred?.reasons.find((reason) => reason.code === 'slot_limit'), {
    code: 'slot_limit', text: 'Il reste 140 TND. Le seul créneau est attribué à A, plus urgente.',
  });
  assert.equal(deferred?.reasons.some((reason) => reason.code === 'budget_limit'), false);
  assert.deepEqual(plan.rows.find((row) => row.farmId === 'D')?.reasons[0], {
    code: 'access_unconfirmed', text: 'Accès non confirmé. Vérifier l’accès avant de planifier une visite.',
  });
  const budgetCut = planVisits(farms, window, limits(100, 2), now);
  assert(budgetCut.rows.find((row) => row.farmId === 'A')?.reasons.some((reason) => reason.code === 'budget_limit'));
  const bothCaps = planVisits(farms, window, limits(100, 1), now);
  assert.equal(bothCaps.escalations.find((item) => item.farmId === 'A')?.reason.code, 'budget_limit');
});

test('the exact objective protects a known high visit and then finds the better pair without it', () => {
  const high = fixture('A', 160, 35, 'reliable', [interrupted]);
  const intermediate = fixture('A', 160, 35, 'reliable', [fact('wilting')]);
  const six = fixture('B', 100, 30, 'reliable', [interrupted]);
  const five = fixture('C', 90, 30, 'reliable', [fact('low_water_supply')]);
  const highPlan = planVisits([high, six, five], window, limits(190, 2), now);
  assert.deepEqual(highPlan.selectedFarmIds, ['A']);
  assert.deepEqual(highPlan.rows.find((row) => row.farmId === 'B')?.bestWithFarm?.selectedFarmIds, ['B', 'C']);
  assert.deepEqual(planVisits([intermediate, six, five], window, limits(190, 2), now).selectedFarmIds, ['B', 'C']);
});

test('ties prefer lower spend, then fewer visits, then a sorted identifier', () => {
  const ten = fixture('A', 160, 35, 'constrained', [interrupted]);
  const fiveCheap = fixture('B', 50, 30, 'reliable', [fact('wilting')]);
  const fiveExpensive = fixture('C', 70, 30, 'reliable', [fact('wilting')]);
  const fiveEqual = fixture('D', 50, 30, 'reliable', [fact('wilting')]);
  assert.deepEqual(planVisits([fiveExpensive, fiveCheap], window, limits(70, 1), now).selectedFarmIds, ['B']);
  assert.deepEqual(planVisits([fiveEqual, fiveCheap], window, limits(50, 1), now).selectedFarmIds, ['B']);

  // Neither single has a high score. The full combinations tie on points and spend.
  const seven = fixture('E', 100, 35, 'reliable', [fact('wilting')]);
  const four = fixture('F', 60, 30, 'reliable', [dry]);
  const three = fixture('G', 40, 27, 'reliable', [fact('wilting')]);
  assert.deepEqual(planVisits([three, four, seven], window, limits(100, 2), now).selectedFarmIds, ['E']);
  assert.deepEqual(planVisits([ten, fiveExpensive, fiveCheap], window, limits(160, 2), now).selectedFarmIds, ['A']);
});

test('all 2,005 canonical budget/capacity pairs match the independently ordered feasible sets', () => {
  // By hand, in objective order: any set containing A wins over one without A.
  const candidates: [string[], number][] = [
    [['A', 'B', 'C'], 370_000], [['A', 'B'], 280_000], [['A', 'C'], 250_000], [['A'], 160_000],
    [['B', 'C'], 210_000], [['B'], 120_000], [['C'], 90_000], [[], 0],
  ];
  for (let tnd = 0; tnd <= 400; tnd++) {
    for (let slots = 0; slots <= 4; slots++) {
      const caps = limits(tnd, slots);
      const [ids, cost] = candidates.find(([ids, cost]) => ids.length <= slots && cost <= caps.budgetMillimes)!;
      const plan = planVisits(demoInputs, demoWindow, caps, demoNowMs);
      const label = `${tnd} TND, ${slots} créneaux`;
      assert.deepEqual(plan.selectedFarmIds, ids, label);
      assert.equal(plan.spentMillimes, cost, label);
      assert.equal(plan.slotsUsed, ids.length, label);
    }
  }
});

test('only an explicitly positive, fresh assessment supplies field points', () => {
  const explicitlyClear = { ...a, assessment: { ...a.assessment!, facts: [], reviewState: 'explicit_no_signal' } } satisfies FarmInput;
  assert.equal(assessFarm(explicitlyClear, window, now).urgency.known, 6);
  assert.deepEqual(planVisits([explicitlyClear, b], window, limits(300, 1), now).selectedFarmIds, ['B']);
  assert.deepEqual(planVisits([a, b], window, limits(300, 1), now).selectedFarmIds, ['A']);

  const cutoff = a.assessment!.observedAt! + ROUND_MS;
  assert.equal(assessFarm(a, window, cutoff - 1).urgency.components.field.known, 4);
  const stale = assessFarm(a, window, cutoff);
  assert.equal(stale.urgency.components.field.known, null);
  assert.equal(stale.urgency.known, 6);
  assert.equal(stale.evidence.assessmentStatus, 'stale');
  assert.equal(planVisits([a, b], window, limits(300, 1), now).expiresAt, cutoff);

  for (const assessment of [
    { ...a.assessment!, observedAt: null },
    { ...a.assessment!, observedAt: now + 1 },
    { ...a.assessment!, retracted: true },
    { ...a.assessment!, facts: [fact('irrigation_interrupted', 'absent')], reviewState: 'explicit_no_signal' },
    { ...a.assessment!, facts: [fact('irrigation_interrupted', 'unclear')], reviewState: 'unresolved' },
  ] satisfies Assessment[]) {
    assert.equal(assessFarm({ ...a, assessment }, window, now).urgency.known, 6);
  }
});

test('field ambiguity preserves a confirmed minimum and uses only plausible scoring codes above it', () => {
  const withReport = (facts: Assessment['facts']): FarmInput => ({
    ...a, assessment: { ...a.assessment!, facts, reviewState: 'unresolved' },
  });
  const lowerUncertainty = assessFarm(withReport([dry, fact('wilting', 'unclear')]), window, now);
  assert.deepEqual(lowerUncertainty.urgency.components.field, { known: 2, upper: 3 });
  assert.equal(lowerUncertainty.urgency.known, 8);
  assert.equal(lowerUncertainty.urgency.upper, 9);
  const contradictory = assessFarm(withReport([interrupted, fact('irrigation_interrupted', 'absent'), dry]), window, now);
  assert.deepEqual(contradictory.urgency.components.field, { known: 2, upper: 4 });
  assert(contradictory.materialMissing.some((item) => item.code === 'field_unresolved'));
  const unspecific = assessFarm(withReport([dry, fact('irrigation_interrupted', 'absent')]), window, now);
  assert.deepEqual(unspecific.urgency.components.field, { known: 2, upper: 3 });
  const wilting = fact('wilting');
  const unknownIrrigation = assessFarm(withReport([wilting]), window, now);
  assert.deepEqual(unknownIrrigation.urgency.components.field, { known: 3, upper: 4 });
  assert(unknownIrrigation.materialMissing.some((item) => item.code === 'field_unresolved'));
  const ruledOutIrrigation = assessFarm(withReport([wilting, fact('irrigation_interrupted', 'absent')]), window, now);
  assert.deepEqual(ruledOutIrrigation.urgency.components.field, { known: 3, upper: 3 });

  const possible = planVisits([{ ...withReport([fact('wilting', 'unclear')]), weather: a.weather }], window, limits(0, 0), now);
  assert.equal(possible.rows[0].urgency.known, 6);
  assert.equal(possible.rows[0].urgency.upper, 9);
  assert.deepEqual(possible.escalations.map(({ farmId, kind }) => [farmId, kind]), [['A', 'possible_high']]);
});

test('forecast thresholds and freshness require a usable full-window snapshot', () => {
  for (const [temperature, points] of [[29.99, 0], [30, 2], [34.99, 2], [35, 4]]) {
    const input = { ...c, weather: { ...c.weather!, maxCelsius: temperature } };
    assert.equal(assessFarm(input, window, now).urgency.components.heat.known, points);
  }
  const forecast: Weather = { ...c.weather!, origin: 'forecast', retrievedAt: now - 5 * HOUR_MS };
  const input = { ...c, weather: forecast };
  assert.equal(planVisits([input], window, limits(300, 1), now).expiresAt, now + HOUR_MS);
  assert.equal(isUsableWeather(forecast, window, now + HOUR_MS - 1), true);
  assert.equal(isUsableWeather(forecast, window, now + HOUR_MS), false);
  assert.equal(assessFarm(input, window, now + HOUR_MS - 1).urgency.components.heat.known, 2);
  assert.equal(assessFarm(input, window, now + HOUR_MS).urgency.components.heat.known, null);
  const missingWeather = assessFarm({ ...c, weather: null }, window, now);
  assert.deepEqual(missingWeather.urgency.components.heat, { known: null, upper: 4 });
  assert(missingWeather.materialMissing.some((item) => item.code === 'weather_missing'));
  assert.equal(assessFarm({ ...c, weather: { ...c.weather!, validUntil: window.endMs - 1 } }, window, now).urgency.components.heat.known, null);
  assert.equal(isUsableWeather({ ...c.weather!, validFrom: window.anchorMs - HOUR_MS }, window, now), false);
});

test('eligibility requires a positive visit signal, valid cost, confirmed access and active farm', () => {
  const possible = fixture('E', 100, 25, 'constrained', [fact('reported_heat'), fact('leaf_yellowing')]);
  const clear = fixture('F', 100, 25, 'constrained', []);
  assert.equal(assessFarm(clear, window, now).urgency.known, 2);
  assert.equal(assessFarm(clear, window, now).eligibility, 'no_signal');
  assert.equal(assessFarm(possible, window, now).eligibility, 'review');
  assert.equal(assessFarm(possible, window, now).urgency.known, 2);
  for (const override of [{ active: false }, { access: 'denied' as const }, { costMillimes: 0 }, { costMillimes: 10.5 }]) {
    assert.equal(assessFarm({ ...a, farm: { ...a.farm, ...override } }, window, now).eligibility, 'ineligible');
  }
});

test('the saved selection can be rechecked independently against current canonical eligibility and caps', () => {
  const evaluations = farms.map((farm) => assessFarm(farm, window, now));
  assert.deepEqual(assertFeasible(['A', 'B'], evaluations, limits(300, 2)), { spentMillimes: 280_000, slotsUsed: 2 });
  assert.throws(() => assertFeasible(['A', 'A'], evaluations, limits(400, 3)));
  assert.throws(() => assertFeasible(['D'], evaluations, limits(300, 2)));
  assert.throws(() => assertFeasible(['X'], evaluations, limits(300, 2)));
  assert.throws(() => assertFeasible(['A', 'B'], evaluations, limits(300, 1)));
  assert.throws(() => assertFeasible(['A', 'B'], evaluations, limits(279, 2)));
  assert.throws(() => planVisits([a, a], window, limits(300, 2), now));
});

test('the version diff records resource and outcome changes without altering earlier snapshots', () => {
  const submittedMissing = ['affected_extent'];
  const withMissing = { ...a, assessment: { ...a.assessment!, missing: submittedMissing } };
  const previous = planVisits([withMissing, b, c, d], window, limits(300, 2), now);
  const next = planVisits(farms, window, limits(300, 1), now);
  assert.deepEqual(diffPlans(previous, next), {
    spentMillimes: -120_000, slotsUsed: -1, budgetMillimes: 0, inspectionSlots: -1,
    changes: [{ farmId: 'B', from: 'selected', to: 'deferred' }],
  });
  assert.equal(diffPlans(null, previous).changes[0].from, null);
  assert.deepEqual(previous.selectedFarmIds, ['A', 'B']);
  assert.deepEqual(previous.rows[0].evidence.facts, [interrupted]);
  assert.notEqual(previous.rows[0].evidence.facts, a.assessment!.facts);
  submittedMissing.push('irrigation_status');
  assert.deepEqual(previous.rows[0].evidence.assessment?.missing, ['affected_extent']);
});
