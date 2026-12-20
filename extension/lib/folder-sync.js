/*
 * Pure helpers for syncing the Studio folder through the local Studio server:
 * URL normalization and parsing of the GET /api/version-files listing.
 *
 * UMD-style: loaded by background.js via importScripts, by popup.html as a
 * classic script, and via require() in tests.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    // In CommonJS, export the factory so callers pass matching.js without a
    // bundled dependency: require("../lib/folder-sync.js")(matching).
    module.exports = factory;
  } else {
    root.STSFolderSync = factory(root.STSMatching);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (M) {
  "use strict";

  var DEFAULT_BASE_URL = "http://localhost:3000";
  var TARGET_LANGUAGES = ["fr", "es", "de", "it", "pt"];

  var TARGET_LANGUAGE_ALIASES = {
    fr: "fr",
    french: "fr",
    francais: "fr",
    es: "es",
    spanish: "es",
    espanol: "es",
    de: "de",
    german: "de",
    deutsch: "de",
    it: "it",
    italian: "it",
    italiano: "it",
    pt: "pt",
    portuguese: "pt",
    portugues: "pt",
  };

  function normalizeBaseUrl(value) {
    var raw = String(value == null ? "" : value).trim();
    if (!raw) return DEFAULT_BASE_URL;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = "http://" + raw;
    var url;
    try {
      url = new URL(raw);
    } catch {
      throw new Error("Adresse du Studio invalide : " + value);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("Adresse du Studio invalide : " + value);
    }
    var pathname = url.pathname.replace(/\/+$/, "");
    return url.origin + pathname;
  }

  function listingUrl(baseUrl) {
    return normalizeBaseUrl(baseUrl) + "/api/version-files";
  }

  function requestUrl(baseUrl) {
    var normalized = normalizeBaseUrl(baseUrl);
    if (!isLocalStudioUrl(normalized)) {
      throw new Error(
        "Adresse locale requise pour le Studio : http://localhost:3000 ou http://127.0.0.1:3000"
      );
    }
    return normalized + "/api/translate-request";
  }

  function isLocalStudioUrl(baseUrl) {
    try {
      var host = new URL(normalizeBaseUrl(baseUrl)).hostname.toLowerCase();
      return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
    } catch {
      return false;
    }
  }

  function foldLanguage(value) {
    var raw = String(value == null ? "" : value).trim().toLowerCase();
    if (!raw) return "";
    try {
      raw = raw.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    } catch {
      // Older engines without String.prototype.normalize keep the raw text.
    }
    return raw;
  }

  function targetLanguageCode(value) {
    var folded = foldLanguage(value);
    if (!folded) return null;
    if (Object.hasOwn(TARGET_LANGUAGE_ALIASES, folded)) return TARGET_LANGUAGE_ALIASES[folded];
    var base = folded.split(/[-_]/)[0];
    return Object.hasOwn(TARGET_LANGUAGE_ALIASES, base) ? TARGET_LANGUAGE_ALIASES[base] : null;
  }

  function normalizeTargetLanguage(value, fallback) {
    return (
      targetLanguageCode(value) ||
      (fallback != null ? targetLanguageCode(fallback) : null) ||
      "fr"
    );
  }

  /**
   * Pick the Studio request target language: a supported preferred language
   * wins, otherwise a supported language already selected for the page,
   * otherwise French.
   */
  function resolveRequestLanguage(preferred, analysisLanguage) {
    return (
      targetLanguageCode(preferred) ||
      targetLanguageCode(analysisLanguage) ||
      "fr"
    );
  }

  function identityOf(parsed) {
    return (
      String(parsed.indexTitle || "") +
      "\u0000" +
      String(parsed.actualLanguage || "") +
      "\u0000" +
      String(parsed.versionTitle || "")
    );
  }

  /**
   * Parse the JSON listing returned by GET /api/version-files.
   * Throws on malformed listings; invalid individual files are reported in
   * `errors` (and their names in `failedFilenames`) so a half-written file
   * cannot break the sync or wipe its previously synced copy.
   */
  function parseListing(payload) {
    if (!payload || typeof payload !== "object" || !Array.isArray(payload.files)) {
      throw new Error("Réponse du Studio invalide (liste de fichiers manquante).");
    }

    var entries = [];
    var errors = [];
    var failedFilenames = [];
    var seenFilenames = [];
    var byIdentity = Object.create(null);

    payload.files.forEach(function (file) {
      if (!file || typeof file !== "object" || typeof file.filename !== "string") return;
      if (!/\.(json|csv)$/i.test(file.filename)) return;
      if (typeof file.content !== "string") return;
      seenFilenames.push(file.filename);
      try {
        var parsed = M.parseTranslationFile({ name: file.filename, text: file.content });
        var entry = {
          filename: file.filename,
          contentHash: M.hashString(file.content),
          parsed: parsed,
          identity: identityOf(parsed),
        };
        var previous = byIdentity[entry.identity];
        if (previous) {
          entries = entries.filter(function (item) {
            return item !== previous;
          });
        }
        byIdentity[entry.identity] = entry;
        entries.push(entry);
      } catch (err) {
        errors.push(file.filename + " : " + (err && err.message ? err.message : String(err)));
        failedFilenames.push(file.filename);
      }
    });

    return {
      directory: typeof payload.directory === "string" ? payload.directory : "",
      entries: entries,
      errors: errors,
      failedFilenames: failedFilenames,
      filenames: seenFilenames,
    };
  }

  return {
    DEFAULT_BASE_URL: DEFAULT_BASE_URL,
    TARGET_LANGUAGES: TARGET_LANGUAGES,
    normalizeBaseUrl: normalizeBaseUrl,
    listingUrl: listingUrl,
    requestUrl: requestUrl,
    isLocalStudioUrl: isLocalStudioUrl,
    targetLanguageCode: targetLanguageCode,
    normalizeTargetLanguage: normalizeTargetLanguage,
    resolveRequestLanguage: resolveRequestLanguage,
    requestTargetLanguage: resolveRequestLanguage,
    identityOf: identityOf,
    parseListing: parseListing,
  };
});
