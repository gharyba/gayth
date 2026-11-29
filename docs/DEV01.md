# GHAYTH — DEV01 development report

| Field | Result |
|---|---|
| Mission | DEV01 · Intelligence Foundation and Deterministic Decision Engine |
| Date | 29 November 2026 |
| Status | PASSED · Local acceptance |
| Repository / branch | `C:\Users\Dell\Desktop\GHAYTH` / `main` |
| DEV00-R1 checkpoint | `ab47b56f0479e64fb7815cde55edcfd09a3aa7b1` |
| DEV01 checkpoint | `git log -1 --format=%H -- docs/DEV01.md` |

Central Execution Override 06.1 authorized DEV01 under D075–D082 and separated the local checkpoint from pending provider verification. Implementation followed the override and E01 §§2, 4–8 and 10. The standalone DEV01 handoff could not be retrieved. The browser tool stopped the read-only lookup because it could not verify the URL, and local and connected searches returned no copy. [E01 architecture](https://chatgpt.com/library?file_id=libfile_0fdfefe1195081918019456095ffe879&account_id=personal) · [DEV00-R1 report](DEV00.md)

## Implementation

- `src/domain/` defines the canonical four-farm Sfax fixture, the 48-hour round, urgency and uncertainty bounds, visit eligibility, and exact subset selection. The planner uses integer millimes, prioritizes known high-urgency coverage, and applies stable cost, visit count and farm ID tie-breaks. Its coded French reasons explain the binding limits and identify high-urgency cases and cases that need review.
- `src/server/db.ts` initializes the versioned `node:sqlite` schema, seeds simulated weather and reports, and supports an atomic reset for the demo database. `src/server/foundation.ts` and `state.ts` persist immutable plan snapshots, resource revisions, differences and one terminal decision per plan. They enforce current revisions, evidence expiry, acknowledgments and idempotency. Earlier decisions remain visible in history after their applicability lapses.
- `src/server/reports.ts` binds each draft to the original text and its hash. Only submitted assessments affect planning. Corrections derive fact provenance on the server, and retractions create a new assessment version. Manual and structured-fixture evidence retain distinct origins. Local tests create fixtures directly and make no Gemini requests.
- `scripts/demo-engine.ts` runs the canonical cases in an in-memory database. `scripts/*.test.ts` verifies the foundation, and `README.md` documents both commands.

## Observed planning results

`npm run demo:engine` produced these results. Farm D scored 8 and stayed ineligible because access was unconfirmed. V2 retained A and deferred B because the single slot went to A. The remaining 140 TND could cover B's 120 TND visit.

| Case | Budget | Slots | Selected | Spend | High-urgency follow-up |
|---|---:|---:|---|---:|---|
| V1 | 300 TND | 2 | A + B | 280 TND | D |
| V2 | 300 TND | 1 | A | 160 TND | D |
| Budget cut | 100 TND | 2 | C | 90 TND | A, D |
| Zero slots | 300 TND | 0 | None | 0 TND | A, D |
| Zero budget | 0 TND | 2 | None | 0 TND | A, D |

## Acceptance checks

| Check | Result |
|---|---|
| `npm run check:env` | Passed on Node.js `24.19.0`. SQLite `3.53.3` passed the WAL and on-disk Unicode round trip. |
| `npm test` | 68 passed, 0 failed. The verification run disabled global `fetch`. The exact planner matched an independent ordering of feasible sets across all 2,005 combinations of integer budgets from 0 to 400 TND and capacities from 0 to 4. |
| Evidence and eligibility | Passed for unknown access, missing and contradictory facts, heat thresholds, six-hour forecast freshness, and the exact 48-hour report expiry. |
| Confirmation and correction | A stayed at 6 while the structured fixture was a draft. After confirmation A reached 10 and took B's slot. Absent and unclear corrections supplied zero positive field points. Retraction restored B's selection. |
| Persistence and history | Passed for atomic replanning, stale approval rejection across SQLite connections, idempotent decisions and submissions, same-draft replay protection, reset, and WAL reopen. V1's approval remained in history after V2 opened. |
| `npm run typecheck`, `npm run build` | Both passed. The production server returned HTTP `200` for `/signalement` and `/decision-room`. |
| Git checkpoint | Review and staged-content checks cover credentials, databases, and generated files. |

## Outstanding work

The fixture uses a frozen clock by default. Tests inject forward-moving time to check expiry. The two App Router pages are placeholders. The farmer and manager HTTP/UI flows and genuine end-to-end AI verification remain for later phases.

DEV00-R2 remains open. Genuine French and Tunisian Arabic extraction was demonstrated before this mission. Local regression tests passed. Live negation and the full live smoke suite are pending, provider reliability remains unresolved, and the quota was exhausted at the last request. Check live negation once quota is available before running the full smoke suite. Final prototype acceptance requires genuine end-to-end AI verification. [DEV00-R1 evidence and quota record](DEV00.md)
