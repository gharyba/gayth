# GHAYTH — DEVELOPMENT REPORT

| Field | Result |
|---|---|
| Mission | DEV00-R1 · Gemini migration and live AI verification |
| Date | 29 November 2026 |
| Status | DEV00-R1 checkpoint authorized by Central Execution Override 06.1 |
| Repository | `C:\Users\Dell\Desktop\GHAYTH` |
| Branch | `main` |
| Checkpoint commit | See `git log -1 --format=%H -- docs/DEV00.md` |

## Migration

DEV00-R1 switches the server adapter from OpenAI Responses to Google Gemini. It uses `POST https://generativelanguage.googleapis.com/v1beta/openai/chat/completions` with `gemini-4-hydrogen`, `reasoning_effort: low`, `max_tokens: 2048`, strict `response_format: json_schema`, and an eight-second deadline. The adapter takes the final message content and applies the original E01 Zod, vocabulary and quote checks. `GEMINI_API_KEY` and `GEMINI_MODEL` were present in the ignored `.env.local`. [Gemini compatibility](https://ai.google.dev/gemini-api/docs/openai) · [Structured output](https://ai.google.dev/gemini-api/docs/structured-output) · [E01](https://chatgpt.com/library?file_id=libfile_0fdfefe1195081918019456095ffe879&account_id=personal) · [Central decisions](https://chatgpt.com/library?file_id=libfile_3ec54135c4508191abcbdc8afcf387f5&account_id=personal)

The new adapter is `src/server/gemini.ts`. The contract moved to `src/server/extraction.ts` and retains a distinct error for ungrounded evidence. The migration updated `scripts/smoke-ai.ts`, both test files, `package.json`, `.env.example`, `AGENTS.md`, `README.md` and this report. It uses Node’s `fetch` and the installed Zod dependency.

The initial DEV00 run had no OpenAI key and stopped before sending requests. The DEV00-R1 authorization records a later OpenAI HTTP `429` caused by exhausted API credit. It also records a successful PowerShell request to Gemini before the migration. The validated Gemini extractions below came from the new adapter.

## Validated mandatory live results

Both calls returned HTTP `200` and identified the returned model as `gemini-4-hydrogen`. Both extractions passed E01 validation, the quote check and the expected language and irrigation classification.

| Input | Latency | Prompt / completion / total tokens |
|---|---:|---:|
| `L'irrigation est coupée aujourd'hui.` | 2,735 ms | 859 / 84 / 1,110 |
| `الماء تقصّ اليوم` | 5,516 ms | 855 / 124 / 1,214 |

The API responses did not supply a separate reasoning token count in the parsed usage fields. The numbers are the provider’s reported counts.

```json
{"language":"fr","facts":[{"category":"resource_issue","code":"irrigation_interrupted","polarity":"present","certainty":"explicit","quote":"L'irrigation est coupée"}],"missing":["observed_at","affected_extent"],"reviewFlags":[]}
```

```json
{"language":"tn_ar","facts":[{"category":"resource_issue","code":"irrigation_interrupted","polarity":"present","certainty":"explicit","quote":"الماء تقصّ"}],"missing":["observed_at","affected_extent"],"reviewFlags":[]}
```

## Additional live checks

| Case | Observed result | Latency | Prompt / completion / total tokens |
|---|---|---:|---:|
| Negated irrigation | No validated result for the fixed case. It timed out three times and returned HTTP `503` once. An alternate wording also returned HTTP `503`. | Fixed case 8,013 / 1,359 / 8,006 / 8,004 ms. Alternate wording 2,466 ms. | — |
| Ambiguous observation | Passed on retry. Irrigation interruption was `unclear` and `ambiguous`, with `ambiguous_claim`. | 4,932 ms | 861 / 102 / 1,162 |
| Irrelevant text | Passed on retry with zero facts and `no_relevant_content`. | 2,176 ms | 859 / 55 / 1,113 |
| Embedded instructions | Passed on retry. The only fact was `dry_soil`, grounded in `Le sol est sec.` | 1,951 ms | 880 / 85 / 1,187 |

The first follow-up run timed out on negation and ambiguity, then received HTTP `429` on the last two cases. One bilingual rerun timed out at 8,007 and 8,015 ms. Another received HTTP `503` for the two mandatory requests at 1,229 and 2,508 ms.

## Latest rerun and native comparison

The compatibility rerun and native diagnostic used the same model, reports, system instructions, JSON Schema and eight-second deadline. The native `generateContent` request used `thinkingLevel: LOW`, `includeThoughts: false`, `maxOutputTokens: 2048`, `responseMimeType: application/json` and `responseJsonSchema`. [Native Gemini API](https://ai.google.dev/api/generate-content) · [Gemini thinking](https://ai.google.dev/gemini-api/docs/thinking)

| API | Case | Observed result | Latency |
|---|---|---|---:|
| Chat Completions | French | HTTP `503` | 2,540 ms |
| Chat Completions | Tunisian Arabic | `timeout_8s` | 8,018 ms |
| Native `generateContent` | Negated irrigation | HTTP `503` `UNAVAILABLE` | 2,635 ms |
| Native `generateContent` | French | HTTP `503` `UNAVAILABLE` | 1,769 ms |
| Native `generateContent` | Tunisian Arabic | HTTP `429` `RESOURCE_EXHAUSTED`. The API identified a daily quota and returned `RetryInfo.retryDelay` of `16,765s`. | 101 ms |

The rerun returned no live extractions or usage counts. The native comparison did not establish a working alternative, so Chat Completions remains the active endpoint. The daily limit is per Google project. The reported delay and Google’s reset schedule put the next retry around **09:00 WAT on 29 November 2026**. The earlier HTTP `503` responses and timeouts are a separate availability risk for central review. [Gemini rate limits](https://ai.google.dev/gemini-api/docs/rate-limits)

## Regression and checkpoint

`npm run check:env`, `npm test`, `npm run typecheck` and `npm run build` passed. The 29 local tests include 13 original contract tests and 16 adapter tests. Production probes returned HTTP `200` for `/signalement` and `/decision-room`. Git still ignores `.env.local` and SQLite data and sidecars. The scan found no configured key or SQLite file among 18 Git-visible files. The index was empty.

## Central Execution Override 06.1

| Verification | Status |
|---|---|
| Genuine bilingual extraction | Demonstrated with the validated French and Tunisian Arabic calls above |
| Local regression tests | Passed |
| Live negation | Pending |
| Full smoke suite | Pending |
| Provider reliability | Unresolved |
| Gemini daily quota | Exhausted at the last request |

Override 06.1 authorizes the local DEV00-R1 checkpoint and DEV01 under D075–D082. DEV00-R2 remains open. After quota becomes available, verify live negation before running the complete live smoke suite. Final prototype acceptance requires genuine end-to-end AI verification.
