# User guide

## What it does

1. Paste a Sefaria URL or Ref (`Genesis 1:1`, `https://www.sefaria.org.il/Berakhot.2a.3`).
2. Detect a **Gap**: no translation yet in the chosen target language at that segment.
3. Show **Source** (Hebrew/Aramaic/Yiddish, RTL) beside **Helper** (English by default) and an editable **Draft**.
4. Generate a draft with a configurable LLM. If English exists, the model translates from English and checks names/terms against the original.
5. Save locally as a Sefaria-shaped **Version file** (JSON + CSV export), one file per index and language.
6. Work at three grains: **Segment**, **Chapter/section**, or **Book** (section tree). Before loading, optionally include linked Sefaria **commentaries** (direct or nested levels, optionally filtered to chosen works); commentaries load alongside fragments, translate like fragments, and save into their own Index Version files.
7. Translate chapters or whole books with **Translate all**: gaps are submitted to the provider’s Batch API (~50% cost), with progress, cancel, import and save; if the provider batch API is unavailable, the app falls back to sequential `/api/draft` generation. When saved drafts already exist, a modal asks whether to re-translate them or keep them and translate the rest.
8. Preview saved translations directly in the Sefaria reader with the bundled Chrome extension (`extension/`), including an inline `+ Studio` button on untranslated segments that asks the local Studio to generate and save a draft.

Nothing is published automatically. A draft in the Version file is still a draft until a fluent human reviews it.

## Target languages (v1)

French, Spanish, German, Italian, Portuguese. Glossary matching is French-only for now.

Drafts are intended **CC0** so they can be donated if Sefaria’s licensing allows.

## Saved drafts and Translate all

Saved local drafts load by default in Segment, Chapter and Book, so an existing translation is shown immediately instead of requiring a manual **Use saved draft** step. **Translate all** is available on every page; when local drafts already exist it opens a modal to either re-translate them or keep the current translation and translate the remaining items.

## Linked commentaries

Before loading, open **Include Sefaria commentaries** and choose **Commentary levels** (level 1 = direct commentaries, up to level 8 = nested commentaries on commentaries) and an optional comma-separated **Commentary works** filter matched against commentary Index titles (for example `Rashi, Ramban`). Then load a Ref in **Segment**, a section in **Chapter**, or an outline in **Book**: the commentaries are fetched through `POST /api/commentaries` as part of the same Load and appear distinctly alongside the fragments (amber **Commentary · Ln** cards with their anchor and target Index Version file).

Commentaries translate, edit and save like fragments, but each writes to its own Index Version file (for example `Rashi on Genesis` rather than `Genesis`). **Save all** and chapter/book batch translation treat mixed fragment/commentary items uniformly and route each item to the right file. CSV export for handoff lives on the **Translations** library page (`/translations`). In Book mode, **Translate all** includes loaded commentary items alongside fragment items.

Commentary loading shows progress, can be cancelled, and keeps partial results with their warnings. Collection shares Sefaria request pacing, honors `Retry-After`, caps concurrent exports at 3, and stops at safety limits (2,000 roots, 35,000 lookups, 40,000 commentaries or 100,000 links). Nested traversal and the work filter are applied server-side in `src/lib/sefaria-commentaries.ts`.

## Preview in Sefaria (Chrome extension)

`extension/` contains a dependency-free Manifest V3 Chrome extension that loads Version JSON files (and CSV exports) and displays those translations in the Sefaria reader’s translation column, next to the original text — including commentaries and other sources in `with=Commentary` panels. It never writes to Sefaria.

It can also sync the Studio’s local Version folder automatically through the Studio server’s `GET /api/version-files` route (reads `data/versions/`, or `STUDIO_VERSIONS_DIR`): files saved by the Studio or dropped into that folder appear in Sefaria without re-uploading them each time.

1. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** and select `extension/`.
2. Start the Studio locally (`npm run dev`), open **Synchronisation** in the extension’s toolbar popup, and enable **Synchronisation automatique** (default Studio URL `http://localhost:3000`). Manual imports and file controls are under **Fichiers chargés**.
3. Open a reader page such as <https://www.sefaria.org/Bava_Metzia.79a?lang=bi> or a commentary view such as <https://www.sefaria.org/Bava_Metzia.79a.6?lang=bi&with=Commentary&lang2=en>; synced translations get a `Studio FR` badge (or the selected language) and update automatically. In the popup, **Langue de traduction** sets both the preview language and the language requested by `+ Studio`. Choose **Automatique** to follow Sefaria’s preference and local file coverage.

On segments without a local match or target-language Sefaria translation, a small `+ Studio` button appears in the segment text. Clicking it asks the local Studio (`POST /api/translate-request`) to generate and save a draft for that Ref in the current target language; the button shows `…` while pending, `✓` on success (then forces a folder sync so the draft appears immediately, even if automatic sync is off), or `↻ Studio` with the error on failure so it can be retried. Locally translated segments, segments already showing that target language on Sefaria, and Hebrew-only panels show no button. The Studio server must be configured with an LLM fallback in `.env.local` for these requests, since the extension sends no API key.

You can also load a single Version file manually from the popup — for example `extension/samples/bava-metzia-79a-fr.json` (and `extension/samples/rif-bava-metzia-49a-2-fr.json` for the commentary view). Full usage, data mapping, limits and tests: [extension.md](extension.md).

## Handoff to Sefaria

When a chapter is human-reviewed:

1. Download the CSV from the app.
2. Include source edition, methodology, and that every segment was edited by a human.
3. Send to `developers@sefaria.org` / follow current import guidance.

[Powered by Sefaria](https://developers.sefaria.org/docs/powered-by-sefaria) · [API docs](https://developers.sefaria.org/) · [submission form](https://sefaria.formstack.com/forms/powered_by_sefaria_submission_form)
