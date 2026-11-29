import { HOUR_MS, ROUND_MS } from './types.ts';
import type { Assessment, FarmInput, Limits, RoundWindow } from './types.ts';

const anchorMs = Date.parse('2026-11-29T08:00:00Z');
const observedAt = anchorMs - 24 * HOUR_MS;

export const demoWindow: Readonly<RoundWindow> = Object.freeze({ anchorMs, endMs: anchorMs + ROUND_MS });
export const demoLimits: Readonly<Limits> = Object.freeze({ budgetMillimes: 300000, inspectionSlots: 2 });
export const demoNowMs = anchorMs;

type SeedAssessment = Assessment & { text: string; affectedExtent: string };
type DemoInput = FarmInput & { assessment: SeedAssessment; weather: NonNullable<FarmInput['weather']> };

const farms = [
  {
    id: 'A', access: 'confirmed', irrigationAccess: 'constrained', costMillimes: 160000,
    maxCelsius: 38, code: 'irrigation_interrupted',
    text: "L’irrigation est coupée dans les deux rangs près du puits.", affectedExtent: 'Deux rangs près du puits',
  },
  {
    id: 'B', access: 'confirmed', irrigationAccess: 'constrained', costMillimes: 120000,
    maxCelsius: 36, code: null,
    text: 'Sur la parcelle inspectée, le sol est humide, les feuilles sont fermes et l’irrigation fonctionne.',
    affectedExtent: 'Parcelle inspectée',
  },
  {
    id: 'C', access: 'confirmed', irrigationAccess: 'reliable', costMillimes: 90000,
    maxCelsius: 32, code: 'dry_soil',
    text: 'Le sol est sec sous les oliviers de la parcelle nord.', affectedExtent: 'Parcelle nord',
  },
  {
    id: 'D', access: 'unconfirmed', irrigationAccess: 'constrained', costMillimes: 100000,
    maxCelsius: 33, code: 'irrigation_interrupted',
    text: 'L’irrigation est coupée dans toute la parcelle basse.', affectedExtent: 'Parcelle basse',
  },
] as const;

function demoInput(seed: (typeof farms)[number]): DemoInput {
  const { id, access, irrigationAccess, costMillimes, maxCelsius, code, text, affectedExtent } = seed;
  const facts = code === null ? [] : [Object.freeze({ code, polarity: 'present', provenance: 'added' } as const)];

  return Object.freeze({
    farm: Object.freeze({ id, name: `Ferme ${id}`, active: true, access, irrigationAccess, costMillimes }),
    assessment: Object.freeze({
      id: `seed-assessment-${id}`, farmId: id, observedAt, text, affectedExtent,
      reviewState: code === null ? 'explicit_no_signal' : 'confirmed_signals', facts: Object.freeze(facts),
    }),
    weather: Object.freeze({
      id: `seed-weather-${id}`, farmId: id, origin: 'simulated', sourceRef: 'Météo simulée · Sfax',
      validFrom: demoWindow.anchorMs, validUntil: demoWindow.endMs, retrievedAt: null, maxCelsius, unit: 'C',
    }),
  });
}

export const demoInputs: readonly DemoInput[] = Object.freeze(farms.map(demoInput));
