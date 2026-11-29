import { HOUR_MS, ROUND_MS } from './types.ts';
import type { Assessment, FactCode, Farm, FarmInput, Limits, Polarity, RoundWindow, Weather } from './types.ts';

export const RULE_VERSION = 'ghayth-e01-v1';
const FORECAST_FRESHNESS_MS = 6 * HOUR_MS;

const fieldWeights = {
  irrigation_interrupted: 4,
  wilting: 3,
  low_water_supply: 3,
  dry_soil: 2,
} satisfies Partial<Record<FactCode, number>>;
const scoringCodes = Object.keys(fieldWeights) as (keyof typeof fieldWeights)[];

const missingItems = {
  assessment_missing: 'Aucun signalement confirmé pour cette exploitation.',
  assessment_retracted: 'Le dernier signalement a été retiré.',
  assessment_stale: 'La dernière observation a au moins 48 heures.',
  observed_at: 'La date de la dernière observation est manquante ou invalide.',
  field_unresolved: 'Des observations de terrain doivent encore être précisées.',
  irrigation_access: 'La disponibilité habituelle de l’irrigation est inconnue.',
  weather_missing: 'Aucune prévision pour cette exploitation.',
  weather_unusable: 'La prévision disponible ne peut pas être utilisée pour cette période.',
  weather_stale: 'La prévision enregistrée a au moins six heures.',
  access_unconfirmed: 'L’accès à l’exploitation reste à confirmer.',
  invalid_cost: 'Le coût de visite doit être vérifié.',
} as const;

type MissingCode = keyof typeof missingItems;
export type MaterialMissing = { farmId: string; code: MissingCode; text: string };
export type Reason = {
  code: MissingCode | 'inactive' | 'access_denied' | 'no_signal' | 'selected' | 'slot_limit'
    | 'budget_limit' | 'individual_fit' | 'policy_preference' | 'forced_alternative' | 'possible_high';
  text: string;
};

type Component = { known: number | null; upper: number };
type Urgency = {
  known: number;
  upper: number;
  level: 'high' | 'intermediate' | 'lower' | 'none';
  components: { profile: Component; field: Component; heat: Component };
};
type AssessmentStatus = 'missing' | 'retracted' | 'missing_time' | 'future' | 'stale' | 'fresh';
type WeatherStatus = 'missing' | 'unusable' | 'stale' | 'usable';
type Evidence = {
  farm: Farm;
  assessment: Assessment | null;
  assessmentId: string | null;
  assessmentStatus: AssessmentStatus;
  observedAt: number | null;
  facts: Assessment['facts'];
  weather: Weather | null;
  weatherId: string | null;
  weatherStatus: WeatherStatus;
  maxTemperatureC: number | null;
};

export type FarmEvaluation = {
  farmId: string;
  costMillimes: number;
  eligibility: 'eligible' | 'ineligible' | 'review' | 'no_signal';
  urgency: Urgency;
  evidence: Evidence;
  reasons: Reason[];
  materialMissing: MaterialMissing[];
  expiresAt: number;
};

type Candidate = { selectedFarmIds: string[]; spentMillimes: number; knownPoints: number; knownHighCount: number };

export type PlanRow = FarmEvaluation & {
  outcome: 'selected' | 'deferred' | 'ineligible' | 'review' | 'no_signal';
  bestWithFarm?: Candidate;
};

export type Escalation = {
  id: string;
  farmId: string;
  kind: 'high' | 'possible_high';
  reason: Reason;
  nextStep: string;
  urgency: Urgency;
  evidence: Evidence;
};

export type PlanSnapshot = {
  ruleVersion: string;
  evaluatedAt: number;
  limits: Limits;
  rows: PlanRow[];
  selectedFarmIds: string[];
  spentMillimes: number;
  slotsUsed: number;
  escalations: Escalation[];
  materialMissing: MaterialMissing[];
  expiresAt: number;
};

export type PlanDiff = {
  spentMillimes: number;
  slotsUsed: number;
  budgetMillimes: number;
  inspectionSlots: number;
  changes: { farmId: string; from: PlanRow['outcome'] | null; to: PlanRow['outcome'] | null }[];
};

function exact(points: number): Component {
  return { known: points, upper: points };
}

function assessmentStatus(assessment: Assessment | null, farmId: string, now: number): AssessmentStatus {
  if (!assessment || assessment.farmId !== farmId) return 'missing';
  if (assessment.retracted) return 'retracted';
  const observedAt = assessment.observedAt;
  if (observedAt === null || !Number.isSafeInteger(observedAt)) return 'missing_time';
  if (observedAt > now) return 'future';
  return now < observedAt + ROUND_MS ? 'fresh' : 'stale';
}

function fieldPressure(assessment: Assessment): Component {
  const polarities = new Map<FactCode, Set<Polarity>>();
  for (const { code, polarity } of assessment.facts) {
    const states = polarities.get(code) ?? new Set<Polarity>();
    states.add(polarity);
    polarities.set(code, states);
  }

  let known = 0;
  let plausible = 0;
  let unspecified = 0;
  for (const code of scoringCodes) {
    const states = polarities.get(code);
    if (!states) {
      unspecified = Math.max(unspecified, fieldWeights[code]);
    } else if (states.size > 1 || states.has('unclear')) {
      plausible = Math.max(plausible, fieldWeights[code]);
    } else if (states.has('present')) {
      if (assessment.reviewState === 'explicit_no_signal') plausible = Math.max(plausible, fieldWeights[code]);
      else known = Math.max(known, fieldWeights[code]);
    }
  }

  if (plausible > 0) return { known: known || null, upper: Math.max(known, plausible) };
  if (assessment.reviewState === 'explicit_no_signal' || unspecified === 0) return exact(known);
  if (assessment.reviewState === 'unresolved') return { known: known || null, upper: Math.max(known, unspecified) };
  if (known > 0) return exact(known);
  return { known: null, upper: unspecified };
}

function weatherStatus(weather: Weather | null, window: RoundWindow, now: number): WeatherStatus {
  if (!weather) return 'missing';
  // An interval maximum can only establish the maximum inside the interval it summarizes.
  if (weather.unit !== 'C' || !Number.isFinite(weather.maxCelsius)
    || weather.validFrom !== window.anchorMs || weather.validUntil !== window.endMs) return 'unusable';
  if (weather.origin === 'simulated') return 'usable';
  if (weather.origin !== 'forecast' || weather.retrievedAt === null
    || !Number.isSafeInteger(weather.retrievedAt) || weather.retrievedAt > now) return 'unusable';
  return now < weather.retrievedAt + FORECAST_FRESHNESS_MS ? 'usable' : 'stale';
}

export function isUsableWeather(weather: Weather | null, window: RoundWindow, now: number): boolean {
  return weatherStatus(weather, window, now) === 'usable';
}

const assessmentMissingCodes = {
  missing: 'assessment_missing', retracted: 'assessment_retracted', missing_time: 'observed_at',
  future: 'observed_at', stale: 'assessment_stale',
} as const;
const weatherMissingCodes = { missing: 'weather_missing', unusable: 'weather_unusable', stale: 'weather_stale' } as const;

function validCost(cost: number): boolean {
  return Number.isSafeInteger(cost) && cost > 0;
}

export function assessFarm(input: FarmInput, window: RoundWindow, now: number): FarmEvaluation {
  const { farm, assessment, weather } = input;
  const fieldStatus = assessmentStatus(assessment, farm.id, now);
  const heatStatus = weatherStatus(weather?.farmId === farm.id ? weather : null, window, now);
  const missing: MissingCode[] = [];
  const profile = farm.irrigationAccess === 'unknown'
    ? { known: null, upper: 2 }
    : exact(farm.irrigationAccess === 'constrained' ? 2 : 0);
  const field = fieldStatus === 'fresh' ? fieldPressure(assessment!) : { known: null, upper: 4 };
  const maxTemperature = heatStatus === 'usable' ? weather!.maxCelsius : null;
  const heat = maxTemperature === null ? { known: null, upper: 4 } : exact(maxTemperature >= 35 ? 4 : maxTemperature >= 30 ? 2 : 0);

  if (farm.access === 'unconfirmed') missing.push('access_unconfirmed');
  if (!validCost(farm.costMillimes)) missing.push('invalid_cost');
  if (fieldStatus !== 'fresh') missing.push(assessmentMissingCodes[fieldStatus]);
  else if (field.known === null || field.upper > field.known) missing.push('field_unresolved');
  if (heatStatus !== 'usable') missing.push(weatherMissingCodes[heatStatus]);
  if (profile.known === null) missing.push('irrigation_access');

  const known = (profile.known ?? 0) + (field.known ?? 0) + (heat.known ?? 0);
  const upper = profile.upper + field.upper + heat.upper;
  const level = known >= 8 ? 'high' : known >= 5 ? 'intermediate' : known >= 1 ? 'lower' : 'none';
  const reasons: Reason[] = [];
  if (!farm.active) reasons.push({ code: 'inactive', text: 'Exploitation inactive.' });
  if (farm.access === 'unconfirmed') {
    reasons.push({ code: 'access_unconfirmed', text: 'Accès non confirmé. Vérifier l’accès avant de planifier une visite.' });
  } else if (farm.access === 'denied') {
    reasons.push({ code: 'access_denied', text: 'L’accès à l’exploitation est refusé.' });
  }
  if (!validCost(farm.costMillimes)) reasons.push({ code: 'invalid_cost', text: 'Le coût de visite est invalide.' });

  let eligibility: FarmEvaluation['eligibility'];
  if (reasons.length > 0) eligibility = 'ineligible';
  else if ((field.known ?? 0) > 0 || (heat.known ?? 0) > 0) eligibility = 'eligible';
  else if (field.upper > 0 || heat.upper > 0) eligibility = 'review';
  else {
    eligibility = 'no_signal';
    reasons.push({ code: 'no_signal', text: 'Aucun signal de visite dans les observations et la prévision.' });
  }

  const materialMissing = missing.map((code) => ({ farmId: farm.id, code, text: missingItems[code] }));
  for (const { code, text } of materialMissing) {
    if (!reasons.some((reason) => reason.code === code)) reasons.push({ code, text });
  }

  let expiresAt = window.endMs;
  if (fieldStatus === 'fresh') expiresAt = Math.min(expiresAt, assessment!.observedAt! + ROUND_MS);
  if (heatStatus === 'usable' && weather!.origin === 'forecast') {
    expiresAt = Math.min(expiresAt, weather!.retrievedAt! + FORECAST_FRESHNESS_MS);
  }
  const facts = assessment?.facts.map((fact) => ({ ...fact })) ?? [];
  const savedAssessment = assessment && {
    ...assessment, facts, ...(assessment.missing && { missing: [...assessment.missing] }),
  };

  return {
    farmId: farm.id, costMillimes: farm.costMillimes, eligibility,
    urgency: { known, upper, level, components: { profile, field, heat } },
    evidence: {
      farm: { ...farm }, assessment: savedAssessment,
      assessmentId: assessment?.id ?? null, assessmentStatus: fieldStatus, observedAt: assessment?.observedAt ?? null, facts,
      weather: weather ? { ...weather } : null, weatherId: weather?.id ?? null, weatherStatus: heatStatus,
      maxTemperatureC: maxTemperature,
    },
    reasons, materialMissing, expiresAt,
  };
}

function checkedLimits(limits: Limits) {
  if (!Number.isSafeInteger(limits.budgetMillimes) || limits.budgetMillimes < 0
    || !Number.isSafeInteger(limits.inspectionSlots) || limits.inspectionSlots < 0) throw new Error('Invalid planning limits');
}

function indexFarms(evaluations: readonly FarmEvaluation[]): Map<string, FarmEvaluation> {
  const byId = new Map(evaluations.map((evaluation) => [evaluation.farmId, evaluation]));
  if (byId.size !== evaluations.length) throw new Error('Duplicate farm inputs');
  return byId;
}

export function assertFeasible(selectedFarmIds: readonly string[], evaluations: readonly FarmEvaluation[], limits: Limits) {
  checkedLimits(limits);
  const byId = indexFarms(evaluations);
  if (new Set(selectedFarmIds).size !== selectedFarmIds.length) throw new Error('Duplicate farm in selection');
  if (selectedFarmIds.length > limits.inspectionSlots) throw new Error('Selection exceeds slot capacity');

  let spentMillimes = 0;
  for (const farmId of selectedFarmIds) {
    const farm = byId.get(farmId);
    if (farm?.eligibility !== 'eligible' || !validCost(farm.costMillimes)) throw new Error('Selection contains an ineligible farm');
    spentMillimes += farm.costMillimes;
    if (spentMillimes > limits.budgetMillimes) throw new Error('Selection exceeds budget');
  }

  return { spentMillimes, slotsUsed: selectedFarmIds.length };
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function better(candidate: Candidate, best: Candidate): boolean {
  const comparison = candidate.knownHighCount - best.knownHighCount
    || candidate.knownPoints - best.knownPoints
    || best.spentMillimes - candidate.spentMillimes
    || best.selectedFarmIds.length - candidate.selectedFarmIds.length;
  if (comparison !== 0) return comparison > 0;
  for (const [index, id] of candidate.selectedFarmIds.entries()) {
    const order = compareIds(id, best.selectedFarmIds[index]);
    if (order !== 0) return order < 0;
  }
  return false;
}

function findCandidates(eligible: readonly FarmEvaluation[], limits: Limits) {
  const empty: Candidate = { selectedFarmIds: [], spentMillimes: 0, knownPoints: 0, knownHighCount: 0 };
  const bestWithFarm = new Map<string, Candidate>();
  let best = empty;

  function visit(from: number, candidate: Candidate) {
    if (better(candidate, best)) best = candidate;
    for (const farmId of candidate.selectedFarmIds) {
      const current = bestWithFarm.get(farmId);
      if (!current || better(candidate, current)) bestWithFarm.set(farmId, candidate);
    }
    if (candidate.selectedFarmIds.length === limits.inspectionSlots) return;

    for (let i = from; i < eligible.length; i++) {
      const farm = eligible[i];
      if (farm.costMillimes > limits.budgetMillimes - candidate.spentMillimes) continue;
      visit(i + 1, {
        selectedFarmIds: [...candidate.selectedFarmIds, farm.farmId],
        spentMillimes: candidate.spentMillimes + farm.costMillimes,
        knownPoints: candidate.knownPoints + farm.urgency.known,
        knownHighCount: candidate.knownHighCount + Number(farm.urgency.level === 'high'),
      });
    }
  }

  visit(0, empty);
  return { best, bestWithFarm };
}

function formatMoney(millimes: number): string {
  const whole = Math.floor(millimes / 1_000);
  const decimal = (millimes % 1_000).toString().padStart(3, '0').replace(/0+$/, '');
  return `${whole}${decimal ? `,${decimal}` : ''} TND`;
}

function describeDeferral(row: FarmEvaluation, selected: readonly FarmEvaluation[], remaining: number, limits: Limits, alternate?: Candidate): Reason[] {
  const reasons: Reason[] = [];
  const exceedsTotalBudget = row.costMillimes > limits.budgetMillimes;
  if (exceedsTotalBudget) {
    reasons.push({
      code: 'budget_limit',
      text: `Le coût de ${formatMoney(row.costMillimes)} dépasse le budget total de ${formatMoney(limits.budgetMillimes)}.`,
    });
  }
  if (selected.length >= limits.inspectionSlots) {
    let text: string;
    if (limits.inspectionSlots === 0) text = 'Aucun créneau de visite disponible.';
    else if (selected.length === 1) {
      const assigned = selected[0];
      const priority = assigned.urgency.known > row.urgency.known ? ', plus urgente' : '';
      text = `Il reste ${formatMoney(remaining)}. Le seul créneau est attribué à ${assigned.farmId}${priority}.`;
    } else {
      text = `Il reste ${formatMoney(remaining)}. Les ${selected.length} créneaux sont déjà attribués.`;
    }
    reasons.push({ code: 'slot_limit', text });
  }
  if (!exceedsTotalBudget && row.costMillimes > remaining) {
    reasons.push({
      code: 'budget_limit',
      text: `Le coût de ${formatMoney(row.costMillimes)} dépasse les ${formatMoney(remaining)} restants.`,
    });
  }
  if (alternate) {
    reasons.push({ code: 'individual_fit', text: 'Cette visite est possible seule avec le budget et la capacité actuels.' });
    reasons.push({
      code: 'forced_alternative',
      text: `Le meilleur plan incluant ${row.farmId} prévoit les visites ${alternate.selectedFarmIds.join(', ')} pour ${formatMoney(alternate.spentMillimes)}.`,
    });
  }
  if (reasons.length === 0) reasons.push({ code: 'policy_preference', text: 'Le plan retenu couvre les visites prioritaires selon les règles de sélection.' });
  return reasons;
}

function escalationFor(row: PlanRow): Escalation | null {
  const { farmId, urgency, evidence } = row;
  if (urgency.level === 'high' && row.outcome !== 'selected') {
    const reason = row.reasons[0];
    const nextSteps: Partial<Record<Reason['code'], string>> = {
      inactive: 'Vérifier si l’exploitation doit être réactivée.',
      access_unconfirmed: 'Vérifier l’accès auprès de l’agriculteur.',
      access_denied: 'Clarifier le refus d’accès avec l’agriculteur.',
      invalid_cost: 'Vérifier le coût de la visite.',
      slot_limit: 'Vérifier si un créneau supplémentaire peut être ouvert.',
      budget_limit: 'Examiner le budget disponible pour une visite supplémentaire.',
    };
    return { id: `high:${farmId}`, farmId, kind: 'high', reason, nextStep: nextSteps[reason.code] ?? 'Examiner les options de visite avec le responsable.', urgency, evidence };
  }
  if (urgency.level !== 'high' && urgency.upper >= 8) {
    return {
      id: `possible_high:${farmId}`, farmId, kind: 'possible_high', urgency, evidence,
      reason: { code: 'possible_high', text: `Priorité à vérifier. Indice connu de ${urgency.known}, jusqu’à ${urgency.upper} selon les informations manquantes.` },
      nextStep: 'Vérifier les informations manquantes avant de traiter cette priorité.',
    };
  }
  return null;
}

export function planVisits(inputs: readonly FarmInput[], window: RoundWindow, limits: Limits, now: number): PlanSnapshot {
  checkedLimits(limits);
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(window.anchorMs)
    || !Number.isSafeInteger(window.endMs) || window.endMs - window.anchorMs !== ROUND_MS) {
    throw new Error('Invalid planning window or evaluation time');
  }
  const evaluations = inputs.map((input) => assessFarm(input, window, now)).sort((left, right) => compareIds(left.farmId, right.farmId));
  const byId = indexFarms(evaluations);
  const { best, bestWithFarm } = findCandidates(evaluations.filter((row) => row.eligibility === 'eligible'), limits);
  const { spentMillimes, slotsUsed } = assertFeasible(best.selectedFarmIds, evaluations, limits);
  const remaining = limits.budgetMillimes - spentMillimes;
  const selected = best.selectedFarmIds.map((id) => byId.get(id)!);
  const selectedIds = new Set(best.selectedFarmIds);
  const rows = evaluations.map((row): PlanRow => {
    if (row.eligibility !== 'eligible') return { ...row, outcome: row.eligibility };
    if (selectedIds.has(row.farmId)) {
      const text = `Visite retenue à ${formatMoney(row.costMillimes)}. Indice connu de ${row.urgency.known}/10.`;
      return { ...row, outcome: 'selected', reasons: [{ code: 'selected', text }, ...row.reasons] };
    }
    const alternate = bestWithFarm.get(row.farmId);
    return {
      ...row, outcome: 'deferred', ...(alternate && { bestWithFarm: alternate }),
      reasons: [...describeDeferral(row, selected, remaining, limits, alternate), ...row.reasons],
    };
  });

  return {
    ruleVersion: RULE_VERSION, evaluatedAt: now, limits: { ...limits }, rows,
    selectedFarmIds: best.selectedFarmIds, spentMillimes, slotsUsed,
    escalations: rows.flatMap((row) => escalationFor(row) ?? []),
    materialMissing: rows.flatMap((row) => row.materialMissing),
    expiresAt: rows.reduce((earliest, row) => Math.min(earliest, row.expiresAt), window.endMs),
  };
}

export function diffPlans(previous: PlanSnapshot | null, next: PlanSnapshot): PlanDiff {
  const before = new Map(previous?.rows.map((row) => [row.farmId, row.outcome]));
  const after = new Map(next.rows.map((row) => [row.farmId, row.outcome]));
  const farmIds = new Set([...before.keys(), ...after.keys()]);
  const changes = [...farmIds].sort(compareIds).flatMap((farmId) => {
    const from = before.get(farmId) ?? null;
    const to = after.get(farmId) ?? null;
    return from === to ? [] : [{ farmId, from, to }];
  });
  return {
    spentMillimes: next.spentMillimes - (previous?.spentMillimes ?? 0),
    slotsUsed: next.slotsUsed - (previous?.slotsUsed ?? 0),
    budgetMillimes: next.limits.budgetMillimes - (previous?.limits.budgetMillimes ?? 0),
    inspectionSlots: next.limits.inspectionSlots - (previous?.limits.inspectionSlots ?? 0),
    changes,
  };
}
