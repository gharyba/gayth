import { openFoundation } from '../src/server/foundation.ts';

const foundation = openFoundation({ path: ':memory:' });
try {
  console.log('Scénario fictif E01 · Météo simulée · Aucun appel IA');
  const scenarios = [
    { name: 'V1', budget: 300, slots: 2 },
    { name: 'V2', budget: 300, slots: 1 },
    { name: 'Budget réduit', budget: 100, slots: 2 },
    { name: 'Aucun créneau', budget: 300, slots: 0 },
    { name: 'Budget nul', budget: 0, slots: 2 },
  ];
  const rows = scenarios.map(({ name, budget, slots }, index) => {
    const { snapshot } = foundation.recalculate({
      requestId: `demo-${index}`, expectedRevision: foundation.readDecisionRoom().round.revision,
      budgetMillimes: budget * 1_000, inspectionSlots: slots,
    });
    return {
      Scénario: name, 'Budget (TND)': budget, Créneaux: slots, Visites: snapshot.selectedFarmIds.join(' + ') || 'Aucune',
      'Dépense (TND)': snapshot.spentMillimes / 1_000,
      'À traiter': snapshot.escalations.filter(({ kind }) => kind === 'high').map(({ farmId }) => farmId).join(', '),
    };
  });
  console.table(rows);
} finally {
  foundation.close();
}
