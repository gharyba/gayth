# GHAYTH DEV03 development report

| Field | Value |
|---|---|
| Mission | Manager Decision Room and Complete Workflow Integration |
| Date | 29 November 2026 |
| DEV02 checkpoint | `9c28f910df0fe90057e009c7004e5dca20c239e9` |
| DEV03 checkpoint | `git log -1 --format=%H -- docs/DEV03.md` |

DEV03 uses the authorized mission, E01, P01, the P02 manager mockups and design specifications, and the DEV01 and DEV02 checkpoints. The mission provides the central authorization for implementation. [E01](https://chatgpt.com/library?file_id=libfile_0fdfefe1195081918019456095ffe879&account_id=personal) · [P01](https://chatgpt.com/library?file_id=libfile_d7f7b0c34d888191995c8a539d2602dc&account_id=personal) · [DEV01](DEV01.md) · [DEV02](DEV02.md)

## Decision Room and API

The manager works in `/decision-room` on one 48-hour round for the fictional GDA in Sfax. The view shows the round in Tunis time, simulated weather, and all four farms. The controls apply a budget in TND and an integer number of visit slots. The plan shows allocations, remaining resources, version changes, and why each farm was retained, deferred, or left outside the plan. Farm details show the report, its origin and freshness, the profile and heat contributions, and any uncertainty in the score.

The manager verifies farm access inline and records one decision for the current plan version. An approval requires acknowledgment of urgent follow-up and material missing information when present. The historical event stays visible when a revised plan replaces it. A private extraction draft has no effect on planning. A changed confirmed assessment can make the current plan stale and requires a new decision after recalculation.

| Route | Result |
|---|---|
| `GET /api/decision-room` | Returns the current revision, farm evaluations, latest confirmed evidence, current plan and history. |
| `PATCH /api/decision-room/farms/{id}/access` | Updates access using the expected revision and request ID. A changed access state makes the old plan stale. |
| `POST /api/decision-room/plans` | Applies resource limits and persists a plan atomically using the existing engine. |
| `POST /api/decision-room/plans/{id}/decision` | Records approval or rejection against the exact plan and revision. Identical retries return the recorded event. |

The API returns `400` for invalid input, `403` for forbidden origins, `404` for unknown IDs, `409` for stale or conflicting operations, and `422` for decisions that require acknowledgments or attempt to approve an empty plan. The manager and farmer share the existing SQLite foundation and the loopback request checks. The server remains authoritative for eligibility, scores, explanations and plan outcomes.

## Canonical scenarios

| Case | Budget | Slots | Selected | Allocated | Remaining budget | Remaining slots |
|---|---:|---:|---|---:|---:|---:|
| V1 | 300 TND | 2 | A and B | 280 TND | 20 TND | 0 |
| V2 | 300 TND | 1 | A | 160 TND | 140 TND | 0 |
| Budget cut | 100 TND | 2 | C | 90 TND | 10 TND | 1 |
| Zero budget | 0 TND | 2 | None | 0 TND | 0 TND | 2 |
| Zero slots | 300 TND | 0 | None | 0 TND | 300 TND | 0 |

B remains admissible in V2. The plan defers it because A takes the only slot. D remains urgent at 8 points and stays outside V2 while its access is unconfirmed. Acknowledging D's case records that the manager saw it. The access task remains open.

## Rehearsal reset

`npm run demo:reset` restores `data/ghayth-demo.sqlite` to the original fictional state. A command-level test verifies that its changes stay in the dedicated rehearsal file even when `GHAYTH_DB_PATH` points to the regular database. The run instructions cover the 85-second V1-to-V2 sequence and the shell setting that gives both screens the same rehearsal database. [Setup and demonstration](../README.md#rehearse-the-85-second-decision-room-demo)

## Live AI acceptance

DEV00-R2 stays open. The earlier genuine French and Tunisian Arabic extractions passed E01 validation. The last live request reported an exhausted daily quota and a reset around 09:00 WAT on 29 November 2026. Live negation, the complete smoke suite, and genuine report-to-planning verification remain required for final prototype acceptance. Provider reliability remains unresolved. The `--negation-only` smoke option sends just the first pending case when legitimate quota is available. The Gemini adapter and its eight-second deadline are unchanged. [Live AI record](DEV00.md)
