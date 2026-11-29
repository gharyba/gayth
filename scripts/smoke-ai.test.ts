import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('the negation-only check targets one case and sends no request without credentials', () => {
  const script = fileURLToPath(new URL('smoke-ai.ts', import.meta.url));
  const run = spawnSync(process.execPath, [script, '--negation-only'], {
    env: { ...process.env, GEMINI_API_KEY: '' }, encoding: 'utf8',
  });
  assert.equal(run.status, 2, run.stderr);
  const lines = run.stdout.trim().split(/\r?\n/);
  assert.equal(lines.length, 1);
  const result = JSON.parse(lines[0]);
  assert.equal(result.case, 'negated_irrigation');
  assert.equal(result.status, 'blocked');
  assert.equal(result.requestAttempted, false);
});
