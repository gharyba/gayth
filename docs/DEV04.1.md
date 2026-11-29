# GHAYTH DEV04.1 development report

| Field | Value |
|---|---|
| Mission | Authentication and interactive agricultural priority map |
| Date | 29 November 2026 |
| Status | Local acceptance passed. Genuine end-to-end AI verification pending. |
| DEV04 baseline | `ac7b730f371004e0a8d1425640378bc276df5e00` |
| DEV04.1 checkpoint | `git log -1 --format=%H -- docs/DEV04.1.md` |

The approved extension adds local role authentication and a map inside the Decision Room. The P02 identity, E01 scoring and planner, and two product screens carry over from DEV04. [DEV03](DEV03.md) · [DEV04](DEV04.md)

## Login and role boundaries

`/login` uses the approved Le ghayn mark and slogan. `AGRICULTEUR` opens `/signalement` and can analyze and submit a report for any of the four fictional farms. `RESPONSABLE` opens `/decision-room` and can review evidence, check access, change resources, and decide on a plan. The server checks the role on both product pages and all six product APIs. Unauthenticated API requests return `401`; a signed-in account with the wrong role receives `403`. The loopback and origin checks still apply.

`npm run demo:accounts` generates independent passwords and stores the scrypt hashes in ignored local configuration. The workspace accounts were provisioned with random values. The operator’s sign-in details are outside the repository in a protected Windows user directory. The login endpoint returns generic feedback and limits attempts on loopback. The server holds opaque sessions for two hours, clears them on restart, and revokes a token on logout. Cookies are `HttpOnly`, `SameSite=Strict`, and `Secure` for HTTPS. [Node.js scrypt](https://nodejs.org/api/crypto.html#cryptoscryptpassword-salt-keylen-options-callback) · [Next.js cookies](https://nextjs.org/docs/app/api-reference/functions/cookies)

## Cartographie des priorités

The map opens inside `/decision-room`. The SVG and all four olive-farm positions are local and fictional. Each halo represents one farm’s priority. The map lists the score or uncertainty range, intervention cost, eligibility, evidence freshness, plan outcome, and follow-up. Selecting a farm opens its existing evidence. At 1,500 px and wider the map and list appear together. At smaller widths the toggle switches views, and selecting a marker returns to the list and focuses the evidence. The map starts closed to preserve the projection layout.

The map uses the engine’s bands. Known scores from 8 to 10 are red, 5 to 7 are amber, and 0 to 4 are green. Gray indicates an unresolved range when the known score has yet to reach 8. A range whose lower bound is already 8 or above remains red. These are display rules. The map reads eligibility and priority from the current farm evaluations. When a plan is stale, its outcomes and escalations are labeled as belonging to the last plan.

## Verification

| Check | Observed result |
|---|---|
| `npm test` | 85 passed, 0 failed with outbound server fetch blocked. The five new tests covered credential provisioning, invalid sign-in, failed-attempt limiting, session expiry, cookie flags, role policy and logout revocation. |
| `npm run check:env`, `npm run typecheck`, `npm run build` | Passed on Node.js `24.19.0` and SQLite `3.53.3`. The production build includes `/login`, the role-based root redirect and the protected routes. |
| `npm run demo:engine` | The five canonical scenarios preserved their selections and costs. |
| Workspace account check | Both generated accounts signed in against the production server using the local hash file. After logout, replaying either cookie was redirected to `/login`. |
| `python scripts/dev02-browser.py`, `python scripts/dev03-browser.py`, `python scripts/dev04-browser.py` | All passed with authenticated test sessions in production Chromium `158.0.8127.38`. Farmer submission, manager approval, history, expiry, retry and access checks passed. |
| `python scripts/dev04-1-browser.py` | Passed in the same Chromium version. Verified role redirects, invalid login, unauthenticated and wrong-role APIs, revoked-cookie replay, four map pins, keyboard evidence access, and no off-origin resource requests or uncaught page errors. |

The map matched the server scores, costs, eligibility, evidence freshness and plan outcomes. V2 kept A selected and B admissible but deferred, with 140 TND and zero slots remaining. D stayed urgent and outside the plan. Replanning changed the outcomes while the urgency scores held. In the report scenario, a labeled structured draft left A at 6. The real farmer submission raised A to 10, invalidated the old approval and moved the slot from B to A on recalculation.

With the map closed, the lowest required V2 element was at 693 px in a 1280 × 720 viewport and 740 px at 1920 × 1080. The staged Git tree and production browser assets passed the credential and SQLite file audit.

## Presentation evidence

- [Login](dev04-1/01-connexion.png)
- [Farmer reporting](dev04-1/02-signalement.png)
- [Decision Room with map](dev04-1/03-decision-room-carte.png)
- [Farm D evidence](dev04-1/04-preuves-oliveraie-d.png)
- [V1 map](dev04-1/05-carte-v1.png)
- [V2 map](dev04-1/06-carte-v2.png)
- [Priority after farmer confirmation](dev04-1/07-priorite-mise-a-jour.png)

## Remaining limits

Authentication serves one loopback server with two demo accounts. The farmer’s access to all four farms is a demo policy. Sessions and attempt limits reset with the process. The schematic map uses fictional positions and illustrative visit-priority scores.

DEV00-R2 remains open. DEV04.1 made no live Gemini requests. Live negation, the complete smoke suite and genuine report-to-planning verification are still pending. The extraction provider, structured contract and eight-second deadline remain as recorded in DEV00. [Gemini verification record](DEV00.md)
