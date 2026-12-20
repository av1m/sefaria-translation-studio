# Batch translation for chapters and books, with sequential fallback

## Context

Chapter and Book translation can span dozens or hundreds of Segments. Calling `/api/draft` once per Segment works for single Refs, but for large sections it takes many sequential round trips and pays full per-token pricing. OpenAI, Anthropic, Google Gemini and OpenRouter all offer asynchronous Batch APIs priced roughly 50% lower, but each provider has a different request format, polling shape, result file layout and cancel endpoint. Some models or API tiers do not support batch at all, and a local setup may want to disable it.

## Decision

Translate chapters and books **batch-first**, with a narrow sequential fallback:

- **Engine** (`src/lib/batch-engine.ts`): `prepareBatch()` builds one provider request per item part using the same `assemblePrompt()` context pack as `/api/draft`. Requests carry custom IDs `r{itemIndex}_{partIndex}`, which map provider results back to items and draft parts (`mapProviderResults`, `countsFromResults`, `normalizeBatchCounts`). Provider adapters cover OpenAI (`/v1/files` + `/v1/batches`), Anthropic (`/v1/messages/batches`), Gemini (`:batchGenerateContent`) and OpenRouter (`/api/v1/batches`), normalizing their statuses, counts, result text and cancellation into `BatchJobStatus` / `BatchCounts`.
- **API route** `POST /api/batch` (`src/app/api/batch/route.ts`) supports actions `create`, `status`, `import`, `cancel` and `list`:
  - `create` accepts `{mode:"chapter"|"book", indexTitle, targetLanguage, items:[{ref, source, original?, contextPack?, targetLanguage}], llmConfig?}`, validates the LLM config with the shared resolver and returns `{job}`.
  - `status` polls the provider, stores new status/counts, and auto-fetches results once the job reaches a final status.
  - `import` returns `{items, job}` only when every item has a complete result; incomplete or not-yet-final jobs return HTTP 409 with the current job.
  - `cancel` marks `cancelRequested` and forwards cancellation to the provider, returning the normalized job.
  - `list` returns persisted job summaries.
- **Persistence** (`src/lib/batch-job-store.ts`): jobs are stored as JSON under `data/batch-jobs/` (override with `STUDIO_BATCH_JOBS_DIR`), written atomically via temp file + rename, with validated job IDs. Stored jobs include prompts/results but **never API keys**.
- **Fallback contract**: batch submission throws `BatchUnavailableError` when `STUDIO_DISABLE_BATCH=1` or when the provider rejects the batch request with HTTP 400, 404, 405 or 501 (an unsupported model or batch endpoint). The route maps that to HTTP 422 `{ error, code: "BATCH_UNAVAILABLE", fallback: true }`. Other provider failures (401/403 auth, network errors, 429 rate limits, 5xx) surface as 502 and **do not** trigger fallback.
- **UI** (`src/app/page.tsx`, `src/components/batch-panel.tsx`, `src/lib/batch-ui.ts`):
  - Chapter mode adds **Translate all** for translatable items (skipping Segments already translated in the target language). When saved local drafts exist, a modal asks whether to re-translate them or keep them and translate the rest; the chosen mode decides whether drafted items are included. Importing batch results fills the editable drafts and leaves saving to the existing **Save all**.
  - Book mode adds **Translate all**. It prepares items from the outline sections via `/api/sefaria`, skipping Segments whose target-language Sefaria translation exists and, in keep-existing mode, whose local `/api/version-file` copy is already saved, then submits one batch. The same draft-aware modal applies. Importing a finished book job saves each imported draft to the local Version file.
  - `BatchPanel` shows phase, provider/model, request counts and progress bar, current provider status, notices/errors, **Cancel** (preparation, batch polling/cancel, or sequential fallback) and **Import**. Polling uses `/api/batch` `status` every 5 s and retries up to 3 consecutive status failures.
  - On the 422 `BATCH_UNAVAILABLE` response only, the UI runs a cancellable sequential fallback using `/api/draft` (chapter: generate drafts into the existing cards, then **Save all**; book: generate and save each segment immediately). Imported/sequential results use the existing local file-save routes.

## Why

- Batch-first captures the provider discount and reduces request overhead for the chapter/book scale that benefits most, while keeping per-Segment translation synchronous in the normal Segment mode.
- Normalizing provider batch APIs behind one engine and job store keeps API routes and UI provider-agnostic; the browser only sees job IDs and normalized counts/statuses.
- Restricting fallback to the explicit 422 contract prevents unsupported batch requests from silently doubling cost on transient auth, network or rate-limit errors.
- Reusing the existing `/api/draft` prompt builder and `/api/version-file` save path keeps batch drafts consistent with single-segment drafts and preserves the local Version file format.
- Persisting job metadata/results server-side lets status/import/cancel calls work across multiple requests without keeping provider result URLs or keys in the browser, and without storing secrets on disk.

## Consequences

- Batch translation is asynchronous: results are not instant and depend on provider latency; the panel must be polled (every 5 s) and poll failures surface after 3 consecutive errors.
- `data/batch-jobs/` contains draft text and is gitignored like `data/versions/`; it is local state, not shared between machines.
- Provider batch availability varies by model/tier; in those cases the UI degrades to sequential generation.
- The sequential fallback is slower and priced at normal rates; this is only used when the batch API is explicitly unavailable.
