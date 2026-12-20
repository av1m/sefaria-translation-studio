# Chrome extension adds an on-demand translate-request button

## Context

The Chrome extension previews translations already saved in the local Version folder (or manually loaded files), but it deliberately leaves Sefaria untouched for Segments without a translation. When a reader sees an untranslated Segment, asking Studio to draft it previously meant leaving Sefaria, pasting the Ref in Studio, generating a draft and waiting for the next folder sync. The extension must remain local-preview only: no panel in Sefaria pages, no writes to Sefaria, and the native toolbar popup remains the control surface.

## Decision

Add one small in-page control, `.sts-request-btn`, as the only permitted addition besides the `Studio …` badge and translation overlay:

- **Where it appears** (`extension/content.js`): a button is appended inside `.segmentText` (fallback `.segment`) of each `.segment[data-ref]` where no local translation matches the Segment and Sefaria shows no translation in the resolved target language. It is skipped on Hebrew-only panels (`.readerPanel.hebrew` without `.bilingual`, e.g. `?lang=he` or `lang2=he`), on locally matched Segments, on Segments whose Sefaria `.contentSpan.translation` is already in the target language, and when the extension is globally disabled. Commentary `.segment.heOnly` slots (untranslated in an English/non-Hebrew panel) still receive the button because the host `.segmentText` is visible.
- **Target language**: resolved by `FS.resolveRequestLanguage(preferredLanguage, analysis.language)` in `extension/lib/folder-sync.js`: the preferred Sefaria language cookie/setting if it maps to a supported Studio target (`fr`, `es`, `de`, `it`, `pt`), otherwise the page analysis language if supported, otherwise `fr`. Codes and full names (including accented/native names) are normalized.
- **Button lifecycle**: idle shows `+ Studio` (tooltip/aria-label "Demander une traduction en <lang> au Studio local"). Click sends a message to the service worker; while pending the button is disabled with `…` and `aria-busy="true"`; on success it shows `✓` and disables itself; on error it shows `↻ Studio` with a tooltip containing the Studio error and invites a click to retry. Duplicate clicks while pending or after success are ignored. Sefaria's text is never modified by the button.
- **Service worker proxy** (`extension/background.js`): handles `sts:translate-request`, reads the configured Studio URL through `FS.requestUrl()` (same localhost/127.0.0.1-only validation as folder sync), `POST`s `{ref, targetLanguage}` to `/api/translate-request` with a 180 s timeout, and returns `{ok:true,data}` or `{ok:false,error}`. It sends no LLM configuration; Studio uses its `.env.local` fallback (`LLM_PROVIDER`/`LLM_MODEL`/`LLM_API_KEY`) unless a config is supplied through the route body by another client. On success, `content.js` sends `sts:sync-now` to force a folder sync even when automatic sync is disabled, then schedules a rescan so the newly saved draft replaces the Segment.
- **Studio route** `POST /api/translate-request`: returns `alreadyExists` if the local Version file already has the Segment; otherwise resolves LLM config (`resolveLlmConfig`), fetches Sefaria source/helper via `SefariaClient`, prefers the English helper as source with the Hebrew/Aramaic/Yiddish original passed as `original` when available (else uses the Hebrew source), builds previous-Segment context and French glossary context, calls `generateDraft()` and saves to the Version file via `VersionFileStore`. It returns 422 if no source Version exists for the Ref, 502 for Sefaria/LLM failures, and `{success, alreadyExists:false, ref, indexTitle, targetLanguage, drafts, saved:true}` on success.
- **No page panel**: the popup remains the only settings/control UI; the button is a small inline affordance next to the Segment text.

## Why

- It closes the loop inside Sefaria: the reader can request a draft for a specific Ref without leaving the page, and the saved draft appears via the same folder sync used for previews.
- Running the LLM call through the local Studio server keeps network access to Sefaria and the LLM off the extension page and avoids exposing API keys in content scripts.
- Reusing Studio's server-side draft resolution (source/helper selection, previous-Segment and glossary context) keeps requested drafts aligned with Studio's editorial workflow.
- Sending nothing but the Ref and target language from the extension keeps the request minimal and avoids storing or transmitting LLM keys from the content script.

## Consequences

- The request button requires the local Studio server to be running, reachable on localhost/127.0.0.1, and configured with a usable LLM fallback in `.env.local`; without it, requests fail with a retryable error state.
- Requests are synchronous single-Segment generations with a 180 s client timeout; chapter/book batch translation remains in Studio's Chapter/Book modes.
- The button's visibility depends on Sefaria's reader DOM and the same selectors as the overlay; changes to `.segment[data-ref]`, `.segmentText` or `.contentSpan.translation` require updating `content.js`/`content.css`.
- Successful requests force a sync even when automatic sync is off; this is intentional so the saved Studio draft appears immediately in the open reader.
