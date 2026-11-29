import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Escalation } from '../../src/domain/engine.ts';
import { accessLabels, money, number, oliveName, outcomeLabels, planStatus, time, visitNoun, type Plan, type Room } from './presentation.ts';

export type Decision = 'approved' | 'rejected';

export function PlanComparison({ plan, history, farmNames }: { plan: Plan; history: Room['history']; farmNames: Map<string, string> }) {
  const previous = history.find(({ planId }) => planId === plan.previousPlanId);
  if (!previous) return null;
  const { diff, snapshot, limits } = plan;
  return <section className="dr-comparison" aria-labelledby="dr-comparison-title">
    <div className="dr-comparison-head"><h3 id="dr-comparison-title">V{previous.version} → V{plan.version}</h3><p>Budget disponible {money(limits.budgetMillimes)}</p></div>
    <dl className="dr-comparison-metrics">
      <div><dt>Créneaux</dt><dd>{number(limits.inspectionSlots - diff.inspectionSlots)} → {number(limits.inspectionSlots)}</dd></div>
      <div><dt>Visites retenues</dt><dd>{snapshot.slotsUsed - diff.slotsUsed} → {snapshot.slotsUsed}</dd></div>
      <div><dt>Budget alloué</dt><dd>{money(snapshot.spentMillimes - diff.spentMillimes)} → {money(snapshot.spentMillimes)}</dd></div>
    </dl>
    {diff.changes.length > 0 && <ul>{diff.changes.map(({ farmId, from, to }) => {
      const row = snapshot.rows.find((candidate) => candidate.farmId === farmId);
      return <li key={farmId}>
        <strong>{farmNames.get(farmId)} — {to ? outcomeLabels[to] : 'En attente'}</strong>
        <span className="dr-previous-outcome">V{previous.version} · {from ? outcomeLabels[from] : 'En attente'}</span>
        {row?.reasons[0] && <> {row.reasons[0].text}</>}
      </li>;
    })}</ul>}
  </section>;
}

export function Escalations({ entries, farmNames, onAccess, onDetails }: {
  entries: readonly Escalation[]; farmNames: Map<string, string>; onAccess: (id: string) => void; onDetails: (id: string) => void;
}) {
  const urgent = entries.filter(({ kind }) => kind === 'high');
  const possible = entries.filter(({ kind }) => kind === 'possible_high');
  return <>
    {urgent.length > 0 && <section className="dr-escalation" aria-labelledby="dr-escalation-title">
      <svg viewBox="0 0 24 24" width="24" height="24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.5"/><path d="M12 7v6m0 3h.01" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>
      <div><h3 id="dr-escalation-title">À traiter par le responsable · {urgent.length} {urgent.length === 1 ? 'cas' : 'cas urgents'}</h3>
        <ul>{urgent.map(({ id, farmId, reason, nextStep }) => {
          const access = reason.code === 'access_unconfirmed' ? 'unconfirmed' : reason.code === 'access_denied' ? 'denied' : null;
          return <li key={id}>
            <div><strong>{farmNames.get(farmId)} · Priorité élevée</strong><p>{access ? accessLabels[access] : `${reason.text} ${nextStep}`}</p></div>
            {access
              ? <button className="dr-link" type="button" onClick={() => onAccess(farmId)}>Vérifier l’accès</button>
              : <button className="dr-link" type="button" onClick={() => onDetails(farmId)}>Voir les preuves · {farmNames.get(farmId)}</button>}
          </li>;
        })}</ul>
      </div>
    </section>}
    {possible.length > 0 && <section className="dr-possible" aria-label="Priorité à vérifier">
      <h3>Priorité à vérifier</h3>
      <ul>{possible.map(({ id, farmId, reason, nextStep }) => <li key={id}><strong>{farmNames.get(farmId)}</strong> · {reason.text} {nextStep}</li>)}</ul>
    </section>}
  </>;
}

export function History({ versions }: { versions: Room['history'] }) {
  return <details className="dr-history">
    <summary>Historique des versions</summary>
    <ol>{versions.map(({ planId, version, status, decision }) => <li key={planId}>
      <strong>V{version} · {planStatus(status, decision)}</strong>
      {decision && <p>{decision.decision === 'approved' ? 'Approbation enregistrée' : 'Rejet enregistré'} · Responsable GDA · {time(decision.decidedAt)} (Tunis)</p>}
    </li>)}</ol>
  </details>;
}

type Acknowledgment = { acknowledgedEscalationIds: string[]; acknowledgeMissing: boolean };
type ReviewProps = {
  choice: Decision; plan: Plan; busy: boolean; error: string | null; farmNames: Map<string, string>;
  dismiss: () => void; confirm: (acknowledgment: Acknowledgment) => void;
};

export function PlanDecisionDialog({ choice, plan, busy, error, farmNames, dismiss, confirm }: ReviewProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [acknowledgedEscalationIds, setAcknowledged] = useState<string[]>([]);
  const [acknowledgeMissing, setAcknowledgeMissing] = useState(false);
  const approval = choice === 'approved';
  const { snapshot } = plan;
  const required = snapshot.escalations.filter(({ kind }) => kind === 'high');
  const ready = !approval || (required.every(({ id }) => acknowledgedEscalationIds.includes(id))
    && (snapshot.materialMissing.length === 0 || acknowledgeMissing));

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element.showModal();
    return () => {
      element.close();
      requestAnimationFrame(() => {
        if (element.open) return;
        if (opener?.isConnected && !opener.matches(':disabled')) opener.focus();
        else document.getElementById('dr-plan-title')?.focus();
      });
    };
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (ready && !busy) confirm({ acknowledgedEscalationIds, acknowledgeMissing });
  }

  return <dialog className="dr-dialog" ref={dialog} aria-labelledby="dr-dialog-title" onCancel={(event) => { event.preventDefault(); if (!busy) dismiss(); }}>
    <form onSubmit={submit}>
      <h2 id="dr-dialog-title">{approval ? 'Approuver' : 'Rejeter'} le plan V{plan.version}</h2>
      <p>{visitNoun(snapshot.slotsUsed)} · {money(snapshot.spentMillimes)} sur {money(plan.limits.budgetMillimes)}</p>
      {snapshot.selectedFarmIds.length > 0 && <ul className="dr-dialog-visits">{snapshot.rows.filter(({ outcome }) => outcome === 'selected').map(({ farmId, costMillimes, evidence }) => <li key={farmId}>
        <strong>{oliveName(evidence.farm.name)}</strong><strong>{money(costMillimes)}</strong>
      </li>)}</ul>}
      {approval && required.length > 0 && <fieldset className="dr-acknowledgment">
        <legend>Cas urgents à prendre en compte</legend>
        {required.map(({ id, farmId, reason }) => <div key={id}>
          <p>{farmNames.get(farmId)} · {reason.text}</p>
          <label><input type="checkbox" disabled={busy} checked={acknowledgedEscalationIds.includes(id)} onChange={({ target }) => {
            setAcknowledged((previous) => target.checked ? [...previous, id] : previous.filter((candidate) => candidate !== id));
          }} />J’ai pris connaissance du cas urgent de l’oliveraie {farmId}.</label>
        </div>)}
        <p className="dr-ack-note">Le suivi reste ouvert après l’approbation.</p>
      </fieldset>}
      {approval && snapshot.materialMissing.length > 0 && <fieldset className="dr-missing-acknowledgment">
        <legend>Informations manquantes</legend>
        <ul>{snapshot.materialMissing.map(({ farmId, code, text }) => <li key={`${farmId}-${code}`}><strong>{farmNames.get(farmId)}</strong> · {text}</li>)}</ul>
        <label><input type="checkbox" disabled={busy} checked={acknowledgeMissing} onChange={({ target }) => setAcknowledgeMissing(target.checked)} />J’ai pris connaissance des informations manquantes.</label>
      </fieldset>}
      {error && <p className="dr-alert" role="alert">{error}</p>}
      <footer><button className="dr-button dr-secondary" type="button" disabled={busy} onClick={dismiss}>Annuler</button>
        <button className="dr-button dr-primary" type="submit" disabled={!ready || busy}>{busy ? 'Enregistrement…' : `Confirmer V${plan.version}`}</button></footer>
    </form>
  </dialog>;
}
