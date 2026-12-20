# Configuration

## Environment variables

Copy `.env.local.example` to `.env.local` at the project root and restart Studio after editing it.

| Variable | Default | What it stores |
|---|---|---|
| `LLM_PROVIDER` | — | Server-side provider: `openai`, `anthropic`, `gemini` or `openrouter`. |
| `LLM_MODEL` | — | Server-side model ID. OpenRouter IDs include the vendor prefix (e.g. `openai/gpt-4.1-mini`). |
| `LLM_API_KEY` | — | Server-side API key. Also enables **Use server settings (.env)** and the extension’s `+ Studio` requests. Leave blank to configure the browser from Settings instead. |
| `STUDIO_VERSIONS_DIR` | `data/versions/` | Saved translations grouped by index and language; each Version maps Sefaria Refs to drafts. The extension syncs JSON/CSV from this folder. |
| `STUDIO_BATCH_JOBS_DIR` | `data/batch-jobs/` | Job IDs, status and results from provider batch runs. These are working data; drafts enter a Version only when saved. Keep this folder separate from the Version folder. |
| `STUDIO_DISABLE_BATCH` | `0` | `1` forces sequential generation instead of trying the provider Batch API. |

Paths can be absolute or relative to the project root.

## LLM settings

In the web app, **Settings** chooses between two credential sources:

- **Use server settings (.env)** sends the mode only; the server resolves `LLM_PROVIDER`, `LLM_MODEL` and `LLM_API_KEY`.
- **Override on this browser** stores the custom provider, model and key in `localStorage` (`llmConfig`) and does not reuse the server key. It accepts any model ID.

Batch status, cancel and import use the selected credential source for the job’s provider. The extension’s `+ Studio` button sends no `llmConfig` and uses the server configuration.

## Local data

Version files live at `data/versions/{IndexTitle}__{lang}.json` (gitignored); override the folder with `STUDIO_VERSIONS_DIR`. Each Version maps Sefaria Refs to drafts in Sefaria import shape. `GET /api/version-files` lists the folder’s JSON/CSV files with their contents for the Chrome extension sync, and CSV export for handoff is available from the `/translations` library.

For example, `Bava_Metzia.79a.2` and `Bava Metzia 79a:2` address the same local Ref in a given language. New single-segment saves export the exact Ref. Older files may contain single-element arrays that could represent either a segment or a section with one child; check those CSV addresses before sending an export to Sefaria.

Batch jobs live at `data/batch-jobs/{id}.json` (gitignored; override with `STUDIO_BATCH_JOBS_DIR`). They contain prompt item inputs, provider batch ID, normalized status/counts and fetched results; API keys are never written to disk.
