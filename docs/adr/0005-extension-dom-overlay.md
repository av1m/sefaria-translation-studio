# Chrome extension previews local Versions as a DOM overlay

## Context

The Studio produces local Sefaria-shaped Version files (JSON and CSV export). Sefaria has no public mechanism to display a local Version in its reader without importing it server-side, and this project must not write to Sefaria. Translators therefore need a way to see their saved translation in context on sefaria.org.

Two browser-side options were investigated (see [research/sefaria-extension-internals.md](../research/sefaria-extension-internals.md)):

1. Intercept `/api/texts/versions/...` and `/api/v3/texts/...` responses in the page's MAIN world to inject a virtual Version, so Sefaria's own version resolution and UI select it.
2. Overlay the translation in the rendered reader DOM after hydration, replacing `.contentSpan.translation` inside each `.segment[data-ref]`.

## Decision

Ship a dependency-free Manifest V3 Chrome extension (`extension/`) that uses **option 2, a DOM overlay**:

- Files are loaded by the user (Version JSON or Studio CSV export) or synced from the Studio's local Version folder (see [ADR 0006](0006-extension-folder-sync-via-studio-api.md)) and stored in `chrome.storage.local`.
- A content script matches `.segment[data-ref]` across all reader panels (base text and `with=Commentary` side/stacked panels) against loaded files (exact Refs, section arrays mapped via `:N`, single-element arrays, CSV `:1` suffix quirk, zero-padded commentary refs like `Rif Bava Metzia 49a:02`) and replaces `.contentSpan.translation` with sanitized translation HTML plus a `Studio FR` badge. When Sefaria hides a commentary translation slot with `.segment.heOnly` (no official translation in the panel's language), the extension forces that slot visible for matched local translations.
- A `MutationObserver` plus URL polling re-applies the overlay after SPA navigation and React re-renders.
- The native toolbar popup holds the global toggle, language selection, file loading/removal, and folder sync settings and status. The inline request button is documented in [ADR 0008](0008-extension-translate-request-button.md).
- Segments not present in loaded files keep Sefaria's original text. Hebrew-only panels/view (`?lang=he`, `.readerPanel.hebrew`) are left alone; English commentary panels (`with=Commentary&lang2=en`) do receive local translations.

## Why

- Option 1 requires reverse-engineering version ordering, caches (`_versions`, `_textsStore`, `_ajaxObjects`), SSR-seeded responses, multi-panel URL params, and the translations sidebar — and remains fragile against Sefaria's client-side changes.
- The DOM overlay works regardless of fetch path or server-side rendering, handles partial coverage per Ref, and stays strictly read-only with respect to Sefaria.
- Only the translation column visual is changed locally; nothing is sent to Sefaria and no official Version metadata is claimed.

## Consequences

- Sefaria's version header/selector still names the official Version; the badge makes the local overlay explicit.
- The content script depends on Sefaria's reader DOM selectors (`.segment[data-ref]`, `.contentSpan.translation`, `.segment.heOnly`, `.readerPanel.hebrew`). If Sefaria changes them, `content.js` / `content.css` will need an update.
- Sanitizing translation HTML is required because Version files may contain markup; only inline formatting and safe links are kept.
- A future enhancement could add MAIN-world API interception to integrate with Sefaria's version selector, but the DOM overlay remains as fallback.
