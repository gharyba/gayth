import type { FactCode, Polarity } from '../../src/domain/types.ts';

export const factLabels: Record<FactCode, string> = {
  irrigation_interrupted: 'Coupure d’irrigation',
  low_water_supply: 'Débit d’irrigation réduit',
  dry_soil: 'Sol sec',
  wilting: 'Feuilles flétries',
  leaf_yellowing: 'Jaunissement des feuilles',
  reported_heat: 'Forte chaleur signalée',
};

export const polarityLabels: Record<Polarity, string> = {
  present: 'Présent', absent: 'Absent', unclear: 'Incertain',
};

const tunisFormat = new Intl.DateTimeFormat('fr-TN', {
  timeZone: 'Africa/Tunis', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function tunisInputTime(instant: number) {
  const parts = Object.fromEntries(tunisFormat.formatToParts(instant).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function parseTunisInput(value: string): number | null {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return null;
  const assumed = Date.parse(`${value}:00Z`);
  if (!Number.isFinite(assumed)) return null;
  const zoneOffset = Date.parse(`${tunisInputTime(assumed)}:00Z`) - assumed;
  const instant = assumed - zoneOffset;
  return tunisInputTime(instant) === value ? instant : null;
}

export const displayTunisTime = (instant: number) => tunisFormat.format(instant);

export function analysisError(code: string | null) {
  switch (code) {
    case 'quota_exhausted':
    case 'rate_limited': return 'La limite de demandes d’analyse a été atteinte. Vous pouvez continuer en saisie manuelle.';
    case 'service_unavailable': return 'Le service d’analyse est momentanément indisponible.';
    case 'timeout_8s': return 'L’analyse a pris trop de temps. Vous pouvez réessayer ou continuer en saisie manuelle.';
    case 'provider_refusal': return 'Le service n’a pas pu interpréter cette observation.';
    case 'missing_gemini_api_key':
    case 'missing_or_unapproved_gemini_model':
    case 'authentication_failed': return 'Le service d’analyse n’est pas disponible sur cet appareil.';
    case 'network_error': return 'La connexion au service d’analyse a échoué.';
    case 'saved_analysis_unavailable': return 'Aucune analyse enregistrée ne correspond à ce texte.';
    case 'unknown_farm': return 'Cette exploitation n’est plus disponible. Choisissez une autre exploitation.';
    case 'invalid_draft': return 'Vérifiez l’exploitation et le texte de votre observation.';
    case 'invalid_json':
    case 'invalid_e01_extraction':
    case 'invalid_provider_response':
    case 'ungrounded_evidence': return 'La réponse de l’IA n’a pas pu être vérifiée. Vous pouvez relire et saisir les signaux vous-même.';
    default: return 'L’analyse n’a pas abouti. Votre observation est conservée.';
  }
}
