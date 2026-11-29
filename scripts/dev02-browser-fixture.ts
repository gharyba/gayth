import assert from 'node:assert/strict';
import { demoNowMs } from '../src/domain/fixture.ts';
import { openFoundation } from '../src/server/foundation.ts';

const [path, command, variant] = process.argv.slice(2);
if (!path || !command) throw new Error('Usage: node scripts/dev02-browser-fixture.ts <database> <seed|draft|state|replan> [variant]');

const foundation = openFoundation({ path });
const { reports } = foundation;

function recalculate(requestId: string) {
  return foundation.recalculate({
    requestId,
    expectedRevision: foundation.readDecisionRoom().round.revision,
    budgetMillimes: 300_000,
    inspectionSlots: 1,
  });
}

function state() {
  const { round, farms, currentPlan } = foundation.readDecisionRoom();
  return {
    revision: round.revision,
    farms: farms.map(({ farm, assessment, evaluation }) => ({
      farmId: farm.id,
      known: evaluation.urgency.known,
      field: evaluation.urgency.components.field.known,
      assessment,
    })),
    plan: currentPlan && {
      id: currentPlan.planId,
      status: currentPlan.status,
      approved: currentPlan.approvalApplicable,
      cost: currentPlan.snapshot.spentMillimes,
      selected: currentPlan.snapshot.selectedFarmIds,
      limits: currentPlan.limits,
    },
  };
}

try {
  switch (command) {
    case 'seed': {
      const clear = reports.createDraft({ farmId: 'A', text: 'Aucun signe de stress observé.' });
      reports.submitAssessment({
        draftId: clear.draftId, observedAt: demoNowMs, facts: [],
        reviewState: 'explicit_no_signal', requestId: 'dev02-browser-clear-a',
      });
      const plan = recalculate('dev02-browser-plan-b');
      assert.deepEqual(plan.snapshot.selectedFarmIds, ['B']);
      foundation.decide(plan.planId, {
        requestId: 'dev02-browser-approve-b',
        expectedRevision: plan.revision,
        decision: 'approved',
        acknowledgeMissing: true,
        acknowledgedEscalationIds: plan.snapshot.escalations.filter(({ kind }) => kind === 'high').map(({ id }) => id),
      });
      break;
    }
    case 'draft': {
      assert(variant === 'fresh' || variant === 'correction');
      const arabic = variant === 'correction';
      const quote = arabic ? 'السقي مقصوص' : 'L’irrigation est coupée';
      const text = arabic ? 'السقي مقصوص في زوز صفوف بحذا البير.' : 'L’irrigation est coupée dans les deux rangs près du puits.';
      const { text: _text, textHash: _hash, ...draft } = reports.createDraft({ farmId: 'A', text }, {
        kind: 'structured_fixture',
        extraction: {
          language: arabic ? 'tn_ar' : 'fr',
          facts: [{ category: 'resource_issue', code: 'irrigation_interrupted', polarity: 'present', certainty: 'explicit', quote }],
          missing: ['observed_at', 'affected_extent'],
          reviewFlags: [],
        },
      });
      console.log(JSON.stringify({ text, response: { ...draft, savedAvailable: false } }));
      break;
    }
    case 'replan':
      assert(variant === 'fresh' || variant === 'correction');
      recalculate(`dev02-browser-plan-${variant}`);
      break;
    case 'state':
      break;
    default:
      throw new Error('Unknown DEV02 browser fixture command');
  }
  if (command !== 'draft') console.log(JSON.stringify(state()));
} finally {
  foundation.close();
}
