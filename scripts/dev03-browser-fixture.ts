import { tmpdir } from 'node:os';
import { relative, resolve, sep } from 'node:path';
import { demoNowMs } from '../src/domain/fixture.ts';
import { HOUR_MS, ROUND_ID } from '../src/domain/types.ts';
import { openDatabase, resetDemo } from '../src/server/db.ts';
import { createReports } from '../src/server/reports.ts';

const [path, command] = process.argv.slice(2);
if (!path || !command) throw new Error('Expected the disposable browser database path and a fixture command.');
const [folder, filename, ...extra] = relative(tmpdir(), resolve(path)).split(sep);
if (!folder.startsWith('ghayth-dev03-browser-') || filename !== 'browser.sqlite' || extra.length) {
  throw new Error('The browser fixture requires its own temporary browser.sqlite database.');
}

const db = openDatabase(path);
try {
  switch (command) {
    case 'reset':
      resetDemo(db);
      break;
    case 'seed-evidence-edge-cases': {
      const reports = createReports(db, () => demoNowMs);
      const fresh = reports.createDraft({ farmId: 'B', text: 'Aucun signe de stress observé aujourd’hui.' });
      reports.submitAssessment({ draftId: fresh.draftId, observedAt: demoNowMs, facts: [],
        reviewState: 'explicit_no_signal', requestId: 'dev03-browser-refresh-b' });
      const undated = reports.createDraft({ farmId: 'C', text: 'Le sol était sec. Je ne connais pas la date de l’observation.' });
      reports.submitAssessment({ draftId: undated.draftId, observedAt: null,
        facts: [{ code: 'dry_soil', polarity: 'present' }], reviewState: 'confirmed_signals',
        requestId: 'dev03-browser-undated-c' });
      break;
    }
    case 'expire-seed-evidence':
      db.prepare('UPDATE rounds SET fixture_now_ms = ? WHERE id = ?').run(demoNowMs + 24 * HOUR_MS, ROUND_ID);
      break;
    default:
      throw new Error('Unknown DEV03 browser fixture command.');
  }
} finally {
  db.close();
}
