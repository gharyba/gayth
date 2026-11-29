export const HOUR_MS = 3_600_000;
export const ROUND_MS = 48 * HOUR_MS;
export const ROUND_ID = 'sfax-48h';
export const SCENARIO_ID = 'sfax-olive-demo';

export const accessStates = ['confirmed', 'unconfirmed', 'denied'] as const;
export type Access = (typeof accessStates)[number];
export type IrrigationAccess = 'constrained' | 'reliable' | 'unknown';

export const factCodes = ['dry_soil', 'reported_heat', 'wilting', 'leaf_yellowing', 'irrigation_interrupted', 'low_water_supply'] as const;
export type FactCode = (typeof factCodes)[number];
export const polarities = ['present', 'absent', 'unclear'] as const;
export type Polarity = (typeof polarities)[number];
export type Provenance = 'accepted' | 'edited' | 'added';
export const reviewStates = ['confirmed_signals', 'explicit_no_signal', 'unresolved'] as const;
export type ReviewState = (typeof reviewStates)[number];

export type Farm = {
  id: string;
  name: string;
  active: boolean;
  access: Access;
  irrigationAccess: IrrigationAccess;
  costMillimes: number;
};

export type ConfirmedFact = { code: FactCode; polarity: Polarity; provenance: Provenance };

export type Assessment = {
  id: string;
  farmId: string;
  observedAt: number | null;
  reviewState: ReviewState;
  facts: readonly ConfirmedFact[];
  retracted?: boolean;
  version?: number;
  draftId?: string | null;
  supersedesId?: string | null;
  text?: string;
  submittedAt?: number;
  affectedExtent?: string | null;
  missing?: readonly string[];
  draftOrigin?: 'manual' | 'ai_live' | 'ai_saved' | 'structured_fixture';
};

export type Weather = {
  id: string;
  farmId: string;
  origin: 'simulated' | 'forecast';
  sourceRef: string;
  validFrom: number;
  validUntil: number;
  retrievedAt: number | null;
  maxCelsius: number;
  unit: 'C';
};

export type FarmInput = { farm: Farm; assessment: Assessment | null; weather: Weather | null };
export type RoundWindow = { anchorMs: number; endMs: number };
export type Limits = { budgetMillimes: number; inspectionSlots: number };
