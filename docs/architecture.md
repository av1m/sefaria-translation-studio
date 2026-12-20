# Architecture

Sefaria Translation Studio is a Next.js App Router app. The UI is a client component in `src/app/page.tsx`. Server routes under `src/app/api/` proxy Sefaria and call the LLM so API keys and upstream requests stay off the browser (except an optional key in `localStorage` for Settings).

## Modules

| Module | Location | Role |
|--------|----------|------|
| `parseRef` | `src/lib/parse-ref.ts` | Turn a Sefaria URL or raw Ref into a normalized Ref and index title |
| `SefariaClient` | `src/lib/sefaria-client.ts` | Read-only Sefaria API (`v3/texts`, versions, translations, shape) |
| `IndexOutline` | `src/lib/index-outline.ts` | Walk a book’s section tree via `next` and optional `shape` child counts |
| `DraftEngine` | `src/lib/draft-engine.ts` | Build the XML context pack and call OpenAI, Anthropic, Gemini, or OpenRouter |
| `LlmProviders` | `src/lib/llm-providers.ts` | Shared provider list, model suggestions and defaults, API key placeholders, provider validation |
| `LlmConfig` | `src/lib/llm-config.ts` | Resolve provider/model/API key from request `llmConfig` with `.env.local` fallback (`resolveApiKeyForProvider` for stored batch jobs) |
| `TargetLanguages` | `src/lib/target-languages.ts` | Supported target languages (`fr/es/de/it/pt`) and alias normalization |
| `BatchEngine` | `src/lib/batch-engine.ts` | Provider Batch API adapters (submit/status/results/cancel), prompt assembly per item part, result mapping and status/count normalization |
| `BatchJobStore` | `src/lib/batch-job-store.ts` | Persist batch job metadata/results as atomic JSON files under `data/batch-jobs/` (no API keys) |
| `BatchUi` | `src/lib/batch-ui.ts`, `src/components/batch-panel.tsx` | Batch phase/state types and progress/cancel/import/dismiss panel |
| `SefariaCommentaries` | `src/lib/sefaria-commentaries.ts`, `src/app/api/commentaries/route.ts` | Read-only linked commentary graph streamed as NDJSON with depth/work filtering, pacing, limits and cancellation |
| `CommentaryClient` | `src/lib/commentary-client.ts`, `src/components/commentary-options.tsx`, `src/components/commentary-status.tsx` | Pre-Load commentary selection, NDJSON stream consumption, saved-draft lookup, commentary ordering/nesting and progress/warning UI |
| `StudioItems` | `src/lib/studio-items.ts`, `src/components/studio-item-card.tsx` | Shared fragment/commentary item state, per-Index keys and mixed item cards/Version-file helpers |
| `TranslateAll` | `src/lib/translate-all.ts`, `src/components/translate-all-modal.tsx` | Default draft-aware scope summary, keep-existing vs re-translate selection, and the confirmation modal used by Segment, Chapter and Book |
| `VersionFileStore` | `src/lib/version-file-store.ts` | Read/write local Version JSON and CSV export |
| Chrome extension | `extension/` | Adds a Preview step only: popup manager + content script that overlays loaded Version files on the Sefaria reader and adds an on-demand translate-request button |

## API routes

- `GET /api/sefaria` — proxy to `www.sefaria.org/api/…`
- `POST /api/draft` — generate a Draft from Source + context pack
- `POST /api/commentaries` — accepts `{refs, maxDepth?, includeNested?, works?}` (`maxDepth` 1–8; `includeNested:false` maps to 1; up to 50 case-insensitive `works` filters matched against commentary Index titles) and streams `application/x-ndjson` events (`link`, `commentary`, `warning`, `progress` with `completedRoot`, `done`). The Studio Load flow consumes this stream into normal loaded commentary items; there is no standalone JSON archive. Exports share upstream pacing and Sefaria's `Retry-After` cooldown, cap concurrent exports at 3, enforce lookup/size limits, and abort in-flight requests when the reader cancels.
- `GET /api/llm-settings` — server provider, model and whether a key is configured; never returns the key
- `POST /api/batch` — batch translation jobs: `create`, `status`, `import`, `cancel`, `list`. `create` validates `{mode:"chapter"|"book", indexTitle, targetLanguage, items, llmConfig?}`, prepares requests per item part, submits to the provider Batch API and stores the job. Each item may include its own `indexTitle` (preserved through `itemResults`/`status`/`import`) so mixed fragment and commentary saves route to the right Version file. `status` polls and auto-fetches results on final status; `import` returns complete `items` + `job` (409 if not complete); `cancel` forwards cancellation and marks the job. When batch is disabled (`STUDIO_DISABLE_BATCH=1`) or the provider rejects the batch endpoint with HTTP 400/404/405/501, `create` returns HTTP 422 `{error, code:"BATCH_UNAVAILABLE", fallback:true}`; auth/network/rate-limit provider errors return 502 without fallback.
- `POST /api/translate-request` — extension request flow: `{ref, targetLanguage, llmConfig?}`. Returns `alreadyExists` if the local Version file already has the Segment; otherwise resolves LLM config, prefers English helper as source (with Hebrew original) else the Hebrew source, builds previous-Segment and French glossary context, generates one draft via `generateDraft` and saves it through `VersionFileStore`. 422 if no source Version exists.
- `GET|POST /api/version-file` — load or append to a local Version file
- `GET /api/version-files` — list the local Version folder (`data/versions` or `STUDIO_VERSIONS_DIR`) with file contents for the Chrome extension sync
- `GET /api/outline` — section tree for book mode
- `GET|POST /api/glossary` — read or extend the hand-maintained glossary

## Local data

Version files live at `data/versions/{IndexTitle}__{lang}.json` (gitignored); set `STUDIO_VERSIONS_DIR` in `.env.local` to use another folder. Each save appends segments in Sefaria import shape. CSV download uses the same metadata rows Sefaria expects plus `Ref,text`. `VersionFileStore.list()` reads non-hidden `.json`/`.csv` files (flat) for `GET /api/version-files`; the Chrome extension polls that route to mirror the folder in `chrome.storage.local` without manual uploads.

An index and target language select the local Version, and a normalized Sefaria Ref identifies a draft within it. Reader URLs and dotted Refs map to the same stored Ref. Existing entries keep their key and shape. Studio serializes writes per Version within one server process and publishes updates by atomic rename; keep one Studio writer per folder.

Batch jobs live at `data/batch-jobs/{id}.json` (gitignored); set `STUDIO_BATCH_JOBS_DIR` in `.env.local` to override. They contain prompt item inputs, provider batch ID, normalized status/counts and fetched results; API keys are never written to disk.

In the web app, Settings chooses either `.env.local` or a browser override. Server mode sends the mode only; the server resolves `LLM_PROVIDER`, `LLM_MODEL` and `LLM_API_KEY`. Override mode stores the custom provider, model and key in `localStorage` (`llmConfig`) and does not reuse the server key. Batch status/cancel/import use the selected credential source for the job's provider. The extension request button sends no `llmConfig` and uses the server configuration.

## Chrome extension (local preview)

`extension/` is a standalone Manifest V3 Chrome extension with no build step. `background.js` is a service worker that, when folder sync is enabled, fetches `GET /api/version-files` from the local Studio server (only localhost/127.0.0.1 are allowed) on boot, every ~30 s via `chrome.alarms`, and on demand; `lib/folder-sync.js` parses the listing and `lib/storage.js` (`applyFolderSync`) reconciles it into `chrome.storage.local` while preserving manual uploads, IDs and disabled states. The popup configures the Studio URL and shows sync status. `content.js` matches `.segment[data-ref]` elements across all Sefaria reader panels (base text and `with=Commentary` commentary/source panels) against the stored files using `lib/matching.js` and replaces `.contentSpan.translation` for matched Refs (forcing the slot visible when `.segment.heOnly` hides it for an untranslated commentary). A `MutationObserver` re-applies overlays after SPA navigation or React re-renders. No panel is injected into Sefaria pages: the native toolbar popup is the only control surface. It only affects local display; Sefaria data is never modified. See [extension.md](extension.md), ADR [0005](adr/0005-extension-dom-overlay.md) and ADR [0006](adr/0006-extension-folder-sync-via-studio-api.md).

For untranslated segments (no local match and no target-language Sefaria translation), `content.js` also appends `.sts-request-btn` inside `.segmentText` (skipped on Hebrew-only `.readerPanel.hebrew` panels, locally matched segments, target-language Sefaria translations, and when the extension is disabled). Target language resolves from the preferred language cookie/setting, then page analysis language, then `fr` (limited to `fr/es/de/it/pt`). The button shows `+ Studio` → `…` (pending) → `✓` (success) or `↻ Studio` (error, click retries), ignores duplicate clicks and never changes Sefaria text. The service worker proxies `sts:translate-request` to local `POST /api/translate-request` with `{ref, targetLanguage}` (180 s timeout); on success `content.js` sends `sts:sync-now` to force a folder sync (even when auto-sync is off) and rescans so the saved draft appears. See ADR [0008](adr/0008-extension-translate-request-button.md).

Reader tabs select files using title lists derived from stored Refs, then cache the selected files’ segment indexes. Every panel contributes its own rendered Refs, including commentaries on commentaries. Studio keeps JSON as its local Version format: SQLite in Studio would help with offline corpus queries and traversing a stored commentary graph, but would not remove the extension’s need to select relevant data per page.

Sefaria itself stores [text Versions](https://github.com/Sefaria/Sefaria-Project/blob/fb38c4498b4eada3da2010dc75c506cef95d726a/sefaria/model/text.py#L1450-L1494) and [links between Refs](https://github.com/Sefaria/Sefaria-Project/blob/fb38c4498b4eada3da2010dc75c506cef95d726a/sefaria/model/link.py#L21-L47) separately in MongoDB. JSON is an API and export format.

## Commentary workflow

Before clicking Load in Segment, Chapter, or Book mode, `CommentaryOptions` captures whether linked commentaries are included, the `maxDepth` level (1–8), and optional comma-separated works filters. At Load time the page snapshots that selection, streams `/api/commentaries`, loads local saved Version segments for every discovered commentary Index via `/api/version-file`, and builds ordered `StudioItemState` items with `kind:"commentary"`, `level`, anchor refs, and `indexTitle`. Direct commentaries are grouped after their fragment by display order; nested commentaries follow their parent and inherit its root anchor. Partial results from cancelled/rate-limited runs are retained with warnings.

Fragment and commentary items share one list model in Chapter, while Segment shows the fragment UI plus distinct commentary cards and Book shows the outline plus loaded commentary cards. Every item carries its own `indexTitle`; translate actions call `/api/draft`, save actions call `POST /api/version-file` with that item's Index title, and **Save all** loops over unsaved items. CSV export per Index (Sefaria single-Index format) is on the **Translations** library (`/translations`), not on the workspace toolbar; mixed fragment + commentary saves still route by each item's `indexTitle`.

## Batch translation UI

Chapter mode's **Translate all** prepares translatable items and Chapter/Book import flows feed the existing Save all or save imported drafts via `/api/version-file`, using each item's `indexTitle`. Book mode's **Translate all** walks the outline, fetching Sefaria target translations and local saved segments to collect fragment gaps, then appends loaded commentary items before submitting one batch; preparation shows progress and is cancellable. Saved local drafts load by default in all three modes. When drafts already exist, **Translate all** opens a modal offering **re-translate** (regenerate every translatable item and replace its draft) or **keep existing** (skip drafted items and translate the rest); the choice drives both the sequential and batch paths. `BatchPanel` displays provider/model, counts/progress, notices/errors, cancellation and import; polling runs every 5 s and stops after 3 consecutive status failures. On the explicit 422 `BATCH_UNAVAILABLE` contract only, the client falls back to cancellable sequential `/api/draft` generation (chapter drafts await Save all; book saves immediately), saving each item into its own Index Version file. See ADR [0007](adr/0007-batch-translation-with-sequential-fallback.md).

## Further reading

- Documentation index: [docs/README.md](README.md)
- Getting started: [getting-started.md](getting-started.md)
- User guide: [user-guide.md](user-guide.md)
- Configuration: [configuration.md](configuration.md)
- Domain terms: [context.md](context.md)
- Product decisions: [adr/](adr/)
- Background research: [research/](research/) — [Sefaria reader internals](research/sefaria-extension-internals.md), [extension data contract](research/extension-data-contract.md)
- Chrome extension: [extension.md](extension.md)
