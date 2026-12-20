# Extension data contract: local Version files ↔ Sefaria refs

This research records the original JSON/CSV contract. Current Studio saves store a single draft as a string when the saved Ref is a known segment; its CSV row uses the exact Ref. Older array entries retain their original shape and export behavior.

Sources: local `src/lib/version-file-store.ts`, `src/app/page.tsx`, `src/lib/parse-ref.ts`, tests; live Sefaria API probes (Dec 2026); Sefaria-Project `sefaria/model/text.py` (`Version`), `static/js/TextRange.jsx`, `static/js/sefaria/sefaria.js` (`makeSegments`), `sefaria/constants/model.py`; Sefaria-Export sample files.

## 1. Shape of our app's Version files

Files live at `data/versions/{sanitizedIndexTitle}__{sanitizedActualLanguage}.json` (`/` `\` `:` `*` `?` `"` `<` `>` `|` → `_`), e.g. `data/versions/Bava Metzia__fr.json`.

```json
{
  "indexTitle": "Bava Metzia",
  "versionTitle": "Sefaria Translation Studio [fr]",
  "language": "en",
  "actualLanguage": "fr",
  "versionSource": "https://github.com/user/sefaria-studio",
  "license": "CC0",
  "segments": { "Bava Metzia 79a:1": ["…"], "Rashi on Genesis 1:1": ["A", "B", "C"] }
}
```

- All six metadata fields are strings; `segments` is `Record<string, string | string[]>` (TypeScript union). `language` is **always `"en"`** (default base), even for `actualLanguage: "fr"`; `versionTitle` is generated as `Sefaria Translation Studio [${actualLanguage}]`.
- Supported `actualLanguage` codes: `fr`, `es`, `de`, `it`, `pt`; API family names (`TARGET_LANGUAGE_FAMILIES`): `french`, `spanish`, `german`, `italian`, `portuguese`.
- `save()` appends only if `!(ref in data.segments)` — **existing refs are never overwritten** (test: saving same ref twice keeps "Original"); writes pretty JSON. `load()` returns `null` on any read/parse error.
- Key patterns observed in code/tests:
  - Leaf string: `"Genesis 1:1": "In the beginning"` (`version-file-store.test.ts`).
  - Parent multi-comment array: `"Rashi on Genesis 1:1": ["Comment 1", "Comment 2", "Comment 3"]` (test; matches Sefaria's multi-comment shape).
  - Whole-section array from single-segment mode: loading a section URL (`Bava Metzia 79a`, `Genesis 1`, `Rashi on Genesis 1:1`) saves an array under the section ref, e.g. `"Bava Metzia 79a": [16 lines]`.
  - Leaf key with one-element array: `/api/draft` always returns `drafts: string[]`; single mode on `Bava Metzia 79a:1` saves `"Bava Metzia 79a:1": ["…"]`, and chapter mode saves each item under `leafRef(sectionRef, i+1)` = `${sectionRef}:${i+1}` as `["…"]` (e.g. `Genesis 1:1`, `Bava Metzia 79a:1` … `79a:16`, `Rashi on Genesis 1:1:1` … `:3`).
- CSV export quirk (`exportCSV`): every array value is emitted as `${ref}:${i+1}` rows, so a leaf array `"Genesis 1:1": ["x"]` becomes `Genesis 1:1:1,x`; it also hardcodes `buildVersionTitle(actualLanguage)` instead of `data.versionTitle` and omits a License row.

## 2. Ref keys → Sefaria segment addresses and DOM

Sefaria canonical refs use spaces and colons (`Bava Metzia 79a:1`, `Rashi on Genesis 1:1:2`), while reader URLs replace spaces with `_` and colons with `.` (`/Bava_Metzia.79a.1`). `parseRef` maps both forms to the canonical ref.

| Local key | `/api/v3/texts/…` (used by app) | `/api/texts/Bava_Metzia.79a` (v2) | Reader DOM (`div.segment[data-ref]`) |
|---|---|---|---|
| `Bava Metzia 79a:1` | `…/Bava%20Metzia%2079a:1` → `versions[].text` is a **string** | `text[0]` (and `he[0]`) of the 16-element amud array | `.segment[data-ref="Bava Metzia 79a:1"]` |
| `Bava Metzia 79a` (array) | `…/Bava%20Metzia%2079a` → `ref`/`sectionRef` `Bava Metzia 79a`, `textDepth` 2, `text` array of 16 | `text[0..15]` | 16 segments `Bava Metzia 79a:1` … `:16` (no `.segment[data-ref="Bava Metzia 79a"]`) |
| `Rashi on Genesis 1:1` (array of 3) | `…/Rashi%20on%20Genesis%201:1` → `sectionRef` `Rashi on Genesis 1:1`, `textDepth` 3, `text` array of 3 | `text[0..2]` | `.segment[data-ref="Rashi on Genesis 1:1:1"]` … `:3` |
| `Genesis 1` (array of 31) | `…/Genesis%201` → `sectionRef` `Genesis 1`, `textDepth` 2 | `text[0..30]` | `Genesis 1:1` … `Genesis 1:31` |

- `makeSegments` (sefaria.js) builds DOM refs as `sectionRef + delim + number`, where `delim = ":"` unless `textDepth === 1` (then a space, e.g. `Title 1`), `start = 1 + index_offsets` or the requested last section when fetching a leaf; commentary arrays use `sectionRef = "Rashi on Genesis 1:1"` and number `1..N` → `Rashi on Genesis 1:1:1..N`. `TextSegment` renders `<div class="segment …" data-ref={sref}>` with `<p class="segmentText">` (`TextRange.jsx`).
- API quirks: in v3, `next` on a daf or verse points to the next **section** (`Bava Metzia 79a` → `Bava Metzia 79b`, `Genesis 1:1` → `Genesis 2`), not the next line; `sectionRef` for a leaf request (`Bava Metzia 79a:1`) is still `Bava Metzia 79a`. In v2, `/api/texts/Bava_Metzia.79a.1` also returns the whole 16-line `text` array even though `ref` is the leaf.
- Non-segment elements (titles, links, panels) can also carry `data-ref`; scope extension selectors to `.segment[data-ref]` and ignore `.rangeSpan` wrappers. For spanning ranges, `makeSegments` builds `Book baseSection:section:number` refs; depth-1 refs use spaces.
- In `with=Commentary` side panels (`.readerPanel.narrowColumn.english.segmented`, or `.hebrew` with `lang2=he`), each source is a `.textRange[data-ref]` (canonical ref, e.g. `Rif Bava Metzia 49a:2`, `Rashi on Bava Metzia 79a:7:1`) containing one or more `.segment[data-ref]` whose last numeric component is **zero-padded** (`Rif Bava Metzia 49a:02`, `Rashi on Bava Metzia 79a:7:01`, `Abarbanel on Torah, Genesis 1:1:1`). Direct commentary URLs (`/Rif_Bava_Metzia.49a.2?lang=bi`) use the normal bilingual panel with unpadded refs (`Rif Bava Metzia 49a:2`). Normalize leading zeros after `:` when matching.
- Panels without an official translation in the selected language mark segments `.segment.heOnly`; CSS `.segment.heOnly .en { display: none; }` hides `.contentSpan.translation`, while translated commentary segments (`.segment.enOnly`) show their translation in `.contentSpan.translation` inline. Language mode lives on the panel (`.readerPanel.bilingual|.hebrew|.english`); `.readerPanel.hebrew .contentSpan.translation { display: none; }` hides the whole translation column for `?lang=he`, which our extension leaves untouched.

## 3. Official Sefaria Version schema and constraints

No standalone `schemas/Version.json` JSON Schema exists in current Sefaria-Project `master`; the contract is the Python `Version` model (`sefaria/model/text.py`, collection `texts`, content field `chapter`). `Sefaria-Export`'s `schemas/{Title}.json` files are **Index** schemas (`nodeType`, `depth`, `addressTypes`, `sectionNames`, `lengths`); exported Version docs carry `title`, `language`, `versionTitle`, `versionSource`, `text`/`chapter` (nested arrays matching Index depth), plus `sectionNames`, `categories`.

- `Version.required_attrs`: `language`, `title` (Index FK), `versionSource`, `versionTitle`, `chapter`, `actualLanguage`, `languageFamilyName`, `isSource`, `isPrimary`, `direction`.
- `Version.optional_attrs`: `status`, `priority`, `license`, `versionNotes`, `formatAsPoetry`, `digitizedBySefaria`, `method`, `versionTitleInHebrew`, `shortVersionTitle`, purchase fields, etc.
- Validation/normalization: `language` must be `"en"` or `"he"` (`_validate` raises `InputError` otherwise); `direction` must be `"rtl"`/`"ltr"`; `isSource`/`isPrimary` are bools and at least one Version must be primary; `chapter` length must not exceed `index_offsets_by_depth`. On creation `_normalize` derives `actualLanguage` from a trailing `[xx]` in `versionTitle` if absent, appends `[actualLanguage]` to non-en/he titles if missing, sets `languageFamilyName` via `LANGUAGE_CODES`, `isSource = (actualLanguage == "he")`, `direction = rtl only for language he`.
- **French codes**: `actualLanguage = "fr"` (ISO), `language = "en"` (legacy bucket; French translations are stored in the `en` bucket), `languageFamilyName = "french"` (`LANGUAGE_CODES["fr"]`), `versionTitle` must end with ` [fr]` (e.g. `Bible du Rabbinat 1899 [fr]`). Live API filters use `version=french|all` while matching code must compare `actualLanguage === "fr"` (or parse `[fr]` as fallback), not `language === "fr"` / `"french"`.
- `license` is optional in the model but expected metadata (modtools options: `CC-BY`, `CC-BY-SA`, `CC-BY-NC`, `CC-BY-NC-SA`, `CC-BY-NC-ND`, `CC0`, `Public Domain`, `Copyright`). Sefaria-Export skips licenses starting with `Copyright`; DB also contains `unknown`. `versionSource` is required metadata (URL). Version identity/pkey: `(title, direction, versionTitle)` (+ collision guard on `actualLanguage`).

## 4. Recommended extension data model

```ts
type LocalVersion = {
  id: string; indexTitle: string; versionTitle: string;
  language: string; actualLanguage: string; languageFamilyName?: string;
  versionSource: string; license: string; versionNotes?: string;
  sourceFile: string; loadedAt: number;
  leaves: Map<string, string>; // canonical leaf ref -> HTML text
  warnings: string[]; raw?: unknown;
};
```

- **Flatten with Index depth.** Get depth/addressTypes from `/api/v2/raw/index/{title}` (`schema.depth`, `lengths`) or cache from v3 `textDepth`. Address depth = number of colon components (daf `79a` counts as one). `string` → leaf at key. `array` with depth < index depth → expand recursively with 1-based child indices to leaf refs (`Bava Metzia 79a` → `:1..:16`; `Rashi on Genesis 1:1` → `:1..:3`). `array` with depth == index depth → unwrap only if length 1 (`"Genesis 1:1": ["x"]` → `Genesis 1:1` = `x`); length >1 at a leaf is ambiguous → warn, don't guess. Depth > index depth → invalid/warn (catches exported `…:1:1`). Canonicalize keys before merging (trim/collapse spaces; normalize aliases like underscore URL forms).
- **Multiple files for one index/language.** Group by `(canonical indexTitle, effective actualLanguage, versionTitle)`. Different `versionTitle`s stay separate selectable local versions (identity follows Sefaria's pkey); never blend them silently. The popup should list versionTitle, actualLanguage, segment count, file/mtime, warnings, and persist the active choice per index/language. Same `versionTitle` in duplicate/backup files: union leaves; on conflicting values show a conflict warning and pick newest file or ask the user; within one file remember the app's first-wins rule.
- **Effective language.** Prefer valid `actualLanguage` (ISO); else parse trailing `[xx]` from `versionTitle`; else map family names back (`french` → `fr`). Match overlays with `actualLanguage === "fr"` (fallback parsed code), not the legacy `language` bucket.
- **Map to displayed section.** Observe DOM for `.segment[data-ref]` (MutationObserver + `pushState`/`popstate`/URL changes), canonicalize each `data-ref`, and look it up in `leaves`; also derive section/parent refs for the current URL (e.g. `/Bava_Metzia.79a` → `Bava Metzia 79a`) so stored parent arrays are already expanded. Re-render on SPA navigation and on newly loaded translations; don't inject into `.segment` if its ref is not in the active local version.
- **Validation/warnings to show.** Invalid JSON or missing/wrong-typed metadata; `actualLanguage` missing or non-ISO (`"french"`); `language` outside `en`/`he`; `versionTitle` missing ` [fr]` or colliding with another file/live Sefaria version; `versionSource` missing/placeholder; `license` missing/`unknown`/`Copyright…` (can't publish via Sefaria-Export); segment key outside `indexTitle` or deeper than schema depth; leaf with multi-item array; section key with string; empty/whitespace translations; section-array length differing from live section length; background/last-modified warning when a file changes on disk.

## 5. Existing Sefaria-ecosystem tools (brief)

- **Sefaria-Export** ([repo](https://github.com/Sefaria/Sefaria-Export)): public GCS `json/`, `txt/`, `schemas/{Title}.json` snapshots and merged versions; read-only export, no local custom-version overlay/injection.
- **Sefaria-Project local install** ([docs](https://developers.sefaria.org/docs/local-installation-instructions)): full Django/Mongo/Node stack (or experimental docker-compose) with `./cli`; `export.py` / modtools CSV bulk import (`_import_versions_from_csv`, `modify_bulk_text`) can load custom Versions, but requires local DB/staff and is not a browser tool.
- **Sefaria translation-plugin**: web component that fetches source via v3 API and shows on-the-fly Google Translate output with disclaimer; closest display-overlay prior art, but no local JSON Version files.
- Other repos (`Sefaria-SQL`, `Sefaria-Data`, `sefaria-mcp`) provide conversion/query/MCP access to exported data, not local Version file loading on sefaria.org. No general-purpose browser extension for local/custom Version files was found.
