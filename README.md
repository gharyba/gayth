# GHAYTH Decision Room

GHAYTH helps organizations plan technical inspections across olive farms in Sfax. A farmer can report an observation in French or Tunisian Arabic. The farmer confirms the extracted evidence, local rules assess urgency and allocate visits, and the manager decides whether to approve the plan. DEV00 provides the two route placeholders and the verification scripts. [E01 architecture](https://chatgpt.com/library?file_id=libfile_0fdfefe1195081918019456095ffe879&account_id=personal) · [P01 wireframes](https://chatgpt.com/library?file_id=libfile_d7f7b0c34d888191995c8a539d2602dc&account_id=personal) · [DEV00 report](docs/DEV00.md)

## Run locally

Use Node.js 24 and run these commands from the repository root.

```powershell
npm ci
npm run check:env
npm test
npm run dev
```

Open `http://127.0.0.1:3000/signalement` or `http://127.0.0.1:3000/decision-room`. For a production-mode run, use `npm run build` followed by `npm start`. The environment check creates and removes its own temporary SQLite file. The scaffold has no persistent demo data to reset.

`app/` holds the App Router entries, `src/server/` holds the Gemini adapter and E01 validator, and `scripts/` holds the checks. The planned local database belongs under `data/`, which Git ignores.

## Run the live AI check

1. Obtain a Gemini API key with access and quota for `gemini-4-hydrogen`. [Gemini API keys](https://ai.google.dev/gemini-api/docs/api-key)
2. Copy `.env.example` to `.env.local` if it does not exist. Set `GEMINI_API_KEY` there and keep `GEMINI_MODEL=gemini-4-hydrogen`. Git ignores `.env.local`.
3. Run `npm run smoke:ai`. The command sends two bilingual cases, then four robustness cases if both pass. Each result includes the request status, latency, and any available token counts. Exit `0` means all cases passed, `1` means a request or validation failed, and `2` means configuration is missing or invalid.

After recording fresh passes for both mandatory cases, use `npm run smoke:ai -- --robustness-only` to retry the follow-up cases on their own.

The adapter uses Google’s Chat Completions compatibility endpoint with low reasoning, strict JSON Schema output and an eight-second request deadline. It validates the final message against the E01 contract and checks every quote against the source. [Gemini compatibility](https://ai.google.dev/gemini-api/docs/openai) · [Structured output](https://ai.google.dev/gemini-api/docs/structured-output)
