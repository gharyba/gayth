'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Access } from '../../src/domain/types.ts';
import { recoverSession } from '../auth-client.ts';
import { SessionExit } from '../session-exit.tsx';
import { FarmRow } from './farm-evidence.tsx';
import { Escalations, History, PlanComparison, PlanDecisionDialog, type Decision } from './plan-review.tsx';
import { PriorityMap } from './priority-map.tsx';
import { budgetValue, inputBudget, money, number, oliveName, planStatus, slotsValue, time, type Plan, type Room } from './presentation.ts';
import './priority-map.css';

const api = '/api/decision-room';
type Operation = 'refresh' | 'plan' | 'access' | 'decision';
type Resources = { budget: string; slots: string };
type BrowserDecision = { choice: Decision; planId: string; revision: number };

class ApiError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

async function request<T>(url: string, options?: { method: 'POST' | 'PATCH'; payload: Record<string, unknown> }): Promise<T> {
  const response = await fetch(url, options && {
    method: options.method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options.payload),
  });
  const value = await response.json().catch(() => null);
  recoverSession(response.status, value?.error);
  if (!Array.isArray(value) && typeof value === 'object' && value !== null && response.ok) return value as T;
  throw new ApiError(response.status, typeof value?.error === 'string' ? value.error : 'unknown_response');
}

const titles: Record<Operation, string> = {
  refresh: 'Chargement…', plan: 'Recalcul en cours…', access: 'Mise à jour de l’accès…', decision: 'Enregistrement de la décision…',
};

function failureText(operation: Operation, error: unknown) {
  const code = error instanceof ApiError ? error.code : '';
  if (code === 'round_closed') return 'La fenêtre de 48 h est terminée. Aucun nouveau plan ne peut être généré.';
  if (code === 'unacknowledged_escalation') return 'Prenez connaissance de chaque cas urgent avant d’approuver le plan.';
  if (code === 'unacknowledged_missing_evidence') return 'Prenez connaissance des informations manquantes avant d’approuver le plan.';
  if (code === 'empty_plan') return 'Un plan sans visite peut être rejeté.';
  if (code === 'invalid_request') return 'Vérifiez les valeurs saisies avant de réessayer.';
  return { refresh: 'Le plan n’a pas pu être chargé. Actualisez pour réessayer.', plan: 'Le plan n’a pas pu être recalculé.',
    access: 'L’accès n’a pas pu être enregistré. Réessayez depuis le détail de l’exploitation.',
    decision: 'La décision n’a pas pu être enregistrée. Réessayez.' }[operation];
}

function planHeading(plan: Plan | null) {
  if (!plan) return 'Aucun plan généré';
  const { slotsUsed } = plan.snapshot;
  return slotsUsed === 0 ? 'Aucune visite planifiée' : slotsUsed === 1 ? 'Une visite proposée'
    : slotsUsed === 2 ? 'Deux visites proposées' : `${slotsUsed} visites proposées`;
}

function conflictText(conflict: ApiError, previous: Plan | null, refreshed: Room | null) {
  const current = refreshed?.currentPlan;
  if (current && current.planId !== previous?.planId) return 'Une nouvelle version du plan est disponible. Vérifiez le plan actuel avant de poursuivre.';
  if (conflict.code === 'decision_already_recorded' || (current?.decision && current.status !== 'stale')) return 'Une décision a déjà été enregistrée pour ce plan.';
  if (current && refreshed.evaluatedAt >= current.expiresAt) return `Le plan V${current.version} a expiré. Recalculez-le avant de décider.`;
  return 'Les données du plan ont changé. Vérifiez les informations avant de poursuivre.';
}

function ResourceTotals({ plan }: { plan: Plan }) {
  const { limits, snapshot } = plan;
  const budgetRemaining = limits.budgetMillimes - snapshot.spentMillimes;
  const slotsRemaining = limits.inspectionSlots - snapshot.slotsUsed;
  return <dl className="dr-totals" aria-label="Ressources du plan" data-testid="resource-summary">
    <div><dt>Budget alloué</dt><dd><strong>{money(snapshot.spentMillimes)}</strong> <span>/ {money(limits.budgetMillimes)}</span></dd>
      <dd><progress aria-label="Budget alloué" value={snapshot.spentMillimes} max={limits.budgetMillimes || 1} /></dd>
      <dd className="dr-remaining">{money(budgetRemaining)} restants</dd></div>
    <div><dt>Créneaux utilisés</dt><dd><strong>{number(snapshot.slotsUsed)}</strong> <span>/ {number(limits.inspectionSlots)}</span></dd>
      <dd><progress aria-label="Créneaux utilisés" value={snapshot.slotsUsed} max={limits.inspectionSlots || 1} /></dd>
      <dd className="dr-remaining">{number(slotsRemaining)} {slotsRemaining <= 1 ? 'créneau disponible' : 'créneaux disponibles'}</dd></div>
  </dl>;
}

export function DecisionRoom() {
  const [room, setRoom] = useState<Room | null>(null);
  const [resources, setResources] = useState<Partial<Resources>>({});
  const [operation, setOperation] = useState<Operation | null>('refresh');
  const [error, setError] = useState<{ operation: Operation; text: string } | null>(null);
  const [notice, setNotice] = useState('');
  const [decision, setDecision] = useState<BrowserDecision | null>(null);
  const [opened, setOpened] = useState<string[]>([]);
  const [mapOpen, setMapOpen] = useState(false);
  const activeWrite = useRef(false);
  const refreshEpoch = useRef(0);
  const pendingRequest = useRef<{ signature: string; requestId: string } | null>(null);
  const acceptedResources = useRef<Partial<Resources> | null>(null);

  const acceptRoom = useCallback((current: Room) => {
    setRoom(current);
    const applied = acceptedResources.current;
    if (applied) {
      acceptedResources.current = null;
      setResources((current) => current === applied ? {} : current);
    }
  }, []);

  const refresh = useCallback(async (quiet = false) => {
    if (activeWrite.current) return;
    const epoch = ++refreshEpoch.current;
    if (!quiet) setOperation('refresh');
    try {
      const result = await request<Room>(api);
      if (epoch !== refreshEpoch.current) return;
      acceptRoom(result);
      setError((current) => current?.operation === 'refresh' ? null : current);
    } catch (failure) {
      if (epoch === refreshEpoch.current) setError({ operation: 'refresh', text: failureText('refresh', failure) });
    } finally {
      if (epoch === refreshEpoch.current) setOperation(null);
    }
  }, [acceptRoom]);

  useEffect(() => {
    function refreshOnReturn() { if (document.visibilityState === 'visible') void refresh(true); }
    void refresh();
    window.addEventListener('focus', refreshOnReturn);
    document.addEventListener('visibilitychange', refreshOnReturn);
    return () => {
      refreshEpoch.current++;
      window.removeEventListener('focus', refreshOnReturn);
      document.removeEventListener('visibilitychange', refreshOnReturn);
    };
  }, [refresh]);

  const plan = room?.currentPlan ?? null;
  const currentRevision = room?.round.revision;
  const budget = resources.budget ?? (room ? inputBudget(room.round.budgetMillimes) : '');
  const slots = resources.slots ?? (room ? String(room.round.inspectionSlots) : '');
  const budgetMillimes = budgetValue(budget);
  const inspectionSlots = slotsValue(slots);
  const pending = room !== null && (budgetMillimes !== room.round.budgetMillimes || inspectionSlots !== room.round.inspectionSlots);
  const canPlan = room !== null && budgetMillimes !== null && inspectionSlots !== null && operation === null && error?.operation !== 'refresh';
  const canDecide = plan?.status === 'pending' && !pending && !operation && error?.operation !== 'refresh';
  const farmNames = new Map(room?.farms.map(({ farm }) => [farm.id, oliveName(farm.name)]));
  const confirmedPlan = decision && plan?.planId === decision.planId && currentRevision === decision.revision && plan.status === 'pending' ? plan : null;

  async function update(type: Exclude<Operation, 'refresh'>, url: string, payload: Record<string, unknown>, success: () => void) {
    if (activeWrite.current) return;
    activeWrite.current = true;
    refreshEpoch.current++;
    const method = type === 'access' ? 'PATCH' : 'POST';
    const signature = JSON.stringify([url, payload]);
    if (pendingRequest.current?.signature !== signature) pendingRequest.current = { signature, requestId: crypto.randomUUID() };
    setOperation(type);
    setError(null);
    setNotice('');
    let committed = false;
    let conflict: ApiError | null = null;
    try {
      await request(url, { method, payload: { ...payload, requestId: pendingRequest.current.requestId } });
      pendingRequest.current = null;
      committed = true;
      if (type === 'plan') acceptedResources.current = resources;
      success();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) {
        pendingRequest.current = null;
        conflict = failure;
        setDecision(null);
      } else setError({ operation: type, text: failureText(type, failure) });
    }
    if (committed || conflict) {
      let refreshed: Room | null = null;
      try { refreshed = await request<Room>(api); acceptRoom(refreshed); }
      catch (failure) { setError({ operation: 'refresh', text: failureText('refresh', failure) }); }
      if (conflict) setNotice(conflictText(conflict, plan, refreshed));
    }
    activeWrite.current = false;
    setOperation(null);
  }

  function calculate(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (!canPlan || currentRevision === undefined) return;
    void update('plan', `${api}/plans`, { expectedRevision: currentRevision, budgetMillimes, inspectionSlots }, () => {
      setNotice('Plan actualisé.');
    });
  }

  function saveAccess(farmId: string, access: Access) {
    if (currentRevision === undefined || operation || error?.operation === 'refresh') return;
    void update('access', `${api}/farms/${encodeURIComponent(farmId)}/access`, { expectedRevision: currentRevision, access }, () => {
      setNotice(`Accès enregistré · ${farmNames.get(farmId)}.`);
    });
  }

  function openEvidence(farmId: string, access = false) {
    if (window.matchMedia('(max-width: 1499px)').matches) setMapOpen(false);
    setOpened((current) => current.includes(farmId) ? current : [...current, farmId]);
    requestAnimationFrame(() => {
      const target = document.getElementById(`dr-farm-${farmId}${access ? '-access' : ''}`);
      target?.scrollIntoView({ block: 'nearest' });
      target?.focus({ preventScroll: true });
    });
  }

  const dialogError = error?.operation === 'decision' && confirmedPlan ? error.text : null;
  const pageError = error && !dialogError ? error : null;
  const staleCopy = plan?.status === 'stale' && (plan.revision !== currentRevision
    ? 'Une donnée ou une limite utilisée par ce plan a changé. Recalculez avant de décider.'
    : room && room.evaluatedAt >= plan.expiresAt ? 'Une preuve ou la fenêtre du plan a expiré. Recalculez avant de décider.'
      : 'Ce plan doit être recalculé avant une nouvelle décision.');

  return <div className="dr-page">
    <div className="dr-shell">
      <header className="dr-header">
        <div className="dr-name">
          {/* The GHAYTH lockup is a local vector. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/ghayth/ghayth-lockup-light.svg" width="148" height="32" alt="GHAYTH | غيث" />
          <span>Decision Room</span>
        </div>
        <div className="dr-header-context">
          <span className="dr-badge" data-tone="neutral">Scénario simulé</span>
          <span className="dr-badge" data-tone="info">Météo simulée</span>
        </div>
        <div className="dr-session"><SessionExit className="dr-link dr-route-link" /></div>
      </header>
      <main className="dr-content">
        <div className="dr-intro">
          <div><h1>Planifier les visites</h1><p>GDA de démonstration · Sfax · Fenêtre de 48 h</p></div>
          <div className="dr-intro-meta">
            <div className="dr-clock">
              {room && <p>{time(room.round.anchorMs)} → {time(room.round.endMs)} · Heure de Tunis</p>}
              <button className="dr-link" type="button" onClick={() => void refresh()} disabled={operation !== null}>Actualiser</button>
            </div>
            <div className="dr-status" role="status">{operation ? titles[operation] : notice}</div>
          </div>
        </div>
        <div className="dr-workspace">
          <aside className="dr-resources" aria-label="Ressources disponibles">
            <h2>Ressources disponibles</h2>
            <form onSubmit={calculate} noValidate>
              <div className="dr-fields">
                <div className="dr-field"><label htmlFor="dr-budget">Budget</label>
                  <div className="dr-unit-field"><input id="dr-budget" type="text" inputMode="decimal" value={budget} disabled={!room || Boolean(operation)}
                    maxLength={20} aria-invalid={room !== null && budgetMillimes === null} aria-describedby={room && budgetMillimes === null ? 'dr-budget-error' : undefined}
                    onChange={({ target }) => setResources((current) => ({ ...current, budget: target.value }))} /><span aria-hidden="true">TND</span></div>
                  {room && budgetMillimes === null && <p className="dr-field-error" id="dr-budget-error">Saisissez un montant positif ou nul, avec trois décimales au maximum.</p>}
                </div>
                <div className="dr-field"><label htmlFor="dr-slots">Créneaux de visite</label>
                  <input id="dr-slots" type="text" inputMode="numeric" value={slots} disabled={!room || Boolean(operation)} maxLength={16}
                    aria-invalid={room !== null && inspectionSlots === null} aria-describedby={room && inspectionSlots === null ? 'dr-slots-error' : undefined}
                    onChange={({ target }) => setResources((current) => ({ ...current, slots: target.value }))} />
                  {room && inspectionSlots === null && <p className="dr-field-error" id="dr-slots-error">Saisissez un nombre entier positif ou nul.</p>}
                </div>
              </div>
              <button className="dr-button dr-primary" type="submit" disabled={!canPlan}>{plan ? 'Recalculer le plan' : 'Générer le plan'}</button>
            </form>
            {plan && <ResourceTotals plan={plan} />}
          </aside>
          <section className="dr-plan" aria-labelledby="dr-plan-title" aria-busy={operation === 'plan' || (!room && operation === 'refresh')}>
            <div className="dr-plan-head">
              <div className="dr-plan-heading">
                <h2 id="dr-plan-title" tabIndex={-1}>{room ? planHeading(plan) : 'Plan des visites'}</h2>
                {plan && <span className="dr-version">Plan proposé · V{plan.version}</span>}
              </div>
              {plan && <span className="dr-badge dr-plan-status" data-testid="plan-status"
                data-tone={pending || plan.status === 'stale' ? 'attention' : plan.status === 'approved' ? 'success' : plan.status === 'rejected' ? 'neutral' : 'info'}>
                {pending ? 'À recalculer' : planStatus(plan.status, plan.decision)}</span>}
            </div>
            {pageError && <div className="dr-alert" role="alert"><p>{pageError.text}</p>
              {(pageError.operation === 'plan' || pageError.operation === 'refresh') && <button type="button" className="dr-link" disabled={operation !== null}
                onClick={() => pageError.operation === 'plan' ? calculate() : void refresh()}>Réessayer</button>}
            </div>}
            {plan?.status === 'approved' && <p className="dr-approval">Version approuvée · V{plan.version} <span>Décision enregistrée · Responsable GDA</span></p>}
            {plan?.status === 'rejected' && <p className="dr-rejection">Version rejetée · V{plan.version} <span>Décision enregistrée · Responsable GDA</span></p>}
            {staleCopy && <p className="dr-stale">{staleCopy}</p>}
            {pending && <p className="dr-stale">Les ressources ont changé. Le plan affiché conserve les limites enregistrées.</p>}
            {plan?.snapshot.slotsUsed === 0 && <p className="dr-empty">Aucune visite ne peut être retenue avec {money(plan.limits.budgetMillimes)} et {number(plan.limits.inspectionSlots)} créneaux. Les cas à traiter restent visibles.</p>}
            {plan && <PlanComparison plan={plan} history={room?.history ?? []} farmNames={farmNames} />}
            {plan && <Escalations entries={plan.snapshot.escalations} farmNames={farmNames} onAccess={(id) => openEvidence(id, true)} onDetails={openEvidence} />}
            {room && <section aria-labelledby="dr-farms-title" className="dr-farms">
              <div className="dr-farms-head">
                <h2 id="dr-farms-title">Les {room.farms.length} exploitations</h2>
                <p className="dr-farms-caption">Indice de priorité de visite · non validé · 0 à 10 points</p>
                <button type="button" className="dr-map-toggle" aria-pressed={mapOpen} onClick={() => setMapOpen(!mapOpen)}>
                  <svg aria-hidden="true" width="15" height="15" viewBox="0 0 20 20" fill="none"><path d="m2.5 5 5-2 5 2 5-2v12l-5 2-5-2-5 2V5Zm5-2v12m5-10v12" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /></svg>
                  Cartographie des priorités
                </button>
              </div>
              <div className="dr-map-layout" data-map-open={mapOpen}>
                {mapOpen && <PriorityMap farms={room.farms} plan={plan} onSelect={openEvidence} />}
                <div className="dr-farm-list">
                  <div className="dr-farm-grid dr-farm-labels" aria-hidden="true"><span>Exploitation et signaux</span><span>Urgence</span>
                    <span>Admissibilité</span><span>Coût</span><span>{plan?.status === 'stale' ? 'Dernier résultat du plan' : 'Résultat du plan'}</span></div>
                  {room.farms.map((item) => {
                    const id = item.farm.id;
                    return <FarmRow key={id} item={item} changed={Boolean(plan?.previousPlanId && plan.diff.changes.some(({ farmId }) => farmId === id))}
                      planRow={plan?.snapshot.rows.find(({ farmId }) => farmId === id)} stale={plan?.status === 'stale'} open={opened.includes(id)} clock={room.evaluatedAt}
                      busy={Boolean(operation) || error?.operation === 'refresh'} saveAccess={(access) => saveAccess(id, access)} toggle={() => {
                        setOpened((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
                      }} />;
                  })}
                </div>
              </div>
            </section>}
            {plan && room && <div className="dr-plan-foot">
              <History versions={room.history} />
              {plan.status === 'pending' && <div className="dr-decision-actions">
                <button type="button" className="dr-button dr-secondary" disabled={!canDecide} onClick={() => {
                  setError(null);
                  setDecision({ choice: 'rejected', planId: plan.planId, revision: room.round.revision });
                }}>Rejeter V{plan.version}</button>
                {plan.snapshot.slotsUsed > 0 && <button type="button" className="dr-button dr-primary" disabled={!canDecide} onClick={() => {
                  setError(null);
                  setDecision({ choice: 'approved', planId: plan.planId, revision: room.round.revision });
                }}>Approuver V{plan.version}</button>}
              </div>}
            </div>}
          </section>
        </div>
        {decision && confirmedPlan && <PlanDecisionDialog key={confirmedPlan.planId} plan={confirmedPlan} choice={decision.choice}
          busy={operation === 'decision'} error={dialogError} farmNames={farmNames} dismiss={() => { setDecision(null); setError(null); }}
          confirm={(acknowledgment) => void update('decision', `${api}/plans/${encodeURIComponent(confirmedPlan.planId)}/decision`, {
            expectedRevision: decision.revision, decision: decision.choice, ...acknowledgment,
          }, () => { setDecision(null); setNotice(`Décision enregistrée pour V${confirmedPlan.version}.`); })} />}
      </main>
    </div>
  </div>;
}
