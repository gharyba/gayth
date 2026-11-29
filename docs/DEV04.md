# GHAYTH DEV04 development report

| Field | Value |
|---|---|
| Mission | Integration, visual polish and demonstration readiness |
| Date | 29 November 2026 |
| Status | Local acceptance passed. Genuine end-to-end AI verification pending. |
| Approved DEV03 baseline | `847c550f596472bb3885e8f33503fcbb22e43aff` |
| DEV04 checkpoint | `git log -1 --format=%H -- docs/DEV04.md` |

The review used E01, P01, the P02 specifications and mockups, the DEV01–DEV03 reports, and the independent DEV03 verification. Both screens were opened in production Chromium before editing. The public DEV03 commit is the comparison baseline. [DEV03 report](DEV03.md) · [Public DEV03 commit](https://github.com/gharyba/gayth/commit/847c550f596472bb3885e8f33503fcbb22e43aff)

## Projection and navigation

The Decision Room uses a tighter desktop layout with the P02 logo, colors, system fonts and farm order. The version sits beside the plan title. The V2 comparison puts **Oliveraie B — Différée** first, followed by the previous outcome and the slot explanation. The resource panel emphasizes **140 TND restants** and **0 créneau disponible**. The shorter farm rows keep the full server explanations in **Voir les preuves**. D’s urgent case and access action remain visible. Desktop screen readers retain per-row labels for urgency, eligibility, cost and outcome.

The root URL opens `/decision-room`. The manager can select **Signalement**, and the farmer can use **Espace responsable** from the entry screen or after a confirmed submission. The link stays out of the active review. The farm selector remains the first keyboard stop at 360 px. Original Arabic text retains its reading direction, and the review still shows the extraction source.

The DEV03 V2 approval button ended at 1,011 px from the top at 1280 × 720. In DEV04 the comparison, resources, farm outcomes, escalation and approval action all fit at initial scroll in both projector viewports. The approved status and D’s unresolved access blocker also fit at 1280 × 720. Opening evidence or the full version history can extend the page.

| Chromium viewport | Lowest required V1 element | Lowest required V2 element |
|---|---:|---:|
| 1280 × 720 | 567 px | 690 px |
| 1920 × 1080 | 614 px | 737 px |

## Verification results

| Command | Observed result |
|---|---|
| `npm ci --no-audit --no-fund` | Installed 28 packages from the lockfile. |
| `npm run check:env` | Passed on Windows x64 with Node.js `24.19.0`, Git `2.56.0.windows.2` and SQLite `3.53.3`. WAL and the file-backed Unicode round trip passed. |
| `npm test` | 80 passed, 0 failed, with outbound server fetch blocked. The reset test verified that rehearsal data and the regular database stay separate. |
| `npm run demo:engine` | All five canonical cases passed. V1 selected A+B for 280 TND, V2 selected A for 160 TND, and the 100 TND case selected C for 90 TND. Zero budget or zero slots selected no visits. |
| `npm run typecheck` and `npm run build` | Both passed. The production build contains the redirect, both screens and the existing API routes. |
| `python scripts/dev02-browser.py` | Passed the 360 px farmer regression, including failed analysis recovery, review and correction, escaped input and idempotent submission. |
| `python scripts/dev03-browser.py` | Passed V1-to-V2, permission to decide, history, exact 48-hour expiry, stale decision rejection, retry and access checks. Automated browser interaction from V1 generation through V2 approval took 0.46 s. |
| `python scripts/dev04-browser.py` | Passed in Chromium `158.0.8127.38`. Checked both projector viewports, 360 px navigation, Arabic text, provenance, and one real report submission after two immediate clicks. |

The browser run loaded all resources from loopback and observed no uncaught browser errors. The fixture draft left A at 6 points. The farmer confirmation raised A to 10 and made B’s plan stale. Manager recalculation then moved the slot to A. The signature demo also verified approval with historical V1 preserved and D’s access still unconfirmed.

The Git audit covered the full staged tree and checked the browser bundle for the configured key. No credentials or SQLite files were present in the checkpoint. The development checkpoint is local.

## Presentation evidence

- [DEV03 V2 reference at 1280 × 720](dev04/00-dev03-v2-1280-reference.png)
- [Farmer entry](dev04/01-signalement.png)
- [Tunisian Arabic observation](dev04/02-observation-arabe-tunisien.png)
- [Interpretation with structured test-data label](dev04/03-interpretation-donnees-de-test.png)
- [Farmer confirmation](dev04/04-signalement-confirme.png)
- [Decision Room V1 at 1280 × 720](dev04/05-decision-room-v1.png)
- [Decision Room V2 at 1280 × 720](dev04/06-decision-room-v2.png)
- [Farm D escalation and access detail](dev04/07-escalade-oliveraie-d.png)
- [Approved V2 with historical V1](dev04/08-v2-approuve-historique-v1.png)

## Rehearsal and handoff

Build the app, reset the dedicated demo database, and start the production server with `GHAYTH_DB_PATH` set to `data/ghayth-demo.sqlite`. The rehearsal starts at the root URL. Generate V1 with 300 TND and two slots. Change capacity to one and recalculate to show V2. Acknowledge the urgent case and missing information before approval, then open history. [Commands and 85-second walkthrough](../README.md#rehearse-the-85-second-decision-room-demo)

The verified display measurements are from Chromium viewports. The physical projector and the presenter’s timing still need an on-site rehearsal. DEV05 can carry forward the tested setup and presentation assets, rehearse on the presentation laptop, and complete the genuine AI gate when quota is available.

## Outstanding live verification

DEV00-R2 remains open. The last observed Gemini result reported an exhausted daily quota with a reset around 09:00 WAT. DEV04 took place before that reset and made no live requests. The earlier genuine French and Tunisian Arabic extractions remain recorded. Live negation, the complete smoke suite, and genuine farmer-to-manager verification remain pending. The provider, model, extraction contract and eight-second deadline are unchanged. [Gemini verification record](DEV00.md)
