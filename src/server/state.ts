import type { DatabaseSync } from 'node:sqlite';
import { ROUND_ID, type Limits, type RoundWindow } from '../domain/types.ts';
import { transaction } from './db.ts';

export class FoundationError extends Error {
  readonly status: 400 | 404 | 409 | 422;
  readonly code: string;

  constructor(status: 400 | 404 | 409 | 422, code: string) {
    super(code);
    this.name = 'FoundationError';
    this.status = status;
    this.code = code;
  }
}

export type Round = RoundWindow & Limits & {
  id: string;
  scenarioId: string;
  fixtureNowMs: number | null;
  revision: number;
  currentPlanId: string | null;
};

export function getRound(db: DatabaseSync): Round {
  const round = db.prepare(`
    SELECT id, scenario_id AS scenarioId, anchor_ms AS anchorMs, end_ms AS endMs,
           fixture_now_ms AS fixtureNowMs, budget_millimes AS budgetMillimes,
           inspection_slots AS inspectionSlots, revision, current_plan_id AS currentPlanId
    FROM rounds WHERE id = ?
  `).get(ROUND_ID) as Round | undefined;
  if (!round) throw new Error('The demo round is missing');
  return { ...round };
}

export function bumpRevision(db: DatabaseSync): number {
  const row = db.prepare('UPDATE rounds SET revision = revision + 1 WHERE id = ? RETURNING revision').get(ROUND_ID);
  if (typeof row?.revision !== 'number') throw new Error('The demo round is missing');
  return row.revision;
}

export function requireRevision(round: Round, expectedRevision: number) {
  if (round.revision !== expectedRevision) throw new FoundationError(409, 'stale_revision');
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (value === null || typeof value !== 'object') return value;

  return Object.fromEntries(Object.keys(value).sort().map((key) => [
    key, sortJson((value as Record<string, unknown>)[key]),
  ]));
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortJson(value));
}

export function withRequest<T>(db: DatabaseSync, scope: string, requestId: string, payload: unknown, apply: () => T): T {
  if (typeof requestId !== 'string' || !requestId.trim() || requestId.length > 128
    || !requestId.isWellFormed() || requestId.includes('\0')) {
    throw new FoundationError(400, 'invalid_request_id');
  }

  const canonical = canonicalJson(payload);
  return transaction(db, () => {
    const recorded = db.prepare('SELECT payload_json, response_json FROM requests WHERE scope = ? AND request_id = ?')
      .get(scope, requestId);
    if (recorded) {
      if (recorded.payload_json !== canonical) throw new FoundationError(409, 'idempotency_mismatch');
      return JSON.parse(String(recorded.response_json)) as T;
    }

    const response = apply();
    db.prepare('INSERT INTO requests (scope, request_id, payload_json, response_json) VALUES (?, ?, ?, ?)')
      .run(scope, requestId, canonical, JSON.stringify(response));
    return response;
  });
}
