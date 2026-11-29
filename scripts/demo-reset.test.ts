import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openFoundation } from '../src/server/foundation.ts';

test('the rehearsal reset restores only the dedicated database even with a different configured path', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ghayth-demo-reset-'));
  const demo = join(cwd, 'data', 'ghayth-demo.sqlite');
  const regular = join(cwd, 'data', 'ghayth.sqlite');
  function setup(path: string) {
    const foundation = openFoundation({ path });
    try {
      foundation.updateFarmAccess('D', { requestId: 'set-access', expectedRevision: 0, access: 'confirmed' });
      foundation.recalculate({ requestId: 'make-plan', expectedRevision: 1, budgetMillimes: 0, inspectionSlots: 1 });
    } finally {
      foundation.close();
    }
  }
  function snapshot(path: string) {
    const foundation = openFoundation({ path });
    try {
      return foundation.readDecisionRoom();
    } finally {
      foundation.close();
    }
  }

  try {
    setup(demo);
    setup(regular);
    const original = snapshot(regular);
    const run = spawnSync(process.execPath, [fileURLToPath(new URL('demo-reset.ts', import.meta.url))], {
      cwd, env: { ...process.env, GHAYTH_DB_PATH: regular }, encoding: 'utf8',
    });
    assert.equal(run.status, 0, run.stderr);
    const reset = snapshot(demo);
    assert.equal(reset.round.budgetMillimes, 300_000);
    assert.equal(reset.round.inspectionSlots, 2);
    assert.equal(reset.round.revision, 0);
    assert.equal(reset.farms.find(({ farm }) => farm.id === 'D')?.farm.access, 'unconfirmed');
    assert.equal(reset.currentPlan, null);
    assert.equal(reset.history.length, 0);
    assert.deepEqual(snapshot(regular), original);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
