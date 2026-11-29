import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('smoke-ai.ts', import.meta.url));

test('the negation-only check targets one case and sends no request without credentials', () => {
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

test('the negation smoke gate requires the negated claim in its grounded quote', () => {
  for (const [quote, expectedExit] of [['pas', 1], ["L'irrigation n'est pas coupée", 0]] as const) {
    // Synthetic transport evidence exercises the CLI predicate without a provider request.
    const extraction = {
      language: 'fr', missing: ['observed_at', 'affected_extent'], reviewFlags: [],
      facts: [{ category: 'resource_issue', code: 'irrigation_interrupted', polarity: 'absent', certainty: 'explicit', quote }],
    };
    const response = {
      model: 'gemini-4-hydrogen', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(extraction) } }],
    };
    const fakeTransport = Buffer.from(`globalThis.fetch = async () => Response.json(${JSON.stringify(response)});`).toString('base64');
    const run = spawnSync(process.execPath, [`--import=data:text/javascript;base64,${fakeTransport}`, script, '--negation-only'], {
      env: { ...process.env, GEMINI_API_KEY: 'offline-test-key', GEMINI_MODEL: 'gemini-4-hydrogen' }, encoding: 'utf8',
    });
    assert.equal(run.status, expectedExit, run.stderr);
  }
});
