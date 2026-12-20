# Sefaria web reader internals (for a local-version Chrome MV3 extension)

Read-only research, Dec 2026. Sources: `Sefaria/Sefaria-Project` `master` (paths/line numbers as probed), live `sefaria.org` API/HTML, `developers.sefaria.org`. Local Version-file shape and Ref→DOM mapping are in `extension-data-contract.md`.

## 1. Frontend map and API surface

### Frontend files (`Sefaria/Sefaria-Project`)

| File | Role |
|---|---|
| `static/js/client.jsx` | Entry: `ReactDOM.hydrate(ReaderApp, DJANGO_VARS.props)` (`client.jsx:38-47`); calls `Sefaria.unpackDataFromProps`. |
| `static/js/ReaderApp.jsx` | SPA state/panels/URL/history: `openURL` (1561), `selectVersion` (1881), `updateHistoryState` (1067), `handlePopState` (371), `getDefaultPanelSettings` (1191). |
| `static/js/ReaderPanel.jsx` | Fetches panel text via `getTextFromCurrVersions` (`conditionalSetTextData` 64-80, on mount 82-85); computes `.readerPanel` classes (1249-1257), `currentLayout` (701), `toggleLanguage` (501), `setOption` (581). |
| `static/js/TextColumn.jsx` | Infinite scroll column: owns list of section refs, mounts one `TextRange` per section, extends top/bottom on scroll (`adjustInfiniteScroll` 301). |
| `static/js/TextRange.jsx` | Fetches a section via `getTextFromCurrVersions` (126-136), renders `.textRange[data-ref]` and each `TextSegment` (`.segment[data-ref]`, 735-790). |
| `static/js/ContentText.jsx` | `VersionContent` (24-58) renders primary/translation `ContentSpan` (117-139). |
| `static/js/sefaria/sefaria.js` | Client API/caches/version resolution: `window.Sefaria` (30), `makeUrlForAPIV3Text` (~661), `_ApiPromise` (jQuery `$.getJSON`), `getPrimaryAndTranslationFromVersions` (804), `_adaptApiResponse` (820), `_getVersionObjects` (859), `getTextFromCurrVersions` (911), `getVersions` (1114), `_sortVersionsIntoBuckets` (1272), `setVersionPreference` (1302), `unpackDataFromProps` (4401). |
| `static/js/sefaria/VersionPreferences.js` | Corpus-level version pref + `version_preferences_by_corpus` cookie (31). |
| `static/js/sefaria/util.js` | URL version params: `getUrlVersionsParams` (~100), `getObjectFromUrlParam` (~111). |
| `static/css/s2.css` | Reader layout/visibility rules (single-language hide ~1286-1295; bilingual/stacked/side-by-side ~7079-7180). |

Server: `sefaria/urls_shared.py:83-99,117,161`; `api/views.py` (`Text` 30-97, `RefView`); `reader/views.py` (`_get_normalized_versions` 554, `make_panel_dict` 705, `text_panels` 987, `override_version_with_preference` 1345, `versions_api` 3168); `sefaria/model/text_request_adapter.py` (`TextRequestAdapter`).

### Endpoints used by the reader

| Endpoint | Params / notes |
|---|---|
| `GET /api/v3/texts/<tref>` | Primary text endpoint (`api/views.py:Text`). Repeatable `version=`: `primary` (default), `source`, `translation`, `<languageFamilyName>`, or `<languageFamilyName>\|versionTitle` (underscores in title → spaces; family matched case-insensitively, e.g. `french`). `versionTitle=all` requests every version of that family/role (e.g. `translation\|all`). Also `fill_in_missing_segments=1` and `return_format=default\|wrap_all_entities\|text_only\|strip_only_footnotes` (reader uses `wrap_all_entities`). `tref` from `Sefaria.normRef`: `Bava_Metzia.79a`. CORS `access-control-allow-origin: *`, GET only, no auth. |
| `GET /api/texts/versions/<tref>` | Flat JSON list of Version metadata for the index: `versionTitle`, `language`, `languageFamilyName`, `actualLanguage`, `isSource`, `isPrimary`, `priority`, `direction`, `shortVersionTitle`, `versionTitleInHebrew`, etc. |
| `GET /api/texts/<tref>` | Legacy v1 (`he`, `text`, `versions`, …), still used by some pages. |
| `GET /api/ref/<tref>`, `/api/shape/<title>`, `/api/links/<ref>?with_text=0`, `/api/v2/raw/index/<title>` | Ref parse, index schema/depth, links, raw index metadata. |
| `GET /api/v3/texts/<ref>?version=translation\|all` | Translations sidebar: `Sefaria.getAllTranslationsWithText` (`sefaria.js:796`). |

v3 response shape (live `Bava_Metzia.79a?version=primary&version=english`):

```json
{"ref":"Bava Metzia 79a","sectionRef":"Bava Metzia 79a","sections":["79a"],"toSections":["79a"],
 "textDepth":2,"indexTitle":"Bava Metzia","next":"...","prev":"...",
 "versions":[{"versionTitle":"...Aramaic","language":"he","languageFamilyName":"hebrew","actualLanguage":"he",
   "direction":"rtl","isPrimary":true,"isSource":true,"priority":3.0,"text":["segment 1", "..."]}],
 "available_versions":[ /* metadata objects for all index versions */ ],
 "warnings":[]}
```

- `text` is a `string` at leaf/segment refs and (nested) array at section refs (one item per segment for depth-2 texts like Talmud dapim; `textDepth`/`sections` describe depth). Commentary versions may include `sources` for multi-comment segments.
- Language conventions: `language` is legacy bucket (`en`/`he` — French versions use `en`), `actualLanguage` is ISO (`fr`), `languageFamilyName` is the API family (`french`); non-English `versionTitle` ends with ` [fr]`. Live probe: `version=french|Bible du Rabbinat 1899 [fr]`; `version=english|... [fr]` returns warning 101.
- Unknown explicit title: HTTP 200, version omitted, `warnings:[{"english|My Title":{"warning_code":101,"message":"..."}}]`; no server fallback.

## 2. How the reader picks the displayed Version

Precedence in `Sefaria._getVersionObjects` (`sefaria.js:859-893`), using the flat list from `/api/texts/versions/<ref>`:

1. **Primary**: `currVersions.he` (URL `vhe`) matched with `isPrimary:true`; else `{languageFamilyName:'primary'}` → server picks `isPrimary` (or max `priority` via `resolve_default_version`).
2. **Translation**: `currVersions.en` (URL `ven`) matched with `isSource:false`; else `Sefaria.versionPreferences.getVersionPref(ref)?.en`; else bucket `versions[translationLanguagePreference]` (from profile / cookie `translation_language_preference`); else `{languageFamilyName:'translation'}` → server default (`not isSource`, max priority).
3. Server `_append_required_versions` (`text_request_adapter.py`): `primary`→`isPrimary`, `source`→`isSource`, `translation`→`not isSource`, named family→`languageFamilyName.lower()==lang`; explicit `versionTitle` is strict exact match, empty title→max priority.
4. `_saveVersions`→`_sortVersionsIntoBuckets`: buckets by `actualLanguage` parsed from trailing `[xx]` in `versionTitle`, else `v.language` (so French files need the `[fr]` suffix to land in the `fr` bucket).

**SSR vs client**: `GET /<Ref>?lang=...&vhe=...&ven=...` renders `DJANGO_VARS.props.initialPanels[].text` server-side using `TextRequestAdapter` (`reader/views.py:705-810`), then `client.jsx` hydrates; `unpackDataFromProps` seeds `Sefaria._versions`, `Sefaria._textsStore[urlKey]` and `Sefaria._texts` (`sefaria.js:4401-4448`). `ReaderPanel` still calls `getTextFromCurrVersions` on mount (`conditionalSetTextData`). `_get_normalized_versions` (`reader/views.py:554`) resolves URL `ven`/`vhe` on the server (exact `family|title`, else family-only, else title-only); unmatched values become `None`, and mismatches trigger a 302 canonical redirect — an unknown version cannot be selected via URL alone.

**Client caches & hooks**:
- `window.Sefaria` is global (`sefaria.js:30`, `apiHost:''`). Useful surfaces: `_ApiPromise(url)` (jQuery `$.getJSON` → XHR), `getVersions(ref)`, `getTextsFromAPIV3`, `getTextFromCurrVersions`, `_versions[ref]`, `_textsStore[fullUrl]`, `_texts`, `_ajaxObjects`, `versionPreferences`, `interfaceLang`.
- Reader text/version requests go through `Sefaria._ApiPromise` → jQuery `$.getJSON` (XHR), not `fetch`; only a few unrelated/newer methods use native `fetch` (`sefaria.js:1187,1677,3222`). A MAIN-world hook must patch `XMLHttpRequest` (plus `fetch` for completeness).
- Cookies: `version_preferences_by_corpus` (`{"<corpus>":{"en":"<versionTitle>"}}`), `translation_language_preference`, `contentLang` (single-language toggle writes it in `ReaderPanel.setOption`), plus interface/site cookies. `localStorage` is not used for reader versions; `history.state.panels` carries panel `currVersions`/`settings`.

## 3. Reader DOM, layout and URL state

Typical rendered DOM (client-rendered after hydration; SSR HTML initially contains loading placeholders):

```html
<div class="readerPanel serif bilingual stacked light" role="region" id="panel-0">
  <div class="readerContent"><div class="textColumn">
    <div class="textRange basetext" data-ref="Bava Metzia 79a">
      <div class="title">…<div class="titleBox" role="heading">…</div></div>
      <div class="text"><div class="textInner">
        <span class="rangeSpan">
          <div class="segment" tabindex="0" data-ref="Bava Metzia 79a:1" aria-label="Click to see links to Bava Metzia 79a:1">
            <div class="segmentNumber sans-serif"><span class="segmentNumberInner">…</span></div>
            <p class="segmentText">
              <span class="contentSpan he primary" lang="he">…</span>
              <span class="contentSpan en translation" lang="en">…</span>
            </p>
            <div class="clearFix"></div>
          </div>
        </span>
      </div></div>
    </div>
  </div></div>
</div>
```

- Selectors: `.readerPanel` (panel), `.textColumn`, `.textRange.basetext[data-ref]` (section; also `.textRange` in sidebar), `.segment[data-ref="Bava Metzia 79a:1"]` (leaf), `p.segmentText`, `.contentSpan`, `.contentSpan.he|.en`, `.contentSpan.primary|.translation`, `.segmentNumber`, `.clearFix`, `.rangeSpan` wrapper, `.titleBox`.
- `ContentSpan` classes come from `lang = version.direction === 'rtl' ? 'he' : 'en'` plus `primary`/`translation` (`ContentText.jsx:117-124`). A French LTR translation is `.contentSpan.en.translation[lang="en"]` — target `.contentSpan.translation`/direction, never `.fr`. Classes are chosen from `primaryDirection`/`translationDirection`, not `actualLanguage`.
- Language mode on panel: `.readerPanel.bilingual|.hebrew|.english`; CSS hides the other span in single-language modes (`s2.css:1286-1295`). Bilingual layout class: `stacked` when panel width ≤500 px, else `settings.biLayout` (`heRight` if primary is RTL, `heLeft` if LTR) (`ReaderPanel.jsx:124-125,701-704`); CSS `.bilingual .segment > p > .he {display:block;text-align:right}` / `.en` left, `.heLeft/.heRight` place columns side by side (`s2.css:7079-7180`). `lang` span attribute stays `en` for any LTR version; RTL is represented by `.he` plus CSS/`direction`.
- `with=Commentary` opens an extra `.readerPanel.serif.narrowColumn.english.segmented.light` (`#panel-1`; `.hebrew` when `lang2=he`) listing related commentaries/sources; each source is a `.textRange[data-ref]` with `.segment[data-ref]` children. Inner segment refs zero-pad the last numeric component (`Rif Bava Metzia 49a:02`, `Rashi on Bava Metzia 79a:7:01`), while the enclosing textRange/title ref is canonical (`Rif Bava Metzia 49a:2`, `Rashi on Bava Metzia 79a:7:1`). Sources without a Sefaria translation in the panel language get `.segment.heOnly` and their `.contentSpan.translation` is `display:none` via `.segment.heOnly .en`; translated ones show translation inline in `.contentSpan.translation`. Direct commentary refs (e.g. `/Rif_Bava_Metzia.49a.2?lang=bi`) render in the normal bilingual base panel with unpadded `.segment[data-ref]` and an initially blank `.contentSpan.translation`.
- URL params: `?lang=bi|he|en` (SSR maps via `short_to_long_lang_code` to `bilingual`/`hebrew`/`english`, `reader/views.py:766`; client `openURL` maps only when `overrideContentLang` is passed, `ReaderApp.jsx:1599-1603`); version params `vhe=hebrew|Title` / `ven=english|Title` (`util.getUrlVersionsParams`: `languageFamilyName|versionTitle`, spaces→`_`, pipes literal; `getObjectFromUrlParam` splits on first `|`); multi-panel `p2`, `vhe2`, `ven2`, `lang2`.
- SPA behavior: `updateHistoryState` (`ReaderApp.jsx:1067-1110`) writes `history.state = {panels, showAuth}` and URL with `replaceState`/`pushState`; `handlePopState` (371-408) restores `event.state.panels` without re-parsing URL; in-app clicks are intercepted. Version selector (`selectVersion`, 1881-1908) mutates `panel.currVersions[lang]`, `panel.settings.language`, `defaultVersions`, then re-renders and refetches. `VersionBlock.makeVersionLink` builds `/Ref?vhe=…&ven=…` links for the versions sidebar.

## 4. Official plugin / extension / custom-version mechanisms

- **No official reader plugin API or local custom-Version injection.** The reader only renders Versions that exist in Sefaria's Mongo/API on the server; client Versions come from `/api/texts/versions` + `/api/v3/texts`.
- `Sefaria/extensions` (MV3): floating iframe plugin launcher on sefaria.org/.org.il, talks `postMessage` (`sref:update`, `plugin:request-sref`, `plugin:navigate-segment`) and reads `.segment` DOM + URL; custom HTML plugins run in iframes, not in the text column.
- `Sefaria/translation-plugin`: demo web component fetching `/api/v3/texts/<ref>` and Google Translate; not integrated into the reader, no Version slot.
- `Sefaria/Sefaria-Chrome-Extension`: "TorahTab" new-tab app (MV2, `dataApi`), not a reader injector. `Sefaria/sefaria-frontend-toolkit`: shared TS package, not a version mechanism.
- Adding Versions on Sefaria is server-side/authenticated (`POST /api/texts/...`, modtools CSV; see `sefaria-translation-workflow.md`) and out of scope for this extension. The public v3 API is read-only for our purposes.

## 5. Recommended approach

Comparison for local Version JSON files:

| Approach | Pros | Cons / pitfalls |
|---|---|---|
| **(a) DOM post-render override** — MutationObserver on `#s2`/`.readerContent` + history hooks; patch `.segment[data-ref] .contentSpan.translation` (or `.primary`) | Simple, no API/state reverse engineering; works with any fetch path and lazy-loaded sections; per-ref partial coverage; CSP-safe if script runs in MAIN/isolated as needed | Races React re-renders (language toggle, options, highlights, new data) → observer must be idempotent/reapply; loses Sefaria's header/version-list consistency (title still shows official version); segment HTML must be escaped/sanitized or markup preserved; direction/RTL class comes from Sefaria's version direction; can't change bilingual/default version selection without also patching UI |
| **(b) MAIN-world XHR/fetch interception** — hook `XMLHttpRequest` + `fetch` at `document_start`; augment `/api/texts/versions/<ref>` and `/api/v3/texts/<ref>` responses with a virtual Version | Reader picks/fetches it like a real Version; works across SPA nav, multi-panel, infinite scroll, sidebar previews, settings/language toggles; keeps citations/layout logic | Requires matching v3/version list shapes and ordering; client caches (`_versions`, `_textsStore`, `_ajaxObjects`, SSR-seeded `_textsStore`) can bypass interception until reload/clear; no linker/citation spans unless our text includes them; sidebar/version names must be consistent; interception must handle `version=translation\|all` for Translations sidebar; cannot be done from isolated content script |
| **(c) Version selector / URL / state** — set `?ven=`/`?vhe=` or drive `selectVersion`/cookies | Nice for user-selectable local version once (b) exposes it | Alone cannot inject a new version; SSR `_get_normalized_versions` redirects/normalizes unknown titles (302) and `_getVersionObjects` drops unresolved titles; `selectVersion` is React-internal and state-only (lost on reload unless URL reflects it); `version_preferences_by_corpus`/`translation_language_preference` require server-known versions on SSR; URL encoding (`|`, `_`) and multi-panel params brittle |

**Recommendation: (b) as primary + (a) as safety net/fallback.** Implement a MAIN-world script (`world:"MAIN"` content script or injected `<script>` at `document_start`) that:

1. Patches `XMLHttpRequest.prototype.open/send` (and `window.fetch`) to intercept same-origin `GET /api/texts/versions/*`, `/api/v3/texts/*`, and legacy `/api/texts/*` when a loaded local Version is active for that index/ref.
2. In `/api/texts/versions/<ref>`, appends a virtual metadata object per active file: `{versionTitle: file.versionTitle, language: file.language||'en', languageFamilyName: family(file.actualLanguage) /* fr→french */, actualLanguage, isPrimary:false, isSource:false, priority, direction: file.actualLanguage==='he'?'rtl':'ltr'}` (title must keep ` [fr]` suffix; keep `isSource:false`). This makes `_findInVersions`/`_getVersionObjects` and `VersionBlock` able to select it via `?ven=french|<title>` or a preference.
3. In `/api/v3/texts/<ref>`, when the request asks for `version=translation` (unqualified) and a local version is active for that index, replace/return the local version in the translation slot so the response has exactly `[primary{isPrimary:true}, ours{isSource:false}]`; with `version=primary&version=french|<title>` the server returns only primary + warning 101, so add ours second and strip that warning. `text` comes from `segments`: section ref → array in segment order, leaf ref → string; add our metadata to `available_versions`. Ordering matters: `getPrimaryAndTranslationFromVersions` (`sefaria.js:804-820`) expects `[primary{isPrimary:true}, translation{isSource:false}]` (or `[translation, primary]` when first isn't primary); query `version` params are URL-sorted, so parse them as a set. Also intercept `version=translation|all` if the version should appear in the Translations sidebar; support `wrap_all_entities` (plain HTML text works; Sefaria's `.mutc` citation spans are optional).
4. Clears or bypasses caches on route/ref changes: intercept before first call (document_start) so `_versions[ref]`/`_textsStore` are populated from augmented responses; if settings/files change mid-session, gate activation on a MAIN-world flag and either bump cache keys (`Sefaria._versions={}; Sefaria._textsStore={}; Sefaria._texts={}; Sefaria._ajaxObjects={}`) and trigger a state refresh, or simplest: reload/re-init.
5. Uses the isolated content script only for UI/storage (`chrome.storage.local`) and DOM overlay (badge/notice, option toggle), passing active-version config to MAIN via `window.postMessage`/`CustomEvent`.

**Pitfalls checklist**:
- **SPA pushState**: no full navigation; hook `history.pushState`/`replaceState`, `popstate`, and `hashchange`; `handlePopState` restores state from `history.state` (not URL), so re-check active file/URL after pop.
- **Lazy loading**: `TextColumn` fetches previous/next sections as you scroll (`adjustInfiniteScroll`); each is a new v3 request with the same `currVersions` → interception covers it, DOM observer must patch newly inserted `.textRange`/`.segment` nodes. SSR first paint uses `initialPanels[].text` (`DJANGO_VARS.props`), so hook early or reapply after hydration.
- **Bilingual/RTL**: CSS/classes derive from `version.direction`; a French translation is `.en.translation[lang="en"]`, RTL custom translation needs `direction:'rtl'` in metadata or a CSS/span override; `.stacked` vs `.heLeft`/`.heRight` breakpoints depend on panel width.
- **Ref→DOM mapping**: `.segment[data-ref]` is the canonical leaf ref (`Bava Metzia 79a:1`, `Rashi on Genesis 1:1:2`) except in `with=Commentary` panels where the inner segment ref zero-pads the last index (`Rif Bava Metzia 49a:02`) — normalize leading zeros; `.textRange[data-ref]` is the section. Parent arrays expand to child indices (see `extension-data-contract.md`). Scope selectors to `.segment[data-ref]` (titles/links also carry `data-ref`). In commentary panels `.segment.heOnly` hides `.contentSpan.translation`, so a local overlay must force it visible while leaving `.readerPanel.hebrew` (`?lang=he`) untouched.
- **Version identity**: match `indexTitle`/`actualLanguage` with the same normalization as Sefaria (`[fr]` suffix, `languageFamilyName` mapping); avoid claiming an official `versionTitle`, surface license/source in the extension notice; never write to Sefaria.
- **Failure fallback**: if interception misses (e.g. cache hit), the page shows the official translation or blank; keep DOM fallback and a visible "local version active/missing" indicator.
