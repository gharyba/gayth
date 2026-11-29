# GHAYTH Decision Room

GHAYTH helps organizations plan technical inspections across olive farms in Sfax. A farmer can report an observation in French or Tunisian Arabic, check the extracted evidence, and correct it before submitting. The planner uses the confirmed evidence to recommend visits for manager approval. [E01 architecture](https://chatgpt.com/library?file_id=libfile_0fdfefe1195081918019456095ffe879&account_id=personal) · [P01 wireframes](https://chatgpt.com/library?file_id=libfile_d7f7b0c34d888191995c8a539d2602dc&account_id=personal) · [DEV00 report](docs/DEV00.md)

## Run locally

Use Node.js 24 and run these commands from the repository root.

```powershell
npm ci
npm run check:env
npm test
npm run dev
```

Open `http://127.0.0.1:3000/signalement`, select a farm, and enter an observation. Choose **Saisie manuelle** to report without Gemini. Observation dates use the time in Tunis, and the form displays the simulated round clock. `/decision-room` serves the manager placeholder. For a production-mode run, use `npm run build` followed by `npm start`. [DEV02 report and screenshots](docs/DEV02.md)

`src/domain/` holds the deterministic planner and four fictional farms. `src/server/foundation.ts` connects the engine to SQLite and exposes planning, report, and decision operations. It initializes `data/ghayth.sqlite` on first use. Git ignores the database and sidecars. [DEV01 report](docs/DEV01.md)

Run `npm run demo:engine` to reproduce the canonical scenarios in memory. The command starts with the same fixture each time. `npm test` exercises the foundation, reporting APIs, and provider adapter offline.

To reproduce the 360 px browser test, build the app and use Python with Playwright and a local Chromium or Chrome executable. The script starts and stops the production server, uses a temporary SQLite database, and blocks outbound API calls. Pass `--chrome` if your executable differs from the Windows Chrome default.

```powershell
npm run build
python scripts/dev02-browser.py --evidence (Join-Path ([IO.Path]::GetTempPath()) 'ghayth-dev02-evidence')
```

## Run the live AI check

1. Obtain a Gemini API key with access and quota for `gemini-4-hydrogen`. [Gemini API keys](https://ai.google.dev/gemini-api/docs/api-key)
2. Copy `.env.example` to `.env.local` if it does not exist. Set `GEMINI_API_KEY` there and keep `GEMINI_MODEL=gemini-4-hydrogen`. Git ignores `.env.local`.
3. Once legitimate quota is available and the pending live negation case has been checked, run `npm run smoke:ai`. The command sends two bilingual cases, then four robustness cases if both pass. Each result includes the request status, latency, and any available token counts. Exit `0` means all cases passed, `1` means a request or validation failed, and `2` means configuration is missing or invalid.

After recording fresh passes for both mandatory cases, use `npm run smoke:ai -- --robustness-only` to retry the follow-up cases on their own.

The adapter uses Google’s Chat Completions compatibility endpoint with low reasoning, strict JSON Schema output and an eight-second request deadline. It validates the final message against the E01 contract and checks every quote against the source. [Gemini compatibility](https://ai.google.dev/gemini-api/docs/openai) · [Structured output](https://ai.google.dev/gemini-api/docs/structured-output)
