# GHAYTH DEV02 development report

| Field | Result |
|---|---|
| Mission | Farmer Reporting Experience and AI Integration |
| Date | 29 November 2026 |
| Status | Local acceptance passed. Genuine end-to-end AI verification pending. |
| Branch | `main` |
| DEV00-R1 checkpoint | `ab47b56f0479e64fb7815cde55edcfd09a3aa7b1` |
| DEV01 checkpoint | `a06a2d2b6bbfb7b4eba8ff32d02a64a147b1a4ac` |
| DEV02 checkpoint | `git log -1 --format=%H -- docs/DEV02.md` |

DEV02 followed the authorized mission, E01, the P01 wireframes, and the P02 mockups, specifications, and handover. Central Decision Updates through checkpoint 07 were unavailable as a standalone source. Local and connected searches returned no copy, and the browser tool stopped the read-only lookup because it could not verify the conversation URL. [E01](https://chatgpt.com/library?file_id=libfile_0fdfefe1195081918019456095ffe879&account_id=personal) · [P01](https://chatgpt.com/library?file_id=libfile_d7f7b0c34d888191995c8a539d2602dc&account_id=personal) · [DEV01](DEV01.md)

## Implementation and HTTP results

`/signalement` uses the supplied GHAYTH mark, slogan and tokens. The farmer selects a fictional olive farm, enters an observation, and reviews the original text, each grounded quote, polarity, certainty and evidence origin. The form supports editing, removing and adding facts, explicit unknown observation time, optional affected extent, review confirmation and a receipt. The time input uses `Africa/Tunis`. The fixture clock is separate from provider-attempt timestamps.

| Endpoint | Verified behavior |
|---|---|
| `POST /api/reports/analyze` | `200` for a bound draft, including a typed failure when Gemini is unavailable. `400` for invalid input or more than 1,500 Unicode characters. `404` for unknown farms or unavailable saved analysis. Saved recovery requires an exact text match to a stored Gemini response from the approved model that passes E01 validation. |
| `POST /api/reports` | `200` for a persisted report and its receipt. Identical retries returned the same result. The API derives accepted, edited and added evidence provenance. `400` for invalid evidence, `404` for an unknown draft, and `409` when a request ID is reused with a different payload or the report has been superseded. |
| Local HTTP boundary | Cross-origin POSTs returned `403`. Both primary pages and the local logo returned `200` in the production build. |

The reporting routes reuse the SQLite draft and assessment services. Provider calls occur outside database transactions. The server still uses the `gemini-4-hydrogen` Chat Completions adapter with the eight-second deadline, strict schema and quote-grounding checks. The failure UI preserves the report and offers a retry or manual entry. Saved AI recovery is offered when validated evidence exists for that exact text. The saved path was tested with an explicitly simulated adapter response in an isolated database. No genuine saved response was available for a browser replay.

## Local acceptance

The Playwright run used Chromium `158.0.8127.38` at 360 × 800 against `next start` and a disposable SQLite database. It used a labeled `structured_fixture` draft for successful extraction. Confirmation and missing-credential recovery used the real HTTP routes. Outbound server requests were disabled.

| Case | Observed result |
|---|---|
| Mobile and text direction | Keyboard focus and touch-target checks passed. French, right-to-left Tunisian Arabic, and mixed Arabic, French and markup text rendered without horizontal overflow or JavaScript errors. |
| Draft isolation | A and B each scored 6 under a 300 TND budget and one slot. The approved plan selected the less expensive B. Creating and reviewing the private draft kept A at 6 and B's approval current. |
| Confirmation and planning | Confirming fresh irrigation interruption for A persisted the evidence as accepted, made the prior plan stale, and raised A to 10. Recalculation selected A for 160 TND. |
| Corrections and missing data | Changing the irrigation fact to absent persisted it as edited, gave A zero positive field points, and restored B as the recommendation. A separate manual case retained unclear evidence and a SQLite `NULL` observation time, with no positive contribution. |
| Failure recovery | The real analyze route returned `missing_gemini_api_key`. Retry preserved the text. Manual review supported add and remove, and submission preserved the original text and manual origin. An unavailable saved recovery option was omitted. Adapter regressions cover the other typed provider failures. |
| Persistence and security | Replayed submission returned the original receipt. A changed replay was rejected. Tests verified draft-to-farm and text binding, current-report revision checks, and exact-text recovery. Farmer markup rendered as literal text. The browser JavaScript contained neither the key variable name nor the Gemini endpoint. The staged-content audit checked credentials, local databases, and generated output. |

`npm run check:env` passed on Windows with Node.js `24.19.0`, Git `2.56.0.windows.2`, and SQLite `3.53.3` through `node:sqlite`. The SQLite check verified WAL and a file-backed Unicode round trip. With npm `11.17.0`, the offline test run passed 71 of 71 tests, and `npm run typecheck` and `npm run build` passed. No dependency changes were needed.

`npm run demo:engine` matched the five DEV01 cases. V1 selected A + B for 280 TND. V2 selected A for 160 TND. The reduced budget selected C for 90 TND. Zero slots or zero budget selected no farms. [DEV01 baseline](DEV01.md)

## Browser screenshots

- [Farmer report entry](dev02/01-saisie-360.png)
- [Tunisian Arabic report](dev02/02-arabe-tunisien-360.png)
- [Review with explicitly labeled test data](dev02/03-revue-fixture-360.png)
- [Evidence correction](dev02/04-correction-360.png)
- [Submission confirmation](dev02/05-confirmation-360.png)
- [Analysis failure and manual recovery](dev02/06-reprise-360.png)
- [360 px layout and keyboard focus](dev02/07-mobile-360.png)

## Live verification and handover

DEV00-R2 remains open. The prior genuine French and Tunisian Arabic extractions passed E01 validation. Local regressions passed. Live negation and the full smoke suite remain pending, and provider reliability is unresolved. The last live request reported an exhausted daily quota and a reset around 09:00 WAT on 29 November 2026, after this verification. DEV02 sent no live Gemini requests. When legitimate quota is available, check the negation case first, then run the bilingual smoke suite and the genuine report-to-planning flow. [Provider observations and quota record](DEV00.md)

DEV03 can build the manager view on the existing foundation operations for reading the round, updating access, recalculating, approving or rejecting, and displaying stale approvals and history. Use the DEV02 evidence case to verify that the manager sees the new evidence revision and the change from B to A. The current `/decision-room` is still a placeholder.
