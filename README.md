# GHAYTH Decision Room

GHAYTH helps organizations plan technical inspections across olive farms in Sfax. A farmer can report an observation in French or Tunisian Arabic, check the extracted evidence, and correct it before submitting. The planner uses the confirmed evidence to recommend visits for manager approval. [E01 architecture](https://chatgpt.com/library?file_id=libfile_0fdfefe1195081918019456095ffe879&account_id=personal) · [P01 wireframes](https://chatgpt.com/library?file_id=libfile_d7f7b0c34d888191995c8a539d2602dc&account_id=personal) · [DEV00 report](docs/DEV00.md)

## Run locally

Use Node.js 24 and run these commands from the repository root.

```powershell
npm ci
npm run demo:accounts
npm run check:env
npm test
npm run dev
```

Run `npm run demo:accounts` once in a private terminal on a new checkout. It creates random passwords for `agriculteur` and `responsable` and displays them once. Save them in a password manager. Git ignores `.secrets/demo-credentials.json`, which contains only the password hashes. Setup preserves existing accounts.

Open `http://127.0.0.1:3000` to sign in. The farmer account can report observations on the four fictional farms. Use **Saisie manuelle** to report offline. Observation dates use Tunis time, and the form displays the simulated round clock. On the receipt, **Changer de rôle** signs out. Sign in as `responsable` to review the observation, plan visits and open **Cartographie des priorités**. For production mode, use `npm run build` followed by `npm start`. [Farmer workflow](docs/DEV02.md) · [Manager workflow](docs/DEV03.md) · [DEV04.1 authentication and map](docs/DEV04.1.md)

`src/domain/` holds the deterministic planner and four fictional farms. `src/server/foundation.ts` connects the engine to SQLite and exposes planning, report, and decision operations. It initializes `data/ghayth.sqlite` on first use. Git ignores the database and sidecars. [DEV01 report](docs/DEV01.md)

Run `npm run demo:engine` to reproduce the canonical scenarios in memory. `npm test` exercises the foundation, both sets of APIs, and the provider adapter offline.

To reproduce the browser tests, build the app and use Python with Playwright and a local Chromium or Chrome executable. Each script manages the production server, uses a temporary SQLite database, and blocks outbound API calls. Pass `--chrome` if your executable differs from the Windows Chrome default.

```powershell
npm run build
python scripts/dev02-browser.py --evidence (Join-Path ([IO.Path]::GetTempPath()) 'ghayth-dev02-evidence')
python scripts/dev03-browser.py --evidence (Join-Path ([IO.Path]::GetTempPath()) 'ghayth-dev03-evidence')
python scripts/dev04-browser.py --evidence (Join-Path ([IO.Path]::GetTempPath()) 'ghayth-dev04-evidence')
python scripts/dev04-1-browser.py --evidence (Join-Path ([IO.Path]::GetTempPath()) 'ghayth-dev041-evidence')
```

## Rehearse the 85-second Decision Room demo

Stop the local server before resetting. From the repository root, run the following commands. `demo:reset` clears prior reports, plans, and decisions in `data/ghayth-demo.sqlite` and restores the four fictional farms, simulated weather, and round clock. The regular development database is separate. Both screens use the path set in the shell that starts the server.

```powershell
npm run build
npm run demo:reset
$env:GHAYTH_DB_PATH = Join-Path $PWD.Path 'data/ghayth-demo.sqlite'
npm start
```

Sign in as `responsable` before starting the timer. Sessions expire after two hours and a server restart clears them. The map opens on demand, so the farm list remains the first view for the timed walkthrough.

1. **0–25 s.** Select **Générer le plan**. V1 uses 280 of 300 TND and both slots for A and B. Point out that D is urgent and its access is unconfirmed. Approve V1 if you want its approval to remain visible in history.
2. **25–55 s.** Leave the budget at 300 TND, set **Créneaux de visite** to `1`, and select **Recalculer le plan**. V2 uses 160 TND for A. Point out **140 TND restants**, **0 créneau disponible**, and **Oliveraie B — Différée**. B remains admissible and A takes the only slot.
3. **55–85 s.** Open **Approuver V2**, acknowledge D’s case and the missing access information, then confirm. D’s access still requires verification. Open **Historique des versions** to show the decisions.

Stop the server and run `Remove-Item Env:GHAYTH_DB_PATH` in that shell to use the default database next time.

## Run the live AI check

1. Obtain a Gemini API key with access and quota for `gemini-4-hydrogen`. [Gemini API keys](https://ai.google.dev/gemini-api/docs/api-key)
2. Copy `.env.example` to `.env.local` if it does not exist. Set `GEMINI_API_KEY` there and keep `GEMINI_MODEL=gemini-4-hydrogen`. Git ignores `.env.local`.
3. Once legitimate quota is available, run `npm run smoke:ai -- --negation-only` to send the pending negation case once. If quota remains available, run `npm run smoke:ai`. The full command sends two bilingual cases, then four robustness cases if both pass. Each result includes the request status, latency, and any available token counts. Exit `0` means the requested cases passed, `1` means a request or validation failed, and `2` means configuration is missing or invalid.

After recording fresh passes for both mandatory cases, use `npm run smoke:ai -- --robustness-only` to retry the follow-up cases on their own.

The adapter uses Google’s Chat Completions compatibility endpoint with low reasoning, strict JSON Schema output and an eight-second request deadline. It validates the final message against the E01 contract and checks every quote against the source. [Gemini compatibility](https://ai.google.dev/gemini-api/docs/openai) · [Structured output](https://ai.google.dev/gemini-api/docs/structured-output)
