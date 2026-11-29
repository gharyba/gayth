import type { Access, Assessment, FactCode, Weather } from '../../src/domain/types.ts';
import type { FarmEvaluation, PlanRow } from '../../src/domain/engine.ts';
import { accessLabels, eligibilityLabels, money, oliveName, outcomeLabels, time, type Farm } from './presentation.ts';

const facts: Record<FactCode, string> = {
  dry_soil: 'Sol sec', reported_heat: 'Forte chaleur signalée', wilting: 'Feuilles flétries',
  leaf_yellowing: 'Jaunissement des feuilles', irrigation_interrupted: 'Coupure d’irrigation', low_water_supply: 'Débit d’irrigation réduit',
};
const polarities = { present: 'Présent', absent: 'Absent', unclear: 'Incertain' };
const provenance = { accepted: 'Confirmé', edited: 'Modifié', added: 'Ajouté' };
const urgencyLabels = { high: 'Élevée', intermediate: 'Intermédiaire', lower: 'Modérée', none: 'Aucun point connu' };
const statusOfObservation = {
  missing: 'Signalement manquant', retracted: 'Signalement retiré', missing_time: 'Date inconnue',
  future: 'Date d’observation invalide', stale: 'Expirée', fresh: 'Récente',
};
const statusOfWeather = { missing: 'Prévision manquante', unusable: 'Prévision inutilisable', stale: 'Expirée', usable: 'Valable sur la fenêtre du plan' };
const irrigation = { constrained: 'Accès à l’eau contraint', reliable: 'Accès à l’eau fiable', unknown: 'Accès à l’eau inconnu' };

function sourceLabel(assessment: Assessment) {
  if (assessment.id.startsWith('seed-assessment-')) return 'Signalement fictif du scénario';
  return { ai_live: 'Interprétation IA revue par l’agriculteur', ai_saved: 'Analyse IA enregistrée et revue',
    manual: 'Saisie manuelle', structured_fixture: 'Données de test structurées' }[assessment.draftOrigin ?? 'manual'];
}

function Points({ component }: { component: FarmEvaluation['urgency']['components']['field'] }) {
  const { known, upper } = component;
  return <strong className="dr-points">{known == null ? `Inconnu · 0–${upper} pts`
    : upper > known ? `+${known} pts · jusqu’à ${upper}` : `+${known} ${known === 1 ? 'pt' : 'pts'}`}</strong>;
}

function freshness(observedAt: number, evaluatedAt: number) {
  const minutes = Math.floor((evaluatedAt - observedAt) / 60_000);
  if (minutes < 0) return '';
  if (minutes < 60) return `${minutes} min avant l’évaluation`;
  return `${Math.floor(minutes / 60)} h avant l’évaluation`;
}

function fieldSummary(assessment: Assessment | null, weather: Weather | null) {
  const positive = assessment?.facts.filter(({ polarity }) => polarity === 'present').map(({ code }) => facts[code]) ?? [];
  if (positive.length > 0) return positive.slice(0, 2).join(' · ');
  if (weather?.origin === 'simulated') return 'Météo simulée';
  return 'Éléments de terrain à consulter';
}

type RowProps = {
  item: Farm;
  planRow?: PlanRow;
  stale: boolean;
  changed: boolean;
  open: boolean;
  toggle: () => void;
  clock: number;
  busy: boolean;
  saveAccess: (access: Access) => void;
};

export function FarmRow({ item, planRow, stale, changed, open, toggle, clock, busy, saveAccess }: RowProps) {
  const { farm, assessment, weather, evaluation } = item;
  const { evidence, urgency, eligibility, reasons } = evaluation;
  const displayName = oliveName(farm.name);
  const accessReason = reasons.find(({ code }) => code === 'access_unconfirmed' || code === 'access_denied');
  const eligibilityDetail = accessReason ? accessLabels[farm.access] : reasons[0]?.text ?? fieldSummary(assessment, weather);
  const outcome = planRow?.outcome;
  const outcomeText = planRow?.reasons[0]?.text;
  const uncertain = urgency.upper > urgency.known;
  const rowId = `dr-farm-${farm.id}`;

  return <article className="dr-farm" data-farm-id={farm.id} data-changed={changed || undefined}>
    <div className="dr-farm-line dr-farm-grid">
      <div className="dr-farm-name">
        <span className="dr-farm-id" aria-hidden="true">{farm.id}</span>
        <div><h3>{displayName}</h3><p>{fieldSummary(assessment, weather)}</p>
          {evidence.assessmentStatus === 'stale' && <span className="dr-badge" data-tone="attention">Observation expirée</span>}</div>
      </div>
      <div className="dr-farm-urgency">
        <span className="dr-mobile-label">Urgence</span>
        <div className="dr-score-line"><span className="dr-badge" data-tone={urgency.level === 'high' ? 'urgent' : urgency.level === 'intermediate' ? 'attention' : 'neutral'}>{urgencyLabels[urgency.level]}</span>
          <strong>{urgency.known}/10{uncertain ? ' connus' : ''}</strong></div>
        {uncertain && <p>Plage possible {urgency.known}–{urgency.upper}</p>}
      </div>
      <div className="dr-farm-eligibility">
        <span className="dr-mobile-label">Admissibilité</span>
        <span className="dr-badge" data-tone={eligibility === 'ineligible' ? 'blocked' : eligibility === 'review' ? 'attention' : 'neutral'}>{eligibilityLabels[eligibility]}</span>
        <p>{eligibilityDetail}</p>
      </div>
      <div className="dr-farm-cost"><span className="dr-mobile-label">Coût</span><strong>{money(farm.costMillimes)}</strong></div>
      <div className="dr-farm-result">
        <div><span className="dr-mobile-label">{stale ? 'Dernier résultat du plan' : 'Résultat du plan'}</span>
          <span className="dr-badge" data-tone={outcome === 'selected' ? 'success' : outcome === 'ineligible' ? 'blocked' : 'neutral'}>{outcome ? outcomeLabels[outcome] : 'En attente'}</span>
          <p>{outcomeText ?? 'Générez un plan pour connaître le résultat.'}</p>
        </div>
        <button type="button" className="dr-icon-button" aria-label={`Voir les preuves · ${displayName}`} aria-expanded={open}
          aria-controls={rowId} onClick={toggle}>
          <svg viewBox="0 0 20 20" width="17" height="17" fill="none" aria-hidden="true"><path d="m5 8 5 5 5-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      </div>
    </div>

    <section id={rowId} className="dr-evidence" hidden={!open} aria-labelledby={`${rowId}-title`} tabIndex={-1}>
      <h4 id={`${rowId}-title`}>Éléments de priorité · {displayName}</h4>
      <div className="dr-evidence-grid">
        <div><h5>Profil de l’exploitation</h5><Points component={urgency.components.profile} /><p>{irrigation[farm.irrigationAccess]} · profil fictif</p></div>
        <div>
          <h5>Terrain</h5><Points component={urgency.components.field} />
          <p>{statusOfObservation[evidence.assessmentStatus]}{evidence.observedAt != null && ` · ${time(evidence.observedAt)}`}</p>
          {evidence.observedAt != null && <p>{freshness(evidence.observedAt, clock)}</p>}
          {assessment && <>
            <p>{sourceLabel(assessment)}{assessment.version != null && ` · version ${assessment.version}`}</p>
            {assessment.affectedExtent && <p>Étendue · {assessment.affectedExtent}</p>}
            {assessment.text && <blockquote dir="auto">{assessment.text}</blockquote>}
            {assessment.reviewState === 'explicit_no_signal' && <p>Aucun signe actif confirmé.</p>}
            {assessment.facts.length > 0 && <ul>{assessment.facts.map((fact) => <li key={fact.code}><b>{facts[fact.code]}</b> · {polarities[fact.polarity]} · {provenance[fact.provenance]}</li>)}</ul>}
          </>}
        </div>
        <div><h5>{weather?.origin === 'simulated' ? 'Météo simulée' : 'Prévision'}</h5><Points component={urgency.components.heat} />
          <p>{statusOfWeather[evidence.weatherStatus]}</p>
          {weather && <><p>Maximum {weather.maxCelsius} °C · {weather.sourceRef}</p><p>{time(weather.validFrom)} → {time(weather.validUntil)}</p></>}
          {weather?.retrievedAt != null && <p>Relevée le {time(weather.retrievedAt)}</p>}
        </div>
      </div>
      {evaluation.materialMissing.length > 0 && <div className="dr-evidence-notice"><strong>Informations à vérifier</strong>
        <ul>{evaluation.materialMissing.map(({ code, text }) => <li key={code}>{text}</li>)}</ul></div>}
      {planRow && planRow.reasons.length > 0 && <div className="dr-evidence-notice"><strong>{stale ? 'Explication du dernier plan' : 'Explication du plan'}</strong>
        <ul>{planRow.reasons.map(({ code, text }) => <li key={`${code}-${text}`}>{text}</li>)}</ul></div>}
      <form className="dr-access" onSubmit={(event) => { event.preventDefault(); saveAccess(new FormData(event.currentTarget).get('access') as Access); }}>
        <div><h5>Vérification de l’accès</h5><p>{accessLabels[farm.access]}</p></div>
        <label htmlFor={`${rowId}-access`}>État de l’accès</label>
        <select key={farm.access} id={`${rowId}-access`} name="access" defaultValue={farm.access} disabled={busy}>
          {Object.entries(accessLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
        </select>
        <button type="submit" className="dr-button dr-secondary" disabled={busy}>Enregistrer l’accès</button>
      </form>
    </section>
  </article>;
}
