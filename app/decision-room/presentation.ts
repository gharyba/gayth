import type { Access } from '../../src/domain/types.ts';
import type { FarmEvaluation, PlanRow } from '../../src/domain/engine.ts';
import type { openFoundation } from '../../src/server/foundation.ts';

export type Room = ReturnType<ReturnType<typeof openFoundation>['readDecisionRoom']>;
export type Plan = NonNullable<Room['currentPlan']>;
export type Farm = Room['farms'][number];

export const accessLabels: Record<Access, string> = {
  confirmed: 'Accès confirmé', unconfirmed: 'Accès non confirmé', denied: 'Accès refusé',
};

export const outcomeLabels: Record<PlanRow['outcome'], string> = {
  selected: 'Retenue', deferred: 'Différée', ineligible: 'Hors plan', review: 'Hors plan', no_signal: 'Hors plan',
};

export const eligibilityLabels: Record<FarmEvaluation['eligibility'], string> = {
  eligible: 'Admissible', ineligible: 'Non admissible', review: 'À vérifier', no_signal: 'Aucun signal de visite',
};

export const planStatus = (status: Plan['status'], decision?: Plan['decision']) => (
  { pending: 'À approuver', approved: 'Approuvé', rejected: 'Rejeté',
    stale: decision?.decision === 'approved' ? 'Approbation caduque' : 'À recalculer' }[status]
);

const numeral = new Intl.NumberFormat('fr-TN', { maximumFractionDigits: 3 });
const tunisTime = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Africa/Tunis', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
export const number = (value: number) => numeral.format(value);
const splitMillimes = (millimes: number) => {
  const remainder = millimes % 1000;
  return { whole: (millimes - remainder) / 1000, fraction: String(remainder).padStart(3, '0').replace(/0+$/, '') };
};
export const amount = (millimes: number) => {
  const { whole, fraction } = splitMillimes(millimes);
  return `${number(whole)}${fraction ? `,${fraction}` : ''}`;
};
export const money = (millimes: number) => `${amount(millimes)} TND`;
export const time = (milliseconds: number) => tunisTime.format(milliseconds);
export const oliveName = (name: string) => name.replace(/^Ferme /, 'Oliveraie ');

export function budgetValue(value: string) {
  const valid = /^(\d{1,16})(?:[.,](\d{1,3}))?$/.exec(value.trim());
  if (!valid) return null;
  const millimes = Number(`${valid[1]}${(valid[2] ?? '').padEnd(3, '0')}`);
  return Number.isSafeInteger(millimes) ? millimes : null;
}

export function slotsValue(value: string) {
  if (!/^\d+$/.test(value.trim())) return null;
  const slots = Number(value);
  return Number.isSafeInteger(slots) ? slots : null;
}

export const inputBudget = (millimes: number) => {
  const { whole, fraction } = splitMillimes(millimes);
  return `${whole}${fraction ? `,${fraction}` : ''}`;
};

export const visitNoun = (count: number) => `${count} ${count === 1 ? 'visite' : 'visites'}`;
