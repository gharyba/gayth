import { z } from 'zod';
import { openDatabase } from './db.ts';
import { extractWithGemini } from './gemini.ts';
import { errorResponse, readRequest, reply } from './local-http.ts';
import { createReports, draftInput } from './reports.ts';
import { FoundationError, getRound } from './state.ts';

const analyzeInput = draftInput.extend({ mode: z.enum(['manual', 'saved']).optional() });

const openLocalDatabase = () => openDatabase(process.env.GHAYTH_DB_PATH || undefined);
type Dependencies = {
  open?: typeof openLocalDatabase;
  interpret?: typeof extractWithGemini;
  wallNow?: () => number;
};

export function createReportHandlers({ open = openLocalDatabase, interpret = extractWithGemini, wallNow = Date.now }: Dependencies = {}) {
  const recentAttempts: number[] = [];
  let inFlight = 0;

  function withReports<T>(operation: (reports: ReturnType<typeof createReports>) => T): T {
    const db = open();
    try {
      return operation(createReports(db, () => getRound(db).fixtureNowMs ?? wallNow()));
    } finally {
      db.close();
    }
  }

  async function analyze(request: Request) {
    try {
      const parsed = analyzeInput.safeParse(await readRequest(request));
      if (!parsed.success) throw new FoundationError(400, 'invalid_draft');
      const { mode, ...input } = parsed.data;
      const initial = withReports((reports) => reports.draftContext(input));
      const attemptedAt = wallNow();
      let source: Parameters<ReturnType<typeof createReports>['createDraft']>[1];
      if (mode === undefined) {
        while (recentAttempts.length && recentAttempts[0] <= attemptedAt - 60_000) recentAttempts.shift();
        if (inFlight >= 2 || recentAttempts.length >= 6) {
          source = { kind: 'gemini', attemptedAt, result: {
            ok: false, requestedModel: null, requestAttempted: false, error: 'rate_limited',
          } };
        } else {
          inFlight++;
          recentAttempts.push(attemptedAt);
          try {
            source = { kind: 'gemini', attemptedAt, result: await interpret(input.text) };
          } catch {
            source = { kind: 'gemini', attemptedAt, result: {
              ok: false, requestedModel: null, requestAttempted: true, error: 'network_error',
            } };
          } finally {
            inFlight--;
          }
        }
      }

      return withReports((reports) => {
        const draft = mode === 'saved' ? reports.createSavedDraft(input) : reports.createDraft(input, source);
        const { text: _text, textHash: _hash, ...publicDraft } = draft;
        return reply({ ...publicDraft, supersedesReportId: initial.supersedesReportId,
          savedAvailable: reports.hasSavedAnalysis(input.text) });
      });
    } catch (error) {
      return errorResponse(error);
    }
  }

  async function submit(request: Request) {
    try {
      const input = await readRequest(request);
      return withReports((reports) => reply(reports.submitAssessment(input as Parameters<typeof reports.submitAssessment>[0])));
    } catch (error) {
      return errorResponse(error);
    }
  }

  return { analyze, submit };
}

export const reportHandlers = createReportHandlers();

export function loadReportContext() {
  const db = openLocalDatabase();
  try {
    const round = getRound(db);
    const farms = db.prepare('SELECT id, name FROM farms WHERE scenario_id = ? AND active = 1 ORDER BY id')
      .all(round.scenarioId).map(({ id, name }) => ({ id: String(id), name: String(name).replace(/^Ferme /, 'Oliveraie ') }));
    return { farms, scenarioNow: round.fixtureNowMs ?? Date.now(), simulated: round.fixtureNowMs !== null };
  } finally {
    db.close();
  }
}
