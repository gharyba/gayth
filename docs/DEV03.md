# GHAYTH DEV03 development report

| Field | Value |
|---|---|
| Mission | Manager Decision Room and Complete Workflow Integration |
| Date | 29 November 2026 |
| Status | Local acceptance passed. Genuine end-to-end AI verification pending. |
| DEV02 checkpoint | `9c28f910df0fe90057e009c7004e5dca20c239e9` |
| Intermediate repository commit | `028b4061b27ace5367139662e35f649d6cff4b34` was already present by the final review. The audit covers it and the full DEV02-to-DEV03 diff. |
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

## Evidence contribution

The browser test starts with A and B at 6 points, a 300 TND budget, and one slot. B wins on cost at 120 TND. An explicitly labeled structured test draft leaves A at 6 and B's approval in force. The farmer confirms a fresh irrigation interruption through the report API. The manager view then shows the original Tunisian Arabic text, A's new score of 10, and the lapsed approval. Recalculation selects A for 160 TND. The new version awaits a separate decision.

## Local verification

| Command | Observed result |
|---|---|
| `npm run check:env` | Passed on Windows x64 with Node.js `24.19.0`, Git `2.56.0.windows.2`, and SQLite `3.53.3` through `node:sqlite`. WAL and the file-backed Unicode round trip passed. |
| `npm test` | 80 passed and 0 failed. The suite blocked external network calls. The smoke tests used synthetic transport responses to check the negation predicate. |
| `npm run demo:engine` | All five canonical cases matched the expected choices and costs above. |
| `npm run typecheck` | Passed. |
| `npm run build` | Passed. The production build exposes both primary screens and all six report and manager API routes. |
| `python scripts/dev03-browser.py` | Passed against `next start` in Chromium `158.0.8127.38` at 1440, 1280, 768 and 360 px. |
| `python scripts/dev02-browser.py` | Passed against the same production build with separate temporary SQLite data and screenshot output. |

The browser suite checked approval and rejection, version history, and recovery after a failed recalculation. It kept the edited amount visible when the write succeeded and the follow-up read failed. The view disabled further writes until refresh. Concurrent decisions returned one `200` and one `409`. Expired evidence made an open plan stale at the 48-hour boundary even though the round revision had not changed. Approval after recalculation required a separate acknowledgment for missing information. Confirming D’s access and recalculating with two slots selected A and D for 260 TND.

Keyboard checks covered the farm evidence disclosure, focus inside the mobile confirmation dialog, and Escape to dismiss. The manager layout kept all four rows and decision controls available without horizontal overflow. The farmer review used labeled test data, and browser verification disabled outbound server requests. The Git audit checked the intermediate and final content and the browser bundle for credentials, databases and generated output.

## Browser screenshots

- [Farmer report in Tunisian Arabic](dev03/01-signalement-arabe-tunisien.png)
- [Interpretation with structured test-data label](dev03/02-interpretation-donnees-de-test.png)
- [Farmer confirmation](dev03/03-signalement-confirme.png)
- [Decision Room V1](dev03/04-decision-room-v1.png)
- [Decision Room V2](dev03/05-decision-room-v2.png)
- [Evidence explanation](dev03/06-explication-des-preuves.png)
- [Farm D escalation and access detail](dev03/07-escalade-oliveraie-d.png)
- [V2 approval and history](dev03/08-v2-approuve.png)

## Rehearsal reset

`npm run demo:reset` restores `data/ghayth-demo.sqlite` to the original fictional state. A command-level test verifies that its changes stay in the dedicated rehearsal file even when `GHAYTH_DB_PATH` points to the regular database. From a loaded Decision Room, the automated V1 generation through V2 approval took **0.42 seconds** of browser interaction. The 85-second rehearsal guide includes time for a presenter to explain the two constraints and D’s follow-up. [Setup and demonstration](../README.md#rehearse-the-85-second-decision-room-demo)

## Live AI acceptance

DEV00-R2 stays open. The earlier genuine French and Tunisian Arabic extractions passed E01 validation. The last live request reported an exhausted daily quota and a reset around 09:00 WAT on 29 November 2026. DEV03 verification finished before that reset and sent no live requests. Live negation, the complete smoke suite, and genuine report-to-planning verification remain required for final prototype acceptance. Provider reliability remains unresolved. The `--negation-only` smoke option sends just the first pending case when legitimate quota is available. The case requires a grounded French quote containing the negated clause. The Gemini adapter and its eight-second deadline are unchanged. [Live AI record](DEV00.md)

The prototype runs on loopback. Decision history identifies the demo manager role. Farms, weather and the round clock are simulated, and the visit-priority index still carries its nonvalidated label.
