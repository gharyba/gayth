import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { factCodes, polarities, reviewStates, type ConfirmedFact, type ReviewState } from '../domain/types.ts';
import { parseExtraction, UngroundedEvidenceError } from './extraction.ts';
import { GEMINI_MODEL, type extractWithGemini } from './gemini.ts';
import { bumpRevision, FoundationError, getRound, withRequest } from './state.ts';

const extractionContract = 'E01';
const storableText = z.string().refine((value) => value.isWellFormed() && !value.includes('\0'));
const identifier = storableText.min(1).max(128).refine((value) => value.trim() === value);
const epochMillis = z.number().int().nonnegative();
export const draftInput = z.strictObject({
  farmId: identifier,
  text: storableText.max(3_000).refine((value) => value.trim().length > 0 && [...value].length <= 1_500),
});
const assessmentInput = z.strictObject({
  draftId: identifier,
  observedAt: epochMillis.nullable(),
  affectedExtent: storableText.trim().max(200).nullable().optional(),
  facts: z.array(z.strictObject({ code: z.enum(factCodes), polarity: z.enum(polarities) })).max(factCodes.length),
  reviewState: z.enum(reviewStates),
  supersedesReportId: identifier.optional(),
  requestId: identifier,
});
const retractionInput = z.strictObject({ reportId: identifier, requestId: identifier });

type Extraction = ReturnType<typeof parseExtraction>;
type MissingCode = Extraction['missing'][number];
type DraftSource =
  | { kind: 'gemini'; result: Awaited<ReturnType<typeof extractWithGemini>>; attemptedAt: number }
  | { kind: 'structured_fixture'; extraction: unknown };

type DraftEvidence = {
  origin: 'manual' | 'ai_live' | 'ai_saved' | 'structured_fixture';
  status: 'manual' | 'ready' | 'failed';
  attemptedAt: number | null;
  provider: 'gemini' | null;
  model: typeof GEMINI_MODEL | null;
  contractVersion: typeof extractionContract | null;
  extraction: Extraction | null;
  errorCode: string | null;
};

const manualEvidence: DraftEvidence = {
  origin: 'manual',
  status: 'manual',
  attemptedAt: null,
  provider: null,
  model: null,
  contractVersion: null,
  extraction: null,
  errorCode: null,
};

const geminiFailureCodes = new Set([
  'authentication_failed', 'quota_exhausted', 'rate_limited', 'unsupported_structured_output',
  'service_unavailable', 'http_error', 'missing_gemini_api_key', 'missing_or_unapproved_gemini_model',
  'invalid_report', 'empty_response', 'invalid_provider_response', 'provider_refusal',
  'truncated_response', 'unexpected_finish_reason', 'unverified_response_model', 'invalid_json',
  'ungrounded_evidence', 'invalid_e01_extraction', 'timeout_8s', 'network_error',
]);

function validate<Schema extends z.ZodType>(schema: Schema, value: unknown, code: string): z.output<Schema> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new FoundationError(400, code);
  return parsed.data;
}

function evidenceFor(text: string, source?: DraftSource): DraftEvidence {
  if (!source) return manualEvidence;
  if (source.kind === 'structured_fixture') {
    try {
      return {
        ...manualEvidence,
        origin: 'structured_fixture',
        status: 'ready',
        contractVersion: extractionContract,
        extraction: parseExtraction(source.extraction, text),
      };
    } catch {
      throw new FoundationError(400, 'invalid_structured_fixture');
    }
  }

  const { result } = source;
  const failed = {
    ...manualEvidence,
    status: 'failed',
    attemptedAt: result.requestAttempted ? validate(epochMillis, source.attemptedAt, 'invalid_attempt_time') : null,
    provider: 'gemini',
    model: result.requestedModel === GEMINI_MODEL ? GEMINI_MODEL : null,
    contractVersion: extractionContract,
  } as const;
  if (!result.ok) {
    return { ...failed, errorCode: geminiFailureCodes.has(result.error) ? result.error : 'provider_error' };
  }
  if (!result.requestAttempted || result.requestedModel !== GEMINI_MODEL || result.returnedModel !== GEMINI_MODEL
    || result.httpStatus === undefined || result.httpStatus < 200 || result.httpStatus >= 300) {
    return { ...failed, errorCode: 'unverified_provider_result' };
  }

  try {
    return { ...failed, origin: 'ai_live', status: 'ready', extraction: parseExtraction(result.extraction, text) };
  } catch (error) {
    const errorCode = error instanceof UngroundedEvidenceError ? 'ungrounded_evidence' : 'invalid_e01_extraction';
    return { ...failed, errorCode };
  }
}

type AssessmentRow = {
  id: string;
  farm_id: string;
  draft_id: string | null;
  version: number;
  text: string;
  retracted: number;
};

type DraftRow = { farm_id: string; text: string; text_hash: string; extraction_json: string | null };

function textHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function latestForFarm(db: DatabaseSync, farmId: string): AssessmentRow | undefined {
  return db.prepare(`
    SELECT id, farm_id, draft_id, version, text, retracted
    FROM assessments WHERE farm_id = ? ORDER BY version DESC LIMIT 1
  `).get(farmId) as AssessmentRow | undefined;
}

function missingFields(observedAt: number | null, affectedExtent: string | null, facts: ConfirmedFact[]): MissingCode[] {
  const missing: MissingCode[] = [];
  if (observedAt === null) missing.push('observed_at');
  if (affectedExtent === null) missing.push('affected_extent');
  if (!facts.some(({ code, polarity }) => polarity !== 'unclear' && (code === 'irrigation_interrupted' || code === 'low_water_supply'))) {
    missing.push('irrigation_status');
  }
  return missing;
}

type AssessmentToSave = {
  farmId: string;
  draftId: string | null;
  text: string;
  submittedAt: number;
  observedAt: number | null;
  affectedExtent: string | null;
  reviewState: ReviewState;
  facts: ConfirmedFact[];
  retracted: boolean;
};

function saveAssessment(db: DatabaseSync, previous: AssessmentRow | undefined, assessment: AssessmentToSave) {
  const reportId = randomUUID();
  const version = (previous?.version ?? 0) + 1;
  const { farmId, draftId, text, submittedAt, observedAt, affectedExtent, reviewState, facts, retracted } = assessment;
  const missing = missingFields(observedAt, affectedExtent, facts);
  db.prepare(`
    INSERT INTO assessments (
      id, farm_id, draft_id, supersedes_id, version, text, submitted_at, observed_at,
      affected_extent, review_state, facts_json, missing_json, retracted
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(reportId, farmId, draftId, previous?.id ?? null, version, text, submittedAt, observedAt,
    affectedExtent, reviewState, JSON.stringify(facts), JSON.stringify(missing), Number(retracted));

  return {
    reportId,
    version,
    revision: bumpRevision(db),
    receipt: { farmId, submittedAt, observedAt, reviewState, facts, missing, retracted },
  };
}

export function createReports(db: DatabaseSync, now: () => number) {
  function draftContext(input: z.input<typeof draftInput>) {
    const { farmId, text } = validate(draftInput, input, 'invalid_draft');
    const farm = db.prepare('SELECT id FROM farms WHERE id = ? AND scenario_id = ?').get(farmId, getRound(db).scenarioId);
    if (!farm) throw new FoundationError(404, 'unknown_farm');
    return { farmId, text, supersedesReportId: latestForFarm(db, farmId)?.id };
  }

  function recordedAnalysis(text: string): DraftEvidence | null {
    const candidates = db.prepare(`
      SELECT attempted_at, extraction_json FROM drafts
      WHERE text_hash = ? AND text = ? AND origin = 'ai_live' AND provider = 'gemini'
        AND model = ? AND contract_version = ? AND attempted_at IS NOT NULL AND error_code IS NULL
        AND extraction_json IS NOT NULL
      ORDER BY attempted_at DESC, id DESC
    `).iterate(textHash(text), text, GEMINI_MODEL, extractionContract);
    for (const candidate of candidates) {
      if (typeof candidate.attempted_at !== 'number' || !epochMillis.safeParse(candidate.attempted_at).success) continue;
      try {
        return {
          origin: 'ai_saved', status: 'ready', attemptedAt: candidate.attempted_at,
          provider: 'gemini', model: GEMINI_MODEL, contractVersion: extractionContract, errorCode: null,
          extraction: parseExtraction(JSON.parse(String(candidate.extraction_json)), text),
        };
      } catch {
        // A stored row must still pass the current extraction and evidence checks.
      }
    }
    return null;
  }

  function saveDraft({ farmId, text, supersedesReportId }: ReturnType<typeof draftContext>, evidence: DraftEvidence) {
    const draftId = randomUUID();
    const hash = textHash(text);
    db.prepare(`
      INSERT INTO drafts (id, farm_id, text, text_hash, attempted_at, provider, model, contract_version, extraction_json, error_code, origin)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(draftId, farmId, text, hash, evidence.attemptedAt, evidence.provider, evidence.model,
      evidence.contractVersion, evidence.extraction ? JSON.stringify(evidence.extraction) : null, evidence.errorCode, evidence.origin);

    return { draftId, farmId, text, textHash: hash, supersedesReportId, ...evidence };
  }

  function createDraft(input: z.input<typeof draftInput>, source?: DraftSource) {
    const context = draftContext(input);
    return saveDraft(context, evidenceFor(context.text, source));
  }

  function createSavedDraft(input: z.input<typeof draftInput>) {
    const context = draftContext(input);
    const saved = recordedAnalysis(context.text);
    if (!saved) throw new FoundationError(404, 'saved_analysis_unavailable');
    return saveDraft(context, saved);
  }

  function submitAssessment(input: z.input<typeof assessmentInput>) {
    const request = validate(assessmentInput, input, 'invalid_assessment');
    const { draftId, observedAt, affectedExtent, facts, reviewState, supersedesReportId, requestId } = request;
    return withRequest(db, 'assessment.submit', requestId, request, () => {
      const submittedAt = now();
      if (observedAt !== null && observedAt > submittedAt) throw new FoundationError(400, 'future_observation');
      if (facts.length !== new Set(facts.map(({ code }) => code)).size) throw new FoundationError(400, 'duplicate_fact');
      if ((reviewState === 'confirmed_signals' && !facts.some(({ polarity }) => polarity === 'present'))
        || (reviewState === 'explicit_no_signal' && facts.some(({ polarity }) => polarity !== 'absent'))) {
        throw new FoundationError(400, 'inconsistent_review_state');
      }

      const { scenarioId } = getRound(db);
      const draft = db.prepare(`
        SELECT d.farm_id, d.text, d.text_hash, d.extraction_json FROM drafts d
        JOIN farms f ON f.id = d.farm_id WHERE d.id = ? AND f.scenario_id = ?
      `).get(draftId, scenarioId) as DraftRow | undefined;
      if (!draft) throw new FoundationError(404, 'unknown_draft');
      if (draft.text_hash !== textHash(draft.text)) throw new Error('Stored report text hash mismatch');
      const previous = latestForFarm(db, draft.farm_id);
      if (supersedesReportId !== undefined && supersedesReportId !== previous?.id) {
        const superseded = db.prepare(`
          SELECT 1 FROM assessments a JOIN farms f ON f.id = a.farm_id
          WHERE a.id = ? AND f.scenario_id = ?
        `).get(supersedesReportId, scenarioId);
        if (!superseded) throw new FoundationError(404, 'unknown_assessment');
        throw new FoundationError(409, 'stale_assessment');
      }
      if (db.prepare('SELECT 1 FROM assessments WHERE draft_id = ? LIMIT 1').get(draftId)) {
        throw new FoundationError(409, 'draft_already_submitted');
      }

      const extraction = draft.extraction_json ? parseExtraction(JSON.parse(draft.extraction_json), draft.text) : null;
      const suggestions = new Map(extraction?.facts.map(({ code, polarity }) => [code, polarity]));
      const confirmedFacts: ConfirmedFact[] = facts.map(({ code, polarity }) => {
        const suggestion = suggestions.get(code);
        const provenance = suggestion === undefined ? 'added' : suggestion === polarity ? 'accepted' : 'edited';
        return { code, polarity, provenance };
      });
      return saveAssessment(db, previous, {
        farmId: draft.farm_id, draftId, text: draft.text, submittedAt, observedAt, affectedExtent: affectedExtent || null,
        reviewState, facts: confirmedFacts, retracted: false,
      });
    });
  }

  function retractAssessment(input: z.input<typeof retractionInput>) {
    const request = validate(retractionInput, input, 'invalid_retraction');
    return withRequest(db, 'assessment.retract', request.requestId, request, () => {
      const target = db.prepare(`
        SELECT a.id, a.farm_id, a.draft_id, a.version, a.text, a.retracted
        FROM assessments a JOIN farms f ON f.id = a.farm_id WHERE a.id = ? AND f.scenario_id = ?
      `).get(request.reportId, getRound(db).scenarioId) as AssessmentRow | undefined;
      if (!target) throw new FoundationError(404, 'unknown_assessment');
      if (target.retracted || target.id !== latestForFarm(db, target.farm_id)?.id) {
        throw new FoundationError(409, 'stale_assessment');
      }

      return saveAssessment(db, target, {
        farmId: target.farm_id, draftId: target.draft_id, text: target.text, submittedAt: now(), observedAt: null,
        affectedExtent: null, reviewState: 'unresolved', facts: [], retracted: true,
      });
    });
  }

  return { createDraft, createSavedDraft, draftContext, hasSavedAnalysis: (text: string) => recordedAnalysis(text) !== null,
    submitAssessment, retractAssessment };
}
