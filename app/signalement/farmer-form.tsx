'use client';

import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { factCodes, polarities } from '../../src/domain/types.ts';
import type { FactCode, Polarity, ReviewState } from '../../src/domain/types.ts';
import type { parseExtraction } from '../../src/server/extraction.ts';
import { recoverSession } from '../auth-client.ts';
import { SessionExit } from '../session-exit.tsx';
import { analysisError, displayTunisTime, factLabels, parseTunisInput, polarityLabels, tunisInputTime } from './farmer-copy.ts';

type Extraction = ReturnType<typeof parseExtraction>;
type Draft = {
  draftId: string;
  farmId: string;
  origin: 'ai_live' | 'ai_saved' | 'manual' | 'structured_fixture';
  extraction: Extraction | null;
  status: 'ready' | 'manual' | 'failed';
  errorCode: string | null;
  attemptedAt: number | null;
  savedAvailable: boolean;
  supersedesReportId?: string;
};
type ReviewedFact = { id: number; code: FactCode; polarity: Polarity; originalCode?: FactCode };
type Mode = 'manual' | 'saved';
type Step = 'entry' | 'loading' | 'failure' | 'review' | 'success';
type ReportContext = { farms: { id: string; name: string }[]; scenarioNow: number; simulated: boolean };
type Receipt = { reportId: string; receipt: { farmId: string; observedAt: number | null } };

const maxCharacters = 1500;
const originLabels = { ai_live: 'Interprétation IA', ai_saved: 'Analyse IA enregistrée',
  manual: 'Saisie manuelle', structured_fixture: 'Données de test structurées' };
const reviewLabels: Record<ReviewState, string> = {
  confirmed_signals: 'Signaux confirmés', explicit_no_signal: 'Aucun signe actif', unresolved: 'Des signaux restent à vérifier',
};

class RequestError extends Error {}

async function post<T>(url: string, value: unknown): Promise<T> {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
  const json = await response.json();
  recoverSession(response.status, json?.error);
  if (!response.ok) throw new RequestError(typeof json?.error === 'string' ? json.error : 'internal_error');
  return json as T;
}

function reviewPermitted(state: ReviewState, facts: readonly ReviewedFact[]) {
  if (state === 'confirmed_signals') return facts.some(({ polarity }) => polarity === 'present');
  if (state === 'explicit_no_signal') return facts.every(({ polarity }) => polarity === 'absent');
  return true;
}

function OriginalText({ text, failure = false }: { text: string; failure?: boolean }) {
  return <figure className="farmer-original">
    <figcaption>{failure ? 'Votre texte est conservé' : 'Votre texte d’origine'}</figcaption>
    <blockquote dir="auto">{text}</blockquote>
  </figure>;
}

export function FarmerForm({ farms, scenarioNow, simulated }: ReportContext) {
  const [step, setStep] = useState<Step>('entry');
  const [loadingMode, setLoadingMode] = useState<Mode | 'analysis'>('analysis');
  const [farmId, setFarmId] = useState('');
  const [text, setText] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [facts, setFacts] = useState<ReviewedFact[]>([]);
  const [editing, setEditing] = useState<number | null>(null);
  const [reviewState, setReviewState] = useState<ReviewState | ''>('');
  const [observed, setObserved] = useState('');
  const [unknownTime, setUnknownTime] = useState(false);
  const [extent, setExtent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);
  const asyncLock = useRef(false);
  const nextFactId = useRef(0);
  const pendingSubmission = useRef<{ signature: string; requestId: string } | null>(null);

  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return; }
    heading.current?.focus();
  }, [step]);

  const farm = farms.find(({ id }) => id === farmId);
  const count = [...text].length;
  const meaningful = text.trim().length > 0 && count <= maxCharacters;
  const canAnalyze = Boolean(farm && meaningful && step !== 'loading');
  const observedAt = unknownTime ? null : parseTunisInput(observed);
  const timeValid = unknownTime || (observedAt !== null && observedAt <= scenarioNow);
  const eligibleToSubmit = Boolean(draft && reviewState && reviewPermitted(reviewState, facts) && timeValid && !posting);

  function changeSource(nextFarm: string, nextText: string) {
    setFarmId(nextFarm);
    setText(nextText);
    setDraft(null);
    setError(null);
    pendingSubmission.current = null;
  }

  function openReview(next: Draft) {
    setDraft(next);
    const initialFacts = next.extraction?.facts.map(({ code, polarity }, id) => ({ id, code, polarity, originalCode: code })) ?? [];
    nextFactId.current = initialFacts.length;
    setFacts(initialFacts);
    setEditing(null);
    setObserved('');
    setUnknownTime(false);
    setExtent('');
    setReviewState('');
    setError(null);
    pendingSubmission.current = null;
    setStep('review');
  }

  async function analyze(mode?: Mode) {
    if (!canAnalyze || asyncLock.current || !farm) return;
    if (mode === 'manual' && draft?.origin === 'manual' && step === 'failure') {
      openReview(draft);
      return;
    }
    asyncLock.current = true;
    setError(null);
    setLoadingMode(mode ?? 'analysis');
    setStep('loading');
    try {
      const result = await post<Draft>('/api/reports/analyze', { farmId, text, ...(mode && { mode }) });
      if (result.farmId !== farmId) throw new Error('wrong_farm');
      if (result.status === 'failed') {
        setDraft(result);
        setError(result.errorCode);
        setStep('failure');
      } else {
        openReview(result);
      }
    } catch (failure) {
      setError(failure instanceof RequestError ? failure.message : 'network_error');
      setStep('failure');
    } finally {
      asyncLock.current = false;
    }
  }

  function updateFact(id: number, patch: Partial<Pick<ReviewedFact, 'code' | 'polarity'>>) {
    const next = facts.map((fact) => fact.id === id ? { ...fact, ...patch } : fact);
    setFacts(next);
    if (reviewState && !reviewPermitted(reviewState, next)) setReviewState('');
  }

  function removeFact(id: number) {
    const next = facts.filter((fact) => fact.id !== id);
    setFacts(next);
    setEditing(null);
    if (reviewState && !reviewPermitted(reviewState, next)) setReviewState('');
  }

  function addFact() {
    const code = factCodes.find((candidate) => !facts.some((fact) => fact.code === candidate));
    if (!code) return;
    const id = nextFactId.current++;
    setFacts([...facts, { id, code, polarity: 'unclear' }]);
    setEditing(id);
    if (reviewState === 'explicit_no_signal') setReviewState('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!eligibleToSubmit || !draft || !reviewState || asyncLock.current) return;
    const payload = {
      draftId: draft.draftId, observedAt, affectedExtent: extent.trim() || null,
      facts: facts.map(({ code, polarity }) => ({ code, polarity })), reviewState,
      supersedesReportId: draft.supersedesReportId,
    };
    const signature = JSON.stringify(payload);
    if (pendingSubmission.current?.signature !== signature) pendingSubmission.current = { signature, requestId: crypto.randomUUID() };
    asyncLock.current = true;
    setPosting(true);
    setError(null);
    try {
      setReceipt(await post<Receipt>('/api/reports', { ...payload, requestId: pendingSubmission.current.requestId }));
      setStep('success');
    } catch (failure) {
      setError(failure instanceof RequestError ? failure.message : 'network_error');
    } finally {
      setPosting(false);
      asyncLock.current = false;
    }
  }

  const loadingTitle = { analysis: 'Analyser l’observation', manual: 'Préparer le signalement', saved: 'Charger l’analyse enregistrée' }[loadingMode];
  const title = { entry: 'Signaler une observation', loading: loadingTitle, failure: 'Analyse indisponible',
    review: 'Vérifier le signalement', success: 'Signalement transmis' }[step];
  const irrigationKnown = facts.some(({ code, polarity }) => polarity !== 'unclear'
    && (code === 'irrigation_interrupted' || code === 'low_water_supply'));
  const managerNavigation = <div className="farmer-handoff">
    <SessionExit label="Changer de rôle" />
  </div>;

  return <div className="farmer-page">
    <div className="farmer-shell">
      <header className="farmer-brand">
        <div>
          {/* The approved logo is a local vector asset with a fixed aspect ratio. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/ghayth/ghayth-lockup-light.svg" alt="GHAYTH | غيث" width="148" height="32" />
          <p className="farmer-slogan" lang="ar-TN" dir="rtl">نعرفوا وين نبدأوا</p>
        </div>
        {simulated && <span className="farmer-badge">Scénario simulé</span>}
      </header>

      <main className="farmer-content" aria-busy={step === 'loading' || posting}>
        <h1 ref={heading} tabIndex={-1}>{title}</h1>
        {step !== 'entry' && farm && <p className="farmer-context"><strong>{farm.name}</strong> · Sfax</p>}

        {(step === 'entry' || step === 'loading') && <form className="farmer-stack" onSubmit={(event) => { event.preventDefault(); void analyze(); }}>
          {step === 'entry' && !farm && <p className="farmer-help">Choisissez l’exploitation concernée.</p>}
          {step === 'entry' && <div className="farmer-field">
            <label htmlFor="farmer-farm">Exploitation</label>
            <select id="farmer-farm" value={farmId} onChange={(event) => changeSource(event.target.value, text)}>
              <option value="">Sélectionner une exploitation</option>
              {farms.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
          </div>}
          {(farm || step === 'loading') && <div className="farmer-field">
            <label htmlFor="farmer-observation">Votre observation</label>
            <p className="farmer-help" id="farmer-language">Écrivez en français ou en arabe tunisien.</p>
            <textarea id="farmer-observation" dir="auto" value={text} readOnly={step === 'loading'}
              aria-describedby="farmer-language farmer-count" aria-invalid={count > maxCharacters}
              onChange={(event) => changeSource(farmId, event.target.value)} rows={5} />
            <small id="farmer-count" className={count > maxCharacters ? 'farmer-count farmer-invalid' : 'farmer-count'}>{count} / 1 500 caractères</small>
          </div>}
          <button className="farmer-primary" type="submit" disabled={!canAnalyze}>{step === 'loading'
            ? (loadingMode === 'analysis' ? 'Analyse en cours…' : 'Chargement…') : 'Analyser mon observation'}</button>
          {step === 'entry' && farm && <button className="farmer-secondary" type="button" disabled={!canAnalyze} onClick={() => void analyze('manual')}>Saisie manuelle</button>}
        </form>}
        {step === 'entry' && managerNavigation}
        <div className="farmer-status" role="status">{step === 'loading' && loadingMode === 'analysis' && 'L’IA recherche les observations dans votre texte.'}</div>

        {step === 'failure' && <div className="farmer-stack">
          <OriginalText text={text} failure />
          <p className="farmer-notice farmer-urgent" role="alert">{analysisError(error)}</p>
          <button className="farmer-primary" onClick={() => void analyze()}>Réessayer</button>
          <h2>Continuer autrement</h2>
          <button className="farmer-secondary" onClick={() => void analyze('manual')}>Saisie manuelle</button>
          {draft?.savedAvailable
            ? <button className="farmer-secondary" onClick={() => void analyze('saved')}>Analyse IA enregistrée</button>
            : <p className="farmer-help">Aucune analyse IA enregistrée pour ce texte.</p>}
          <button className="farmer-text-button" onClick={() => { setDraft(null); setStep('entry'); }}>Modifier le texte ou l’exploitation</button>
        </div>}

        {step === 'review' && draft && <form className="farmer-stack" onSubmit={submit}>
          <OriginalText text={text} />
          <div className="farmer-review-heading">
            <span className="farmer-badge farmer-info">{originLabels[draft.origin]}</span>
            <button type="button" className="farmer-text-button" onClick={addFact} disabled={posting || facts.length >= factCodes.length}>Ajouter un signal</button>
          </div>
          {draft.attemptedAt !== null && draft.origin === 'ai_saved'
            && <p className="farmer-help">Enregistrée le {displayTunisTime(draft.attemptedAt)} · heure de Tunis</p>}
          {draft.extraction?.reviewFlags.some((flag) => flag !== 'no_relevant_content')
            && <p className="farmer-notice farmer-attention"><strong>À vérifier.</strong> Relisez les signaux ambigus ou contradictoires.</p>}
          {facts.length === 0 && <p className="farmer-help">Aucun signal dans la liste. Ajoutez-en un si nécessaire.</p>}
          {facts.length > 0 && <ul className="farmer-facts">
            {facts.map((fact) => {
              const extracted = draft.extraction?.facts.find(({ code }) => code === fact.code);
              const original = draft.extraction?.facts.find(({ code }) => code === fact.originalCode);
              const evidence = extracted ?? original;
              const provenance = extracted ? (extracted.polarity === fact.polarity ? 'Issu du texte' : 'Modifié') : 'Ajouté';
              return <li key={fact.id} className="farmer-fact">
                <div className="farmer-review-heading">
                  <strong>{factLabels[fact.code]}</strong>
                  <button type="button" className="farmer-text-button" disabled={posting}
                    aria-expanded={editing === fact.id} aria-controls={`farmer-edit-${fact.id}`}
                    aria-label={`Modifier ${factLabels[fact.code]}`} onClick={() => setEditing(editing === fact.id ? null : fact.id)}>
                    {editing === fact.id ? 'Terminer' : 'Modifier'}</button>
                </div>
                <p className="farmer-help">{polarityLabels[fact.polarity]} · {provenance}{evidence && ` · ${evidence.certainty === 'explicit' ? 'Explicite' : 'Ambigu'}`}</p>
                {evidence && <p className="farmer-evidence">{extracted ? 'Citation' : 'Citation du signal d’origine'} <bdi dir="auto">{evidence.quote}</bdi></p>}
                <div id={`farmer-edit-${fact.id}`} className="farmer-edit farmer-stack" hidden={editing !== fact.id}>
                  <div className="farmer-field"><label htmlFor={`farmer-code-${fact.id}`}>Signal relevé</label>
                    <select id={`farmer-code-${fact.id}`} value={fact.code} onChange={({ target }) => updateFact(fact.id, { code: target.value as FactCode })} disabled={posting}>
                      {factCodes.filter((code) => code === fact.code || !facts.some((other) => other.code === code)).map((code) => <option key={code} value={code}>{factLabels[code]}</option>)}
                    </select>
                  </div>
                  <div className="farmer-field"><label htmlFor={`farmer-polarity-${fact.id}`}>État du signal</label>
                    <select id={`farmer-polarity-${fact.id}`} value={fact.polarity} onChange={({ target }) => updateFact(fact.id, { polarity: target.value as Polarity })} disabled={posting}>
                      {polarities.map((polarity) => <option key={polarity} value={polarity}>{polarityLabels[polarity]}</option>)}
                    </select>
                  </div>
                  <button type="button" className="farmer-text-button" disabled={posting} onClick={() => removeFact(fact.id)}>Retirer</button>
                </div>
              </li>;
            })}
          </ul>}

          <section className="farmer-missing farmer-stack" aria-labelledby="farmer-missing-title">
            <h2 id="farmer-missing-title">À compléter</h2>
            <p className="farmer-help">Quand l’avez-vous observé pour la dernière fois ?</p>
            <label className="farmer-field">Date et heure d’observation
              <input type="datetime-local" value={observed} max={tunisInputTime(scenarioNow)} disabled={unknownTime || posting}
                onChange={({ target }) => setObserved(target.value)} aria-describedby="farmer-clock" aria-invalid={Boolean(observed) && !timeValid} />
            </label>
            <label className="farmer-checkbox">
              <input type="checkbox" checked={unknownTime} disabled={posting} onChange={({ target }) => {
                setUnknownTime(target.checked);
                if (target.checked) setObserved('');
              }} />Je ne connais pas la date
            </label>
            <p className="farmer-help" id="farmer-clock">{simulated ? `Horloge du scénario · ${displayTunisTime(scenarioNow)} · heure de Tunis` : 'Heure de Tunis'}</p>
            {observed && !timeValid && <p className="farmer-invalid" role="alert">Choisissez une date d’observation valide qui n’est pas dans le futur.</p>}
            <label className="farmer-field">Étendue de la coupure · facultatif
              <input type="text" value={extent} onChange={({ target }) => setExtent(target.value)} maxLength={200} disabled={posting}
                placeholder="Non renseignée" aria-describedby="farmer-extent" />
            </label>
            <p className="farmer-help" id="farmer-extent">Toute l’oliveraie ou une partie ?</p>
            {!irrigationKnown && <p className="farmer-help">L’irrigation est-elle interrompue ou réduite ? Ajoutez un signal si vous le savez. Sinon, laissez cette information inconnue.</p>}
          </section>

          <div className="farmer-field"><label htmlFor="farmer-review-state">État du signalement</label>
            <select id="farmer-review-state" value={reviewState} disabled={posting} onChange={({ target }) => setReviewState(target.value as ReviewState | '')}>
              <option value="">Confirmer l’état des signaux</option>
              {Object.entries(reviewLabels).map(([state, label]) => <option key={state} value={state} disabled={!reviewPermitted(state as ReviewState, facts)}>{label}</option>)}
            </select>
          </div>
          {error && <p className="farmer-notice farmer-urgent" role="alert">
            {['stale_assessment', 'draft_already_submitted', 'unknown_draft'].includes(error)
              ? 'Ce brouillon ne peut plus être envoyé. Revenez au texte pour préparer un nouveau signalement.'
              : 'Votre signalement n’a pas pu être enregistré. Vérifiez les informations et réessayez.'}
          </p>}
          <button type="submit" className="farmer-primary" disabled={!eligibleToSubmit}>{posting ? 'Envoi en cours…' : 'Confirmer et envoyer'}</button>
          <p className="farmer-help">Vérifiez les informations avant l’envoi.</p>
          <button className="farmer-text-button" type="button" disabled={posting}
            onClick={() => { setDraft(null); setError(null); pendingSubmission.current = null; setStep('entry'); }}>Modifier le texte ou l’exploitation</button>
        </form>}

        {step === 'success' && receipt && <div className="farmer-stack">
          <section className="farmer-receipt" aria-label="Confirmation d’envoi">
            <svg viewBox="0 0 24 24" width="36" height="36" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5"><circle cx="12" cy="12" r="10"/><path d="m7.5 12 3 3 6-6" /></svg>
            <p><strong>Votre observation a été envoyée.</strong></p>
            <p>Le responsable peut la consulter.</p>
          </section>
          {managerNavigation}
          <button className="farmer-secondary" onClick={() => { changeSource('', ''); setReceipt(null); setStep('entry'); }}>Faire un autre signalement</button>
        </div>}
      </main>
    </div>
  </div>;
}
