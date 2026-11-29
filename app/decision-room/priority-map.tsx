import { accessLabels, eligibilityLabels, money, oliveName, outcomeLabels, time, type Plan, type Room } from './presentation.ts';

const locations: Record<string, { left: string; top: string }> = {
  A: { left: '24%', top: '31%' },
  B: { left: '70%', top: '26%' },
  C: { left: '34%', top: '74%' },
  D: { left: '76%', top: '68%' },
};

const urgencyLabels = {
  high: 'Élevée', intermediate: 'Intermédiaire', lower: 'Faible', unknown: 'Données partielles',
};

const fieldFreshness = {
  fresh: 'Récente', stale: 'Expirée', missing: 'Absente', retracted: 'Retirée',
  missing_time: 'Date inconnue', future: 'Date invalide',
};

const forecastFreshness = {
  usable: 'Valide', stale: 'Expirée', missing: 'Absente', unusable: 'Inutilisable',
};

type Urgency = Room['farms'][number]['evaluation']['urgency'];

function urgencyTone(urgency: Urgency): keyof typeof urgencyLabels {
  if (urgency.level === 'high') return 'high';
  if (urgency.known < urgency.upper) return 'unknown';
  return urgency.level === 'none' ? 'lower' : urgency.level;
}

type PriorityMapProps = {
  farms: Room['farms'];
  plan: Plan | null;
  onSelect: (farmId: string) => void;
};

export function PriorityMap({ farms, plan, onSelect }: PriorityMapProps) {
  const entries = farms.map(({ farm, evaluation }) => {
    const { urgency } = evaluation;
    const score = `${urgency.known === urgency.upper ? urgency.known : `${urgency.known}–${urgency.upper}`} / 10`;
    const outcome = plan?.snapshot.rows.find(({ farmId }) => farmId === farm.id)?.outcome;
    const escalation = plan?.snapshot.escalations.find(({ farmId }) => farmId === farm.id);
    return { farm, evaluation, score, outcome, escalation, tone: urgencyTone(urgency), name: oliveName(farm.name) };
  });

  return <section className="dr-priority-map" aria-labelledby="dr-priority-map-title" data-testid="priority-map">
    <div className="dr-map-heading">
      <div>
        <h3 id="dr-priority-map-title">Cartographie des priorités</h3>
        <p>Positions fictives, hors échelle. Chaque halo représente la priorité d’une exploitation.</p>
      </div>
      {plan && <span className="dr-badge" data-tone={plan.status === 'stale' ? 'attention' : 'neutral'}>
        V{plan.version}{plan.status === 'stale' ? ' · À recalculer' : ''}
      </span>}
    </div>

    <div className="dr-map-frame">
      <svg className="dr-map-schematic" viewBox="0 0 600 275" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <pattern id="dr-map-orchard" width="24" height="24" patternUnits="userSpaceOnUse">
            <circle cx="6" cy="6" r="1.4" fill="var(--brand-olive)" opacity=".30" />
          </pattern>
        </defs>
        <path d="M0 0H600V275H0Z" fill="var(--chalk)" />
        <path d="M0 22C118 1 153 12 215 55c50 34 70 41 153 37 71-4 126-38 232-15v50c-120-24-172 10-258 17-74 6-122-18-165-47C115 55 76 58 0 75Z" fill="#e7eadd" />
        <path d="M0 199c105 14 133-36 224-36 86 0 123 47 204 45 70-1 109-31 172-29v96H0Z" fill="#e9ecdf" />
        <path d="M0 0H600V275H0Z" fill="url(#dr-map-orchard)" />
      </svg>
      {entries.map(({ farm, name, evaluation, score, tone }) => <button
        key={farm.id}
        type="button"
        className="dr-map-marker"
        style={locations[farm.id] ?? { left: '50%', top: '50%' }}
        data-testid={`priority-marker-${farm.id}`}
        data-urgency={evaluation.urgency.level}
        data-tone={tone}
        aria-label={`${name}, ${score}, ${urgencyLabels[tone]}. Voir les preuves`}
        aria-controls={`dr-farm-${farm.id}`}
        onClick={() => onSelect(farm.id)}>
        <strong>{farm.id}</strong><span>{score}</span>
      </button>)}
    </div>

    <ul className="dr-map-legend" aria-label="Légende des priorités">
      <li data-tone="high">Élevée · 8–10</li>
      <li data-tone="intermediate">Intermédiaire · 5–7</li>
      <li data-tone="lower">Faible · 0–4</li>
      <li data-tone="unknown">Données partielles</li>
    </ul>

    <ul className="dr-map-farms" aria-label="Priorités par exploitation">
      {entries.map(({ farm, evaluation, score, outcome, escalation, tone, name }) => {
        const { evidence } = evaluation;
        return <li key={farm.id} className="dr-map-farm" data-testid={`priority-farm-${farm.id}`}>
          <header>
            <strong>{name}</strong>
            <span className="dr-map-tag" data-tone={tone}>{urgencyLabels[tone]}</span>
          </header>
          <dl>
            <div><dt>Indice</dt><dd data-testid={`priority-score-${farm.id}`}>{score}</dd></div>
            <div><dt>Coût</dt><dd data-testid={`priority-cost-${farm.id}`}>{money(evaluation.costMillimes)}</dd></div>
            <div><dt>Admissibilité</dt><dd data-testid={`priority-eligibility-${farm.id}`}>{eligibilityLabels[evaluation.eligibility]}</dd>
              {farm.access !== 'confirmed' && (!escalation || plan?.status === 'stale') && <dd>{accessLabels[farm.access]}</dd>}
            </div>
            <div><dt>{plan?.status === 'stale' ? 'Dernier plan' : 'Intervention'}</dt>
              <dd data-testid={`priority-outcome-${farm.id}`}>{outcome ? outcomeLabels[outcome] : 'En attente'}</dd></div>
            <div className="dr-map-freshness"><dt>Terrain et prévision</dt>
              <dd data-testid={`priority-freshness-${farm.id}`}>{fieldFreshness[evidence.assessmentStatus]}{evidence.assessmentStatus === 'fresh' && evidence.observedAt !== null ? ` (${time(evidence.observedAt)})` : ''} · {forecastFreshness[evidence.weatherStatus]}</dd></div>
          </dl>
          {escalation && <p className="dr-map-escalation" data-testid={`priority-escalation-${farm.id}`}>
            <strong>{escalation.kind === 'high' ? 'Suivi responsable' : 'Priorité à vérifier'}{plan?.status === 'stale' ? ' · dernier plan' : ''}</strong> · {escalation.reason.text}
          </p>}
        </li>;
      })}
    </ul>
  </section>;
}
