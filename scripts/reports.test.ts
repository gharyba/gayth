import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { createReports } from '../src/server/reports.ts';
import { openDatabase } from '../src/server/db.ts';
import { parseExtraction } from '../src/server/extraction.ts';
import { getRound } from '../src/server/state.ts';
import type { FactCode, Polarity } from '../src/domain/types.ts';

const now = Date.parse('2026-11-29T08:00:00Z');
const reportText = 'L’irrigation est coupée aujourd’hui. Le sol est sec.';
const extraction = {
  language: 'fr',
  facts: [
    { category: 'resource_issue', code: 'irrigation_interrupted', polarity: 'present', certainty: 'explicit', quote: 'L’irrigation est coupée' },
    { category: 'observation', code: 'dry_soil', polarity: 'present', certainty: 'explicit', quote: 'Le sol est sec.' },
  ],
  missing: ['observed_at', 'affected_extent'],
  reviewFlags: [],
};

function openReports(t: TestContext) {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const reports = createReports(db, () => now);
  return { db, reports };
}

function positive(code: FactCode): { code: FactCode; polarity: Polarity } {
  return { code, polarity: 'present' };
}

test('drafts preserve exact text and cannot change the active assessment or planning revision', (t) => {
  const { db, reports } = openReports(t);
  const revision = getRound(db).revision;
  const count = db.prepare('SELECT COUNT(*) AS count FROM assessments').get()?.count;
  const text = reportText.normalize('NFD');
  const draft = reports.createDraft({ farmId: 'A', text }, { kind: 'structured_fixture', extraction });

  assert.equal(draft.origin, 'structured_fixture');
  assert.equal(draft.status, 'ready');
  assert.equal(draft.provider, null);
  assert.equal(draft.model, null);
  assert.equal(draft.attemptedAt, null);
  assert.deepEqual(draft.extraction, extraction);
  const saved = db.prepare('SELECT text, text_hash, origin, extraction_json FROM drafts WHERE id = ?').get(draft.draftId);
  assert.equal(saved?.text, text);
  assert.equal(saved?.text_hash, createHash('sha256').update(text).digest('hex'));
  assert.equal(saved?.origin, 'structured_fixture');
  assert.deepEqual(JSON.parse(String(saved?.extraction_json)), extraction);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM assessments').get()?.count, count);
  assert.equal(getRound(db).revision, revision);
});

test('drafts reject source text SQLite cannot store and validate exactly', (t) => {
  const { db, reports } = openReports(t);

  assert.throws(() => reports.createDraft({ farmId: 'A', text: 'Le sol est sec.\ud800' }), { status: 400 });
  assert.throws(() => reports.createDraft({ farmId: 'A', text: '\0Le sol est sec.' }), { status: 400 });
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM drafts').get()?.count, 0);
});

test('Arabic-script and Arabizi extraction fixtures remain offline evidence', (t) => {
  const { reports } = openReports(t);
  for (const [text, quote] of [['الماء تقصّ اليوم', 'الماء تقصّ'], ['El ma t9ass el youm.', 'El ma t9ass']]) {
    const draft = reports.createDraft({ farmId: 'A', text }, {
      kind: 'structured_fixture', extraction: {
        language: 'tn_ar', facts: [{ ...extraction.facts[0], quote }], missing: extraction.missing, reviewFlags: [],
      },
    });
    assert.equal(draft.origin, 'structured_fixture');
    assert.equal(draft.provider, null);
    assert.equal(draft.extraction?.facts[0].quote, quote);
  }
});

test('malformed or ungrounded extraction cannot be persisted as live, saved or fixture evidence', (t) => {
  const { db, reports } = openReports(t);
  const foreignEvidence = { ...extraction, facts: [{ ...extraction.facts[0], quote: 'citation inventée' }] };
  assert.throws(() => reports.createDraft(
    { farmId: 'A', text: reportText }, { kind: 'structured_fixture', extraction: foreignEvidence },
  ), { status: 400 });

  const rejected = reports.createDraft({ farmId: 'A', text: reportText }, {
    kind: 'gemini',
    attemptedAt: now,
    result: {
      ok: true,
      requestedModel: 'gemini-4-hydrogen',
      returnedModel: 'gemini-4-hydrogen',
      requestAttempted: true,
      httpStatus: 200,
      extraction: parseExtraction(foreignEvidence, 'citation inventée'),
    },
  });
  assert.equal(rejected.origin, 'manual');
  assert.equal(rejected.status, 'failed');
  assert.equal(rejected.errorCode, 'ungrounded_evidence');
  assert.equal(rejected.extraction, null);
  assert.equal(db.prepare('SELECT extraction_json FROM drafts WHERE id = ?').get(rejected.draftId)?.extraction_json, null);
});

test('Gemini failure preserves the source text and exposes a safe manual entry status', (t) => {
  const { db, reports } = openReports(t);
  const result = reports.createDraft({ farmId: 'A', text: reportText }, {
    kind: 'gemini',
    attemptedAt: now - 8_000,
    result: { ok: false, requestedModel: 'gemini-4-hydrogen', requestAttempted: true, error: 'timeout_8s' },
  });

  assert.equal(result.origin, 'manual');
  assert.equal(result.extraction, null);
  assert.equal(result.status, 'failed');
  assert.equal(result.attemptedAt, now - 8_000);
  assert.equal(result.errorCode, 'timeout_8s');
  assert.equal(db.prepare('SELECT text FROM drafts WHERE id = ?').get(result.draftId)?.text, reportText);

  const unexpected = reports.createDraft({ farmId: 'A', text: reportText }, {
    kind: 'gemini',
    attemptedAt: now,
    result: { ok: false, requestedModel: 'gemini-4-hydrogen', requestAttempted: true, error: 'raw provider error' },
  });
  assert.equal(unexpected.errorCode, 'provider_error');
  assert.equal(db.prepare('SELECT error_code FROM drafts WHERE id = ?').get(unexpected.draftId)?.error_code, 'provider_error');
});

test('submission stores the bound text and derives accepted, edited and added facts independently of AI evidence', (t) => {
  const { db, reports } = openReports(t);
  const draft = reports.createDraft({ farmId: 'A', text: reportText }, { kind: 'structured_fixture', extraction });
  const revision = getRound(db).revision;
  const result = reports.submitAssessment({
    draftId: draft.draftId,
    observedAt: now,
    affectedExtent: 'Deux rangées',
    facts: [{ code: 'irrigation_interrupted', polarity: 'absent' }, positive('dry_soil'), positive('wilting')],
    reviewState: 'confirmed_signals',
    requestId: 'correction',
  });

  assert.equal(result.revision, revision + 1);
  assert.equal(result.version, 2);
  assert.deepEqual(result.receipt.facts, [
    { code: 'irrigation_interrupted', polarity: 'absent', provenance: 'edited' },
    { code: 'dry_soil', polarity: 'present', provenance: 'accepted' },
    { code: 'wilting', polarity: 'present', provenance: 'added' },
  ]);
  assert.deepEqual(result.receipt.missing, []);
  const saved = db.prepare('SELECT * FROM assessments WHERE id = ?').get(result.reportId);
  assert.equal(saved?.draft_id, draft.draftId);
  assert.equal(saved?.supersedes_id, 'seed-assessment-A');
  assert.equal(saved?.text, reportText);
  assert.equal(saved?.affected_extent, 'Deux rangées');
  assert.deepEqual(JSON.parse(String(saved?.facts_json)), result.receipt.facts);
  assert.equal(JSON.parse(String(db.prepare('SELECT extraction_json FROM drafts WHERE id = ?').get(draft.draftId)?.extraction_json)).facts[0].polarity, 'present');
});

test('submission rejects future times, repeated codes, forged provenance and mismatched review state', (t) => {
  const { db, reports } = openReports(t);
  const draft = reports.createDraft({ farmId: 'A', text: reportText });
  const base = { draftId: draft.draftId, observedAt: now, facts: [positive('dry_soil')], reviewState: 'confirmed_signals' as const, requestId: 'validation' };
  const revision = getRound(db).revision;

  assert.throws(() => reports.submitAssessment({ ...base, observedAt: now + 1 }), { status: 400 });
  assert.throws(() => reports.submitAssessment({ ...base, facts: [positive('dry_soil'), { code: 'dry_soil', polarity: 'absent' }] }), { status: 400 });
  const forged = { ...positive('dry_soil'), provenance: 'accepted' };
  assert.throws(() => reports.submitAssessment({ ...base, facts: [forged] }), { status: 400 });
  assert.throws(() => reports.submitAssessment({ ...base, reviewState: 'explicit_no_signal' }), { status: 400 });
  assert.throws(() => reports.submitAssessment({ ...base, supersedesReportId: 'unknown-report' }), { status: 404 });
  assert.throws(() => reports.submitAssessment({ ...base, supersedesReportId: 'seed-assessment-B' }), { status: 409 });
  assert.equal(getRound(db).revision, revision);
});

test('incomplete current reports supersede older positive reports and identical retries are idempotent', (t) => {
  const { db, reports } = openReports(t);
  const draft = reports.createDraft({ farmId: 'A', text: 'Le sol semble sec.' });
  const request = { draftId: draft.draftId, observedAt: null, facts: [{ code: 'dry_soil', polarity: 'unclear' } as const], reviewState: 'unresolved' as const, supersedesReportId: 'seed-assessment-A', requestId: 'incomplete' };
  const revision = getRound(db).revision;
  const result = reports.submitAssessment(request);

  assert.equal(result.receipt.observedAt, null);
  assert.deepEqual(result.receipt.missing, ['observed_at', 'affected_extent', 'irrigation_status']);
  assert.deepEqual(reports.submitAssessment(request), result);
  assert.throws(() => reports.submitAssessment({ ...request, observedAt: now }), { status: 409 });
  assert.throws(() => reports.submitAssessment({ ...request, requestId: 'stale-edit' }), { status: 409 });
  assert.equal(getRound(db).revision, revision + 1);
  assert.equal(db.prepare('SELECT id FROM assessments WHERE farm_id = ? ORDER BY version DESC LIMIT 1').get('A')?.id, result.reportId);
});

test('an already submitted draft cannot replace a newer assessment under another request ID', (t) => {
  const { db, reports } = openReports(t);
  const first = reports.createDraft({ farmId: 'A', text: 'Le sol est sec.' });
  const request = {
    draftId: first.draftId, observedAt: now, facts: [positive('dry_soil')],
    reviewState: 'confirmed_signals' as const, requestId: 'first-report',
  };
  const submitted = reports.submitAssessment(request);
  const second = reports.createDraft({ farmId: 'A', text: 'Le sol est humide.' });
  const newer = reports.submitAssessment({ ...request, draftId: second.draftId, requestId: 'newer-report',
    facts: [], reviewState: 'explicit_no_signal', supersedesReportId: submitted.reportId });

  assert.deepEqual(reports.submitAssessment(request), submitted);
  assert.throws(() => reports.submitAssessment({ ...request, requestId: 'late-first-report' }), {
    status: 409, code: 'draft_already_submitted',
  });
  assert.equal(getRound(db).revision, newer.revision);
  assert.equal(db.prepare('SELECT id FROM assessments WHERE farm_id = ? ORDER BY version DESC LIMIT 1').get('A')?.id, newer.reportId);
});

test('drafts and assessments for another scenario cannot revise the canonical round', (t) => {
  const { db, reports } = openReports(t);
  db.prepare('INSERT INTO farms VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('foreign-farm', 'other-scenario', 'Autre exploitation', 1, 'confirmed', 'reliable', 10_000);
  db.prepare(`INSERT INTO drafts (id, farm_id, text, text_hash, origin) VALUES (?, ?, ?, ?, 'manual')`)
    .run('foreign-draft', 'foreign-farm', reportText, createHash('sha256').update(reportText).digest('hex'));
  db.prepare(`INSERT INTO assessments (id, farm_id, version, text, submitted_at, observed_at,
    review_state, facts_json, missing_json, retracted) VALUES (?, ?, 1, ?, ?, ?, 'explicit_no_signal', '[]', '[]', 0)`)
    .run('foreign-report', 'foreign-farm', reportText, now, now);
  assert.throws(() => reports.submitAssessment({
    draftId: 'foreign-draft', observedAt: now, facts: [], reviewState: 'explicit_no_signal', requestId: 'foreign-submit',
  }), { status: 404 });
  assert.throws(() => reports.retractAssessment({ reportId: 'foreign-report', requestId: 'foreign-retraction' }), { status: 404 });
  assert.equal(getRound(db).revision, 0);
});

test('retraction preserves historical evidence, becomes the current version and rejects stale operations', (t) => {
  const { db, reports } = openReports(t);
  const revision = getRound(db).revision;
  const request = { reportId: 'seed-assessment-A', requestId: 'retract' };
  const result = reports.retractAssessment(request);

  assert.equal(result.version, 2);
  assert.equal(result.revision, revision + 1);
  assert.equal(result.receipt.retracted, true);
  assert.equal(result.receipt.observedAt, null);
  assert.deepEqual(result.receipt.facts, []);
  assert.deepEqual(reports.retractAssessment(request), result);
  assert.throws(() => reports.retractAssessment({ ...request, requestId: 'stale-retraction' }), { status: 409 });
  assert.equal(db.prepare('SELECT id FROM assessments WHERE farm_id = ? ORDER BY version DESC LIMIT 1').get('A')?.id, result.reportId);
  assert.equal(db.prepare('SELECT supersedes_id FROM assessments WHERE id = ?').get(result.reportId)?.supersedes_id, request.reportId);
  assert.equal(db.prepare('SELECT retracted FROM assessments WHERE id = ?').get(request.reportId)?.retracted, 0);
  assert.equal(getRound(db).revision, revision + 1);
});
