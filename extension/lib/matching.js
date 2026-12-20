/*
 * Pure translation-file parsing and segment matching for the
 * Sefaria Translation Studio Chrome extension.
 *
 * UMD-style: loaded as a classic script in the content script isolated world
 * (globalThis.STSMatching), in the extension popup, and via require() in tests.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.STSMatching = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var METADATA_KEYS = {
    "index title": "indexTitle",
    "version title": "versionTitle",
    language: "language",
    "version source": "versionSource",
    "version notes": "versionNotes",
  };

  var LANGUAGE_LABELS = {
    fr: "Français",
    es: "Español",
    de: "Deutsch",
    it: "Italiano",
    pt: "Português",
    en: "English",
    he: "עברית",
    ar: "العربية",
  };

  function languageLabel(code) {
    if (!code) return "";
    var c = String(code).toLowerCase();
    return LANGUAGE_LABELS[c] || String(code).toUpperCase();
  }

  function hashString(input) {
    var hash = 5381;
    var text = String(input == null ? "" : input);
    for (var i = 0; i < text.length; i++) {
      hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
    }
    return hash.toString(36);
  }

  function normalizeRef(ref) {
    return String(ref == null ? "" : ref)
      .replace(/_/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .split(":")
      .map(function (part, index) {
        // The commentary side panel renders zero-padded segment refs such as
        // "Rif Bava Metzia 49a:02" or "Rashi on Bava Metzia 79a:7:01".
        if (index === 0) return part;
        return part.replace(/^0+(\d)/, "$1");
      })
      .join(":");
  }

  function refTitle(ref) {
    // Exact, parent-array and CSV ":1" fallback keys all share this prefix.
    // Keep the complete commentary title (including any nested "on" parts).
    return normalizeRef(ref).replace(/(?::\d+)+$/, "").replace(/ \d+[ab]?$/i, "");
  }

  function cleanText(value) {
    if (typeof value !== "string") return null;
    return value.trim() === "" ? null : value;
  }

  function normalizeSegmentValue(value) {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) {
      for (var i = 0; i < value.length; i++) {
        if (typeof value[i] !== "string") return null;
      }
      return value.slice();
    }
    return null;
  }

  function buildSegmentMap(segments) {
    var map = Object.create(null);
    if (!segments || typeof segments !== "object") return map;
    Object.keys(segments).forEach(function (rawKey) {
      var key = normalizeRef(rawKey);
      if (!key) return;
      var val = normalizeSegmentValue(segments[rawKey]);
      if (val === null) return;
      map[key] = val;
    });
    return map;
  }

  // Storage retains the immutable segments object while metadata and matchers
  // can be re-created for the next page scan.
  var segmentMaps = new WeakMap();

  function segmentMap(file) {
    var segments = file.segments;
    if (!segments || typeof segments !== "object") return buildSegmentMap(segments);
    var map = segmentMaps.get(segments);
    if (!map) {
      map = buildSegmentMap(segments);
      segmentMaps.set(segments, map);
    }
    return map;
  }

  function lookupInMap(map, r) {
    if (Object.prototype.hasOwnProperty.call(map, r)) {
      var exact = map[r];
      if (typeof exact === "string") {
        var exactText = cleanText(exact);
        if (exactText) return exactText;
      } else if (Array.isArray(exact) && exact.length === 1) {
        var single = cleanText(exact[0]);
        if (single) return single;
      }
      // An array with several entries is a list of comments addressed by
      // sub-refs (Ref:1, Ref:2, ...), handled by the parent branch below.
    }

    var sub = /^(.*):(\d+)$/.exec(r);
    if (sub) {
      var parent = sub[1];
      var index = Number(sub[2]);
      if (index >= 1 && Object.prototype.hasOwnProperty.call(map, parent)) {
        var parentVal = map[parent];
        if (Array.isArray(parentVal)) {
          var item = cleanText(parentVal[index - 1]);
          if (item) return item;
        } else if (typeof parentVal === "string" && index === 1) {
          var parentText = cleanText(parentVal);
          if (parentText) return parentText;
        }
      }
    }

    // CSV exports from Studio append ":1" to single-segment refs, e.g.
    // "Genesis 1:1:1" for a draft saved at "Genesis 1:1".
    var suffixed = map[r + ":1"];
    if (typeof suffixed === "string") {
      var suffixedText = cleanText(suffixed);
      if (suffixedText) return suffixedText;
    } else if (Array.isArray(suffixed) && suffixed.length === 1) {
      var suffixedSingle = cleanText(suffixed[0]);
      if (suffixedSingle) return suffixedSingle;
    }

    return null;
  }

  /**
   * Build a matcher over enabled Version files.
   * When options.language is given, only files of that actualLanguage are used.
   * Files are tried in array order; callers can sort by preference.
   */
  function createMatcher(files, options) {
    options = options || {};
    var language = options.language ? String(options.language).toLowerCase() : null;
    var entries = [];
    (files || []).forEach(function (file) {
      if (!file || file.enabled === false) return;
      var fileLang = String(file.actualLanguage || file.language || "").toLowerCase();
      if (language && fileLang !== language) return;
      entries.push({ file: file, map: segmentMap(file) });
    });

    return {
      files: entries.map(function (e) {
        return e.file;
      }),
      lookup: function (ref) {
        var normalized = normalizeRef(ref);
        if (!normalized) return null;
        for (var i = 0; i < entries.length; i++) {
          var text = lookupInMap(entries[i].map, normalized);
          if (text !== null) {
            return { text: text, file: entries[i].file };
          }
        }
        return null;
      },
    };
  }

  /**
   * For a list of refs on the current page and enabled files, count how many
   * refs each file can translate. Returns entries sorted by input order with
   * `matchCount`, plus the language to display: the preferred language if it
   * has any match, otherwise the language with the most matches.
   */
  function analyzePage(files, refs, preferredLanguage) {
    var uniqueRefs = [];
    var seen = Object.create(null);
    (refs || []).forEach(function (ref) {
      var r = normalizeRef(ref);
      if (!r || seen[r]) return;
      seen[r] = true;
      uniqueRefs.push(r);
    });

    var filesOut = [];
    var byLanguage = Object.create(null);
    var refsByLanguage = Object.create(null);
    (files || []).forEach(function (file) {
      if (!file || file.enabled === false) return;
      var map = segmentMap(file);
      var refsMatched = [];
      uniqueRefs.forEach(function (ref) {
        if (lookupInMap(map, ref) !== null) refsMatched.push(ref);
      });
      var lang = String(file.actualLanguage || file.language || "").toLowerCase();
      filesOut.push({
        file: file,
        language: lang,
        matchCount: refsMatched.length,
        matchedRefs: refsMatched,
      });
      if (refsMatched.length) {
        byLanguage[lang] = (byLanguage[lang] || 0) + refsMatched.length;
        var languageRefs = refsByLanguage[lang] || (refsByLanguage[lang] = new Set());
        refsMatched.forEach(function (ref) {
          languageRefs.add(ref);
        });
      }
    });

    var preferred = preferredLanguage ? String(preferredLanguage).toLowerCase() : null;
    var language = null;
    if (preferred && byLanguage[preferred]) {
      language = preferred;
    } else {
      var best = 0;
      Object.keys(byLanguage).forEach(function (lang) {
        if (byLanguage[lang] > best) {
          best = byLanguage[lang];
          language = lang;
        }
      });
    }

    return {
      totalRefs: uniqueRefs.length,
      refs: uniqueRefs,
      language: language,
      matchedRefs: language ? uniqueRefs.filter(function (ref) {
        return refsByLanguage[language].has(ref);
      }) : [],
      files: filesOut,
    };
  }

  function parseCSVRows(text) {
    var rows = [];
    var row = [];
    var field = "";
    var inQuotes = false;
    var input = String(text || "").replace(/^\uFEFF/, "");

    for (var i = 0; i < input.length; i++) {
      var c = input[i];
      if (inQuotes) {
        if (c === '"') {
          if (input[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          field += c;
        }
      } else if (c === '"') {
        inQuotes = true;
      } else if (c === ",") {
        row.push(field);
        field = "";
      } else if (c === "\n" || c === "\r") {
        if (c === "\r" && input[i + 1] === "\n") i++;
        row.push(field);
        field = "";
        if (row.length > 1 || row[0] !== "") rows.push(row);
        row = [];
      } else {
        field += c;
      }
    }
    if (field.length || row.length) {
      row.push(field);
      if (row.length > 1 || row[0] !== "") rows.push(row);
    }
    return rows;
  }

  function languageFromTitle(title) {
    var m = /\[([a-z]{2,3})\]\s*$/i.exec(String(title || ""));
    return m ? m[1].toLowerCase() : null;
  }

  function languageFromFilename(filename) {
    var name = String(filename || "");
    var bracket = /\[([a-z]{2,3})\]\.[a-z0-9]+$/i.exec(name);
    if (bracket) return bracket[1].toLowerCase();
    var dunder = /__([a-z]{2,3})\.[a-z0-9]+$/i.exec(name);
    if (dunder) return dunder[1].toLowerCase();
    return null;
  }

  function titleFromFilename(filename) {
    var name = String(filename || "").split(/[\\/]/).pop() || "";
    var stripped = name.replace(/\.[a-z0-9]+$/i, "");
    var bracket = stripped.replace(/\s*\[[a-z]{2,3}\]\s*$/i, "");
    var dunder = bracket.split("__")[0];
    return (dunder || stripped).replace(/_/g, " ").trim();
  }

  function normalizeFileObject(data, filename) {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("Fichier JSON invalide : objet attendu.");
    }
    if (!data.segments || typeof data.segments !== "object" || Array.isArray(data.segments)) {
      throw new Error("Fichier JSON invalide : propriété « segments » manquante.");
    }

    var segments = {};
    var count = 0;
    var skipped = 0;
    Object.keys(data.segments).forEach(function (key) {
      var normalizedKey = normalizeRef(key);
      var value = normalizeSegmentValue(data.segments[key]);
      if (!normalizedKey || value === null) {
        skipped++;
        return;
      }
      segments[normalizedKey] = value;
      count++;
    });
    if (count === 0) {
      throw new Error("Aucun segment exploitable dans ce fichier.");
    }

    var indexTitle =
      typeof data.indexTitle === "string" && data.indexTitle.trim()
        ? data.indexTitle.trim()
        : titleFromFilename(filename) || "Index inconnu";
    var actualLanguage = String(
      data.actualLanguage ||
        languageFromTitle(data.versionTitle) ||
        languageFromFilename(filename) ||
        data.language ||
        "en"
    ).toLowerCase();
    var language = String(data.language || "en").toLowerCase();
    var versionTitle =
      typeof data.versionTitle === "string" && data.versionTitle.trim()
        ? data.versionTitle.trim()
        : "Sefaria Translation Studio [" + actualLanguage + "]";

    return {
      indexTitle: indexTitle,
      versionTitle: versionTitle,
      language: language,
      actualLanguage: actualLanguage,
      versionSource: typeof data.versionSource === "string" ? data.versionSource : "",
      license: typeof data.license === "string" ? data.license : "",
      segments: segments,
      segmentCount: count,
      skippedSegments: skipped,
    };
  }

  function parseJSONFile(text, filename) {
    var data;
    try {
      data = JSON.parse(String(text || "").replace(/^\uFEFF/, ""));
    } catch (err) {
      throw new Error("JSON illisible : " + (err && err.message ? err.message : err));
    }
    return normalizeFileObject(data, filename);
  }

  function parseCSVFile(text, filename) {
    var rows = parseCSVRows(text);
    if (!rows.length) throw new Error("Fichier CSV vide.");

    var meta = {};
    var start = 0;
    while (start < rows.length) {
      var first = String(rows[start][0] || "").trim();
      var mapped = METADATA_KEYS[first.toLowerCase()];
      if (!mapped) break;
      meta[mapped] = String(rows[start][1] || "").trim();
      start++;
    }

    var segments = {};
    var count = 0;
    for (var i = start; i < rows.length; i++) {
      var row = rows[i];
      var ref = normalizeRef(row[0]);
      if (!ref) continue;
      var value = row.length > 2 ? row.slice(1).join(",") : row[1];
      if (typeof value !== "string") continue;
      segments[ref] = value;
      count++;
    }
    if (count === 0) throw new Error("Aucun segment exploitable dans ce CSV.");

    var actualLanguage = String(
      languageFromTitle(meta.versionTitle) ||
        languageFromFilename(filename) ||
        (meta.language && meta.language.length <= 3 ? meta.language : "") ||
        "en"
    ).toLowerCase();

    return normalizeFileObject(
      {
        indexTitle: meta.indexTitle || titleFromFilename(filename),
        versionTitle: meta.versionTitle || "Sefaria Translation Studio [" + actualLanguage + "]",
        language: meta.language || "en",
        actualLanguage: actualLanguage,
        versionSource: meta.versionSource || "",
        license: meta.license || "",
        segments: segments,
      },
      filename
    );
  }

  /**
   * Parse a Version JSON file or a Studio CSV export.
   * @param {{ name?: string, text: string }} input
   */
  function parseTranslationFile(input) {
    var name = (input && input.name) || "";
    var text = (input && input.text) || "";
    var lower = name.toLowerCase();
    var trimmed = String(text).replace(/^\uFEFF/, "").trimStart();

    if (lower.endsWith(".csv")) return parseCSVFile(text, name);
    if (lower.endsWith(".json") || trimmed.startsWith("{")) {
      return parseJSONFile(text, name);
    }
    if (trimmed.startsWith("Index Title,") || /^"?Index Title"?\s*,/i.test(trimmed)) {
      return parseCSVFile(text, name);
    }
    // Last resort: try JSON for error message clarity.
    return parseJSONFile(text, name);
  }

  function sanitizeHref(href) {
    var value = String(href || "").trim();
    if (!value) return null;
    if (value.startsWith("/")) return value;
    if (/^https?:\/\//i.test(value)) return value;
    if (/^mailto:/i.test(value)) return value;
    return null;
  }

  return {
    LANGUAGE_LABELS: LANGUAGE_LABELS,
    languageLabel: languageLabel,
    hashString: hashString,
    normalizeRef: normalizeRef,
    refTitle: refTitle,
    buildSegmentMap: buildSegmentMap,
    createMatcher: createMatcher,
    analyzePage: analyzePage,
    parseCSVRows: parseCSVRows,
    parseTranslationFile: parseTranslationFile,
    sanitizeHref: sanitizeHref,
  };
});
