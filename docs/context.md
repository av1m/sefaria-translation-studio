# Domain terms

Vocabulary used in the app and in this repo when talking about Sefaria data.

## Ref

A Sefaria citation for a span of text (e.g. `Mishnah Peah 8:1`, `Berakhot 3a:5`). Users paste a Sefaria URL or type a Ref directly.

## Segment

The smallest addressable unit of an Index: a mishnah, a Talmud line, a single Rashi comment, etc.

## Comment

One item in the list of texts at the same Ref (e.g. three Rashi comments on `Genesis 1:1`). A Ref with *N* comments produces *N* Drafts, in the same order.

## Commentary item

A linked commentary Segment loaded from `/api/commentaries` alongside the base fragment, section, or book outline. It is shown distinctly from a fragment and carries its own Index (e.g. `Rashi on Genesis`), nesting level (direct level 1 or nested 2+), anchor Ref, Source/Helper, and Drafts. Saving or exporting it writes to that commentary Index’s Version file, never the base Index.

## Section

The parent unit of Segments (chapter, daf, etc.). The app can work on one Ref, a whole Section, or an entire Index.

## Index

A book in the Sefaria library with one shared structure across all its Versions (e.g. `Mishnah Peah`, `Berakhot`).

## Draft

Target-language text produced for a Comment or single-block Segment, not yet human-reviewed. Editing in the app before saving to the Version file does not count as review.

## Version file

A local file in Sefaria import format (JSON or CSV), one per Index and target language, updated as the user saves Refs.

## Primary

The Version used as Source for a Ref. Default: the one Sefaria marks as source (`isPrimary`), usually Hebrew, Aramaic, or Yiddish. The user can pick another from a collapsed selector.

## Source

The Ref’s text in the Primary language. This is what gets translated, not a Helper.

## Helper

Another Version of the same Ref in a different language, shown for reference only (“do not translate”). English is on by default when present; other languages are optional toggles.

## Gap

This Segment has no target-language text on Sefaria yet. Gap is checked at Ref grain: a partially translated Index can still have Gaps elsewhere.

## Context pack

Optional material sent with the Source to the LLM: previous Segments, Helpers, glossary hits for this Ref, and translator notes. Each piece has its own toggle; all default on (glossary omitted when empty).

## Glossary

Hand-maintained source-term → French mappings, filtered to terms that appear in the current Ref. French-only in v1.

## Extension preview

The Chrome extension in `extension/` loads Version files and overlays their text on the Sefaria reader's translation column for local preview, including commentary/source panels opened with `with=Commentary`. It can also mirror the Studio's local Version folder automatically via the Studio server's `GET /api/version-files` route, so drafts saved in Studio (or files dropped into `data/versions` / `STUDIO_VERSIONS_DIR`) appear in Sefaria without manual upload. It does not publish anything to Sefaria. See [extension.md](extension.md).

## Translate request

An on-demand draft request for one Segment, sent by the extension's inline `+ Studio` button to the local Studio's `POST /api/translate-request` route (`{ref, targetLanguage}`). Studio checks for an existing local Segment, otherwise builds source/helper context and generates and saves one Draft in the local Version file; the extension then forces a folder sync so the draft appears. The button is hidden for locally matched segments, segments already translated in the target language on Sefaria, and Hebrew-only panels. See ADR [0008](adr/0008-extension-translate-request-button.md).

## Batch translation

Chapter-level and book-level **Translate all** translation flow that submits translatable Segments to a provider Batch API for reduced cost, tracks jobs in `data/batch-jobs/`, and offers progress, cancellation, import and save. Saved local drafts load by default on Segment, Chapter and Book pages; when drafts already exist, **Translate all** asks whether to re-translate them or keep them and translate the rest. Loaded commentary items participate in the same mixed batch flow; each batch item carries its own `indexTitle` so fragment and commentary drafts are saved/exported to their respective Version files. Providers supported: OpenAI, Anthropic, Google Gemini, OpenRouter. If batch is disabled (`STUDIO_DISABLE_BATCH=1`) or unsupported by the provider/model (HTTP 400/404/405/501 → `BATCH_UNAVAILABLE`), the client falls back to sequential single-draft generation; auth, network and rate-limit errors do not trigger fallback. See ADR [0007](adr/0007-batch-translation-with-sequential-fallback.md).
