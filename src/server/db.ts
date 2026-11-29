import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { demoInputs, demoLimits, demoNowMs, demoWindow } from '../domain/fixture.ts';
import { ROUND_ID, ROUND_MS, SCENARIO_ID } from '../domain/types.ts';

export { ROUND_ID };

const schemaVersion = 1;
const schema = `
  CREATE TABLE rounds (
    id TEXT PRIMARY KEY,
    scenario_id TEXT NOT NULL,
    anchor_ms INTEGER NOT NULL,
    end_ms INTEGER NOT NULL CHECK (end_ms - anchor_ms = ${ROUND_MS}),
    fixture_now_ms INTEGER,
    budget_millimes INTEGER NOT NULL CHECK (budget_millimes >= 0),
    inspection_slots INTEGER NOT NULL CHECK (inspection_slots >= 0),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    current_plan_id TEXT,
    FOREIGN KEY (id, current_plan_id) REFERENCES plans (round_id, id)
  ) STRICT;

  CREATE TABLE farms (
    id TEXT PRIMARY KEY,
    scenario_id TEXT NOT NULL,
    name TEXT NOT NULL,
    active INTEGER NOT NULL CHECK (active IN (0, 1)),
    access TEXT NOT NULL CHECK (access IN ('confirmed', 'unconfirmed', 'denied')),
    irrigation_access TEXT NOT NULL CHECK (irrigation_access IN ('constrained', 'reliable', 'unknown')),
    cost_millimes INTEGER NOT NULL CHECK (cost_millimes > 0)
  ) STRICT;

  CREATE TABLE drafts (
    id TEXT PRIMARY KEY,
    farm_id TEXT NOT NULL REFERENCES farms (id),
    text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 1500),
    text_hash TEXT NOT NULL,
    attempted_at INTEGER,
    provider TEXT,
    model TEXT,
    contract_version TEXT,
    extraction_json TEXT CHECK (extraction_json IS NULL OR json_valid(extraction_json)),
    error_code TEXT,
    origin TEXT NOT NULL CHECK (origin IN ('ai_live', 'ai_saved', 'manual', 'structured_fixture')),
    UNIQUE (farm_id, id)
  ) STRICT;

  CREATE TABLE assessments (
    id TEXT PRIMARY KEY,
    farm_id TEXT NOT NULL REFERENCES farms (id),
    draft_id TEXT,
    supersedes_id TEXT,
    version INTEGER NOT NULL CHECK (version > 0),
    text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 1500),
    submitted_at INTEGER NOT NULL,
    observed_at INTEGER CHECK (observed_at IS NULL OR observed_at <= submitted_at),
    affected_extent TEXT,
    review_state TEXT NOT NULL CHECK (review_state IN ('confirmed_signals', 'explicit_no_signal', 'unresolved')),
    facts_json TEXT NOT NULL CHECK (json_valid(facts_json) AND json_type(facts_json) = 'array'),
    missing_json TEXT NOT NULL CHECK (json_valid(missing_json) AND json_type(missing_json) = 'array'),
    retracted INTEGER NOT NULL CHECK (retracted IN (0, 1)),
    UNIQUE (farm_id, id),
    UNIQUE (farm_id, version),
    FOREIGN KEY (farm_id, draft_id) REFERENCES drafts (farm_id, id),
    FOREIGN KEY (farm_id, supersedes_id) REFERENCES assessments (farm_id, id)
  ) STRICT;

  CREATE TABLE weather (
    id TEXT PRIMARY KEY,
    farm_id TEXT NOT NULL REFERENCES farms (id),
    origin TEXT NOT NULL CHECK (origin IN ('simulated', 'forecast')),
    source_ref TEXT NOT NULL,
    valid_from INTEGER NOT NULL,
    valid_until INTEGER NOT NULL CHECK (valid_until > valid_from),
    retrieved_at INTEGER,
    max_celsius REAL NOT NULL,
    unit TEXT NOT NULL CHECK (unit = 'C'),
    UNIQUE (farm_id, id)
  ) STRICT;

  CREATE TABLE weather_current (
    farm_id TEXT PRIMARY KEY REFERENCES farms (id),
    weather_id TEXT NOT NULL,
    FOREIGN KEY (farm_id, weather_id) REFERENCES weather (farm_id, id)
  ) STRICT;

  CREATE TABLE plans (
    id TEXT PRIMARY KEY,
    round_id TEXT NOT NULL REFERENCES rounds (id),
    version INTEGER NOT NULL CHECK (version > 0),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    previous_plan_id TEXT,
    rule_version TEXT NOT NULL,
    budget_millimes INTEGER NOT NULL CHECK (budget_millimes >= 0),
    inspection_slots INTEGER NOT NULL CHECK (inspection_slots >= 0),
    evaluated_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
    diff_json TEXT NOT NULL CHECK (json_valid(diff_json)),
    UNIQUE (round_id, id),
    UNIQUE (round_id, version),
    FOREIGN KEY (round_id, previous_plan_id) REFERENCES plans (round_id, id)
  ) STRICT;

  CREATE TABLE decisions (
    plan_id TEXT PRIMARY KEY REFERENCES plans (id),
    decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected')),
    decided_at INTEGER NOT NULL,
    ack_escalations_json TEXT NOT NULL CHECK (json_valid(ack_escalations_json) AND json_type(ack_escalations_json) = 'array'),
    ack_missing INTEGER NOT NULL CHECK (ack_missing IN (0, 1))
  ) STRICT;

  CREATE TABLE requests (
    scope TEXT NOT NULL,
    request_id TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    response_json TEXT NOT NULL CHECK (json_valid(response_json)),
    PRIMARY KEY (scope, request_id)
  ) STRICT;
`;

export function transaction<T>(db: DatabaseSync, apply: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = apply();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

function seedDemo(db: DatabaseSync): void {
  db.prepare(`
    INSERT INTO rounds (id, scenario_id, anchor_ms, end_ms, fixture_now_ms, budget_millimes,
                       inspection_slots, revision, current_plan_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL)
  `).run(ROUND_ID, SCENARIO_ID, demoWindow.anchorMs, demoWindow.endMs, demoNowMs,
    demoLimits.budgetMillimes, demoLimits.inspectionSlots);

  const insertFarm = db.prepare(`
    INSERT INTO farms (id, scenario_id, name, active, access, irrigation_access, cost_millimes)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const insertAssessment = db.prepare(`
    INSERT INTO assessments (id, farm_id, draft_id, supersedes_id, version, text, submitted_at,
                             observed_at, affected_extent, review_state, facts_json, missing_json, retracted)
    VALUES (?, ?, NULL, NULL, 1, ?, ?, ?, ?, ?, ?, '[]', 0)
  `);
  const insertWeather = db.prepare(`
    INSERT INTO weather (id, farm_id, origin, source_ref, valid_from, valid_until, retrieved_at, max_celsius, unit)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const setCurrentWeather = db.prepare('INSERT INTO weather_current (farm_id, weather_id) VALUES (?, ?)');

  for (const { farm, assessment, weather } of demoInputs) {
    insertFarm.run(farm.id, SCENARIO_ID, farm.name, Number(farm.active), farm.access, farm.irrigationAccess, farm.costMillimes);
    insertAssessment.run(assessment.id, farm.id, assessment.text, demoNowMs, assessment.observedAt,
      assessment.affectedExtent, assessment.reviewState, JSON.stringify(assessment.facts));
    insertWeather.run(weather.id, farm.id, weather.origin, weather.sourceRef, weather.validFrom, weather.validUntil,
      weather.retrievedAt, weather.maxCelsius, weather.unit);
    setCurrentWeather.run(farm.id, weather.id);
  }
}

export function openDatabase(path = 'data/ghayth.sqlite'): DatabaseSync {
  const inMemory = path === ':memory:';
  const databasePath = inMemory ? path : resolve(path);
  if (!inMemory) mkdirSync(dirname(databasePath), { recursive: true });

  const db = new DatabaseSync(databasePath, { enableForeignKeyConstraints: true, timeout: 5000 });
  try {
    if (!inMemory) db.exec('PRAGMA journal_mode = WAL');
    transaction(db, () => {
      const version = db.prepare('PRAGMA user_version').get()?.user_version;
      if (version === 0) {
        db.exec(schema);
        db.exec(`PRAGMA user_version = ${schemaVersion}`);
      } else if (version !== schemaVersion) {
        throw new Error('Version du schéma SQLite non prise en charge.');
      }

      if (!db.prepare('SELECT 1 FROM rounds WHERE id = ?').get(ROUND_ID)) seedDemo(db);
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function resetDemo(db: DatabaseSync): void {
  transaction(db, () => {
    if (db.prepare('SELECT 1 FROM rounds WHERE id != ? OR scenario_id != ? LIMIT 1').get(ROUND_ID, SCENARIO_ID)
      || db.prepare('SELECT 1 FROM farms WHERE scenario_id != ? LIMIT 1').get(SCENARIO_ID)) {
      throw new Error('La réinitialisation est réservée à la base du scénario fictif.');
    }
    db.exec(`
      UPDATE rounds SET current_plan_id = NULL;
      DELETE FROM decisions;
      DELETE FROM plans;
      DELETE FROM requests;
      DELETE FROM assessments;
      DELETE FROM drafts;
      DELETE FROM weather_current;
      DELETE FROM weather;
      DELETE FROM farms;
      DELETE FROM rounds;
    `);
    seedDemo(db);
  });
}
