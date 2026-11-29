import { demoNowMs } from '../src/domain/fixture.ts';
import { HOUR_MS, ROUND_ID } from '../src/domain/types.ts';
import { openDatabase, resetDemo } from '../src/server/db.ts';
import { createReports } from '../src/server/reports.ts';

const [path, command] = process.argv.slice(2);
if (!path || !command) throw new Error('Expected the disposable browser database path and a fixture command.');

const db = openDatabase(path);
try {
  switch (command) {
    case 'reset':
      resetDemo(db);
      break;
    case 'refresh-b': {
      const reports = createReports(db, () => demoNowMs);
      const draft = reports.createDraft({ farmId: 'B', text: 'Aucun signe de stress observé aujourd’hui.' });
      reports.submitAssessment({ draftId: draft.draftId, observedAt: demoNowMs, facts: [],
        reviewState: 'explicit_no_signal', requestId: 'dev03-browser-refresh-b' });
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
