import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDatabase, resetDemo, ROUND_ID, transaction } from '../src/server/db.ts';

test('seeds the four fictional farms and weather for one fixed 48-hour round', () => {
  const db = openDatabase(':memory:');
  try {
    const round = db.prepare(`
      SELECT anchor_ms, end_ms, fixture_now_ms, budget_millimes, inspection_slots, revision, current_plan_id
      FROM rounds WHERE id = ?
    `).get(ROUND_ID);
    assert.ok(round);
    assert.equal(round.end_ms, Number(round.anchor_ms) + 48 * 60 * 60 * 1000);
    assert.equal(round.fixture_now_ms, round.anchor_ms);
    assert.equal(round.budget_millimes, 300000);
    assert.equal(round.inspection_slots, 2);
    assert.equal(round.revision, 0);
    assert.equal(round.current_plan_id, null);

    const rows = db.prepare(`
      SELECT f.id, f.access, f.irrigation_access, f.cost_millimes, a.review_state,
             a.observed_at, a.facts_json, w.origin, w.valid_from, w.valid_until, w.max_celsius, w.unit
      FROM farms AS f
      JOIN assessments AS a ON a.farm_id = f.id
      JOIN weather_current AS c ON c.farm_id = f.id
      JOIN weather AS w ON w.id = c.weather_id
      ORDER BY f.id
    `).all();
    assert.deepEqual(rows.map((row) => [
      row.id, row.access, row.irrigation_access, row.cost_millimes, row.review_state, row.max_celsius,
    ]), [
      ['A', 'confirmed', 'constrained', 160000, 'confirmed_signals', 38],
      ['B', 'confirmed', 'constrained', 120000, 'explicit_no_signal', 36],
      ['C', 'confirmed', 'reliable', 90000, 'confirmed_signals', 32],
      ['D', 'unconfirmed', 'constrained', 100000, 'confirmed_signals', 33],
    ]);
    assert.deepEqual(rows.map((row) => JSON.parse(String(row.facts_json))), [
      [{ code: 'irrigation_interrupted', polarity: 'present', provenance: 'added' }],
      [],
      [{ code: 'dry_soil', polarity: 'present', provenance: 'added' }],
      [{ code: 'irrigation_interrupted', polarity: 'present', provenance: 'added' }],
    ]);
    for (const row of rows) {
      const expiresAt = Number(row.observed_at) + 48 * 60 * 60 * 1000;
      assert.ok(Number(row.observed_at) <= Number(round.fixture_now_ms));
      assert.ok(expiresAt > Number(round.fixture_now_ms) && expiresAt < Number(round.end_ms));
      assert.equal(row.valid_from, round.anchor_ms);
      assert.equal(row.valid_until, round.end_ms);
      assert.equal(row.origin, 'simulated');
      assert.equal(row.unit, 'C');
    }
  } finally {
    db.close();
  }
});

test('enforces cross-table references and rolls back a failed prepared transaction', () => {
  const db = openDatabase(':memory:');
  try {
    const before = db.prepare('SELECT name FROM farms WHERE id = ?').get('A');
    const updateName = db.prepare('UPDATE farms SET name = ? WHERE id = ?');
    assert.throws(() => transaction(db, () => {
      updateName.run("Oliveraie d'essai", 'A');
      db.prepare('UPDATE weather_current SET weather_id = ? WHERE farm_id = ?').run('absent', 'A');
    }), /FOREIGN KEY constraint failed/);
    assert.deepEqual(db.prepare('SELECT name FROM farms WHERE id = ?').get('A'), before);
    assert.throws(() => db.prepare('UPDATE weather_current SET weather_id = ? WHERE farm_id = ?')
      .run('seed-weather-B', 'A'), /FOREIGN KEY constraint failed/);
    assert.throws(() => db.prepare('UPDATE farms SET cost_millimes = ? WHERE id = ?').run(0, 'A'), /CHECK constraint failed/);
    assert.throws(() => db.prepare('UPDATE farms SET cost_millimes = ? WHERE id = ?').run('unknown', 'A'), /cannot store TEXT value/i);
    const result = transaction(db, () => {
      updateName.run("Oliveraie d'essai", 'A');
      return 'saved';
    });
    assert.equal(result, 'saved');
    assert.equal(db.prepare('SELECT name FROM farms WHERE id = ?').get('A')?.name, "Oliveraie d'essai");
  } finally {
    db.close();
  }
});

test('reset refuses a database that also contains a different scenario', () => {
  const db = openDatabase(':memory:');
  try {
    db.prepare('INSERT INTO farms VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('foreign-farm', 'other-scenario', 'Autre exploitation', 1, 'confirmed', 'reliable', 10_000);
    assert.throws(() => resetDemo(db), /scénario fictif/);
    assert.equal(db.prepare('SELECT COUNT(*) AS total FROM farms').get()?.total, 5);
  } finally {
    db.close();
  }
});

test('reopening a WAL database preserves state and reset restores the canonical fixture', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ghayth-sqlite-'));
  const nested = join(directory, 'nested');
  const path = join(nested, 'demo.sqlite');
  try {
    const created = openDatabase(path);
    try {
      assert.equal(created.prepare('PRAGMA journal_mode').get()?.journal_mode, 'wal');
      const insertPlan = created.prepare(`
        INSERT INTO plans (id, round_id, version, revision, previous_plan_id, rule_version,
                           budget_millimes, inspection_slots, evaluated_at, expires_at, snapshot_json, diff_json)
        SELECT ?, id, ?, ?, ?, 'fixture', budget_millimes, ?, fixture_now_ms, end_ms, '{}', '{}'
        FROM rounds WHERE id = ?
      `);
      insertPlan.run('v1', 1, 2, null, 2, ROUND_ID);
      insertPlan.run('v2', 2, 3, 'v1', 1, ROUND_ID);
      created.prepare(`
        INSERT INTO decisions
        SELECT ?, 'approved', fixture_now_ms, '[]', 0 FROM rounds WHERE id = ?
      `).run('v1', ROUND_ID);
      created.prepare('UPDATE rounds SET current_plan_id = ? WHERE id = ?').run('v2', ROUND_ID);
      created.prepare('UPDATE rounds SET inspection_slots = ?, revision = ? WHERE id = ?').run(1, 3, ROUND_ID);
      created.prepare('UPDATE farms SET access = ? WHERE id = ?').run('confirmed', 'D');
      created.prepare('DELETE FROM weather_current WHERE farm_id = ?').run('A');
      created.prepare('INSERT INTO requests VALUES (?, ?, ?, ?)').run('plan', 'fixture-req', '{}', '{}');
    } finally {
      created.close();
    }

    const reopened = openDatabase(path);
    try {
      assert.deepEqual({ ...reopened.prepare('SELECT inspection_slots, revision FROM rounds').get() }, { inspection_slots: 1, revision: 3 });
      assert.equal(reopened.prepare('SELECT access FROM farms WHERE id = ?').get('D')?.access, 'confirmed');
      assert.equal(reopened.prepare('SELECT COUNT(*) AS total FROM weather_current').get()?.total, 3);
      assert.equal(reopened.prepare('SELECT COUNT(*) AS total FROM assessments').get()?.total, 4);
      assert.equal(reopened.prepare('SELECT COUNT(*) AS total FROM requests').get()?.total, 1);
      assert.equal(reopened.prepare('SELECT current_plan_id FROM rounds').get()?.current_plan_id, 'v2');
      assert.equal(reopened.prepare('SELECT decision FROM decisions WHERE plan_id = ?').get('v1')?.decision, 'approved');

      resetDemo(reopened);
      resetDemo(reopened);
      assert.deepEqual({ ...reopened.prepare('SELECT inspection_slots, revision FROM rounds').get() }, { inspection_slots: 2, revision: 0 });
      assert.equal(reopened.prepare('SELECT access FROM farms WHERE id = ?').get('D')?.access, 'unconfirmed');
      assert.equal(reopened.prepare('SELECT COUNT(*) AS total FROM weather_current').get()?.total, 4);
      assert.equal(reopened.prepare('SELECT COUNT(*) AS total FROM assessments').get()?.total, 4);
      assert.equal(reopened.prepare('SELECT COUNT(*) AS total FROM requests').get()?.total, 0);
      assert.equal(reopened.prepare('SELECT COUNT(*) AS total FROM plans').get()?.total, 0);
      assert.equal(reopened.prepare('SELECT COUNT(*) AS total FROM decisions').get()?.total, 0);
      assert.equal(reopened.prepare('SELECT current_plan_id FROM rounds').get()?.current_plan_id, null);
      assert.deepEqual(reopened.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      reopened.close();
    }
  } finally {
    for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true });
    if (existsSync(nested)) rmdirSync(nested);
    rmdirSync(directory);
  }
});
