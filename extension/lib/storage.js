/*
 * chrome.storage.local persistence for loaded translation files.
 * Shared by the content script panel, the popup manager and the background
 * folder-sync service worker.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory;
  } else {
    root.STSStorage = factory(root.STSMatching);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (M) {
  "use strict";

  var INDEX_KEY = "sts:index";
  var FILE_PREFIX = "sts:file:";
  var SETTINGS_KEY = "sts:settings";
  var SYNC_KEY = "sts:sync";
  var DEFAULT_SETTINGS = { enabled: true, collapsed: false, preferredLanguage: "", targetLanguage: "" };
  var DEFAULT_SYNC = { enabled: false, baseUrl: "http://localhost:3000" };
  var settingsWrite = Promise.resolve();

  function local() {
    return chrome.storage.local;
  }

  async function read(key) {
    var result = await local().get(key);
    return result[key];
  }

  async function write(obj) {
    await local().set(obj);
  }

  async function getSettings() {
    var stored = (await read(SETTINGS_KEY)) || {};
    return Object.assign({}, DEFAULT_SETTINGS, stored);
  }

  function updateSettings(patch) {
    var update = settingsWrite.then(async function () {
      var current = await getSettings();
      var next = Object.assign({}, current, patch);
      await write({ [SETTINGS_KEY]: next });
      return next;
    });
    settingsWrite = update.catch(function () {});
    return update;
  }

  async function getSync() {
    var stored = (await read(SYNC_KEY)) || {};
    return Object.assign({}, DEFAULT_SYNC, stored);
  }

  async function updateSync(patch) {
    var current = await getSync();
    var next = Object.assign({}, current, patch);
    await write({ [SYNC_KEY]: next });
    return next;
  }

  async function listFilesMeta() {
    var index = await read(INDEX_KEY);
    return Array.isArray(index) ? index : [];
  }

  function fileWithMeta(meta, data) {
    if (!data) return null;
    return Object.assign({}, data, {
      id: meta.id,
      filename: meta.filename || data.filename || "",
      enabled: meta.enabled !== false,
      loadedAt: meta.loadedAt || data.loadedAt || 0,
      source: meta.source || data.source || "manual",
      contentHash: meta.contentHash || data.contentHash || "",
    });
  }

  async function loadAllFiles() {
    var metas = await listFilesMeta();
    if (!metas.length) return [];
    var files = await local().get(metas.map(function (meta) {
      return FILE_PREFIX + meta.id;
    }));
    return metas.map(function (meta) {
      return fileWithMeta(meta, files[FILE_PREFIX + meta.id]);
    }).filter(Boolean);
  }

  function lookupManifest(file) {
    return {
      refTitlesV1: Array.from(new Set(Object.keys(file.segments || {}).map(M.refTitle))),
      lookupLanguageV1: String(file.actualLanguage || file.language || "").toLowerCase(),
    };
  }

  /**
   * Cache the catalog and payloads for the refs currently mounted in a tab.
   * Legacy files have no ref-title manifest and remain candidates everywhere.
   */
  function createLibraryReader() {
    var index = null;
    var files = new Map();

    return {
      load: async function load(refs, language) {
        var titles = new Set((refs || []).map(M.normalizeRef).filter(Boolean).map(M.refTitle));
        if (!titles.size) {
          files.clear();
          return [];
        }
        if (!index) index = listFilesMeta();
        var currentIndex = index;
        var metas;
        try {
          metas = await currentIndex;
        } catch (err) {
          if (index === currentIndex) index = null;
          throw err;
        }
        // The index changed before its first read completed.
        if (index !== currentIndex) return load(refs, language);

        var candidates = metas.filter(function (meta) {
          if (meta.enabled === false) return false;
          if (!Array.isArray(meta.refTitlesV1)) return true;
          if (language && typeof meta.lookupLanguageV1 === "string" && meta.lookupLanguageV1 !== language) {
            return false;
          }
          return meta.refTitlesV1.some(function (title) {
            return titles.has(title);
          });
        });
        var keys = new Set(candidates.map(function (meta) {
          return FILE_PREFIX + meta.id;
        }));
        files.forEach(function (_, key) {
          if (!keys.has(key)) files.delete(key);
        });
        var missing = Array.from(keys).filter(function (key) {
          return !files.has(key);
        });
        if (missing.length) {
          var batch = local().get(missing);
          missing.forEach(function (key) {
            var pending = batch.then(function (result) {
              return result[key];
            }).catch(function (err) {
              if (files.get(key) === pending) files.delete(key);
              throw err;
            });
            files.set(key, pending);
          });
        }
        return (await Promise.all(candidates.map(async function (meta) {
          return fileWithMeta(meta, await files.get(FILE_PREFIX + meta.id));
        }))).filter(Boolean);
      },
      invalidate(changes) {
        if (Object.hasOwn(changes, INDEX_KEY)) index = null;
        Object.keys(changes).forEach(function (key) {
          if (key.indexOf(FILE_PREFIX) === 0) files.delete(key);
        });
      },
    };
  }

  function newId() {
    return "f_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
  }

  function metaIdentity(meta) {
    return (
      String(meta.indexTitle || "") +
      "\u0000" +
      String(meta.actualLanguage || "") +
      "\u0000" +
      String(meta.versionTitle || "")
    );
  }

  function buildFolderMeta(id, parsed, entry, enabled, now) {
    return {
      id: id,
      filename: entry.filename,
      indexTitle: parsed.indexTitle,
      versionTitle: parsed.versionTitle,
      language: parsed.language,
      actualLanguage: parsed.actualLanguage,
      versionSource: parsed.versionSource || "",
      license: parsed.license || "",
      segmentCount: parsed.segmentCount,
      skippedSegments: parsed.skippedSegments || 0,
      ...lookupManifest(parsed),
      enabled: enabled !== false,
      loadedAt: now,
      source: "folder",
      contentHash: entry.contentHash || "",
    };
  }

  function buildFolderData(id, parsed, entry, enabled, now) {
    return Object.assign({}, parsed, {
      id: id,
      filename: entry.filename,
      enabled: enabled !== false,
      loadedAt: now,
      source: "folder",
      contentHash: entry.contentHash || "",
    });
  }

  /**
   * Save a parsed translation file. Re-loading the same index + language +
   * versionTitle replaces the existing version in place.
   * @returns {Promise<{meta: object, replaced: boolean}>}
   */
  async function addFile(parsed, filename) {
    var metas = await listFilesMeta();
    var existing = metas.find(function (m) {
      return (
        m.indexTitle === parsed.indexTitle &&
        m.actualLanguage === parsed.actualLanguage &&
        m.versionTitle === parsed.versionTitle
      );
    });
    var id = existing ? existing.id : newId();
    var now = Date.now();
    var meta = {
      id: id,
      filename: filename || (existing && existing.filename) || "",
      indexTitle: parsed.indexTitle,
      versionTitle: parsed.versionTitle,
      language: parsed.language,
      actualLanguage: parsed.actualLanguage,
      versionSource: parsed.versionSource || "",
      license: parsed.license || "",
      segmentCount: parsed.segmentCount,
      skippedSegments: parsed.skippedSegments || 0,
      ...lookupManifest(parsed),
      enabled: true,
      loadedAt: now,
      source: "manual",
    };
    var data = Object.assign({}, parsed, {
      id: id,
      filename: meta.filename,
      enabled: true,
      loadedAt: now,
      source: "manual",
    });
    var nextIndex = [meta].concat(
      metas.filter(function (m) {
        return m.id !== id;
      })
    );
    var payload = {};
    payload[FILE_PREFIX + id] = data;
    payload[INDEX_KEY] = nextIndex;
    await write(payload);
    return { meta: meta, replaced: !!existing };
  }

  function isUnchangedFolderFile(meta, entry) {
    return (
      entry &&
      meta.source === "folder" &&
      meta.filename === entry.filename &&
      meta.contentHash === entry.contentHash
    );
  }

  /**
   * Reconcile the files synced from the Studio folder with chrome.storage.local.
   * - Folder-sourced files absent from `entries` are removed.
   * - Manual files are never removed.
   * - Existing enabled state is preserved; unchanged file payloads are not rewritten.
   * - options.preserveFilenames lists folder files that failed to parse this
   *   round and must keep their previously synced copy.
   * @returns {Promise<{added: number, updated: number, removed: number, unchanged: number}>}
   */
  async function applyFolderSync(entries, options) {
    options = options || {};
    var preserve = Object.create(null);
    (options.preserveFilenames || []).forEach(function (name) {
      preserve[name] = true;
    });

    var batch = Object.create(null);
    (entries || []).forEach(function (entry) {
      if (!entry || !entry.parsed) return;
      batch[metaIdentity(entry.parsed)] = entry;
    });

    var metas = await listFilesMeta();
    var legacyKeys = metas.filter(function (meta) {
      return !Array.isArray(meta.refTitlesV1) && isUnchangedFolderFile(meta, batch[metaIdentity(meta)]);
    }).map(function (meta) {
      return FILE_PREFIX + meta.id;
    });
    var backfilled = false;
    if (legacyKeys.length) {
      // Read the catalog together with the legacy payloads so the manifest
      // describes the stored version even if the index changed since the first read.
      var snapshot = await local().get([INDEX_KEY].concat(legacyKeys));
      metas = Array.isArray(snapshot[INDEX_KEY]) ? snapshot[INDEX_KEY] : [];
      metas = metas.map(function (meta) {
        var data = snapshot[FILE_PREFIX + meta.id];
        if (
          !data || !data.segments || Array.isArray(meta.refTitlesV1) ||
          !isUnchangedFolderFile(meta, batch[metaIdentity(meta)])
        ) return meta;
        backfilled = true;
        return Object.assign({}, meta, lookupManifest(data));
      });
    }
    var now = Date.now();
    var payload = {};
    var removedIds = [];
    var byIdentity = Object.create(null);
    var kept = [];

    metas.forEach(function (meta) {
      var identity = metaIdentity(meta);
      if (meta.source === "folder") {
        if (batch[identity] || preserve[meta.filename]) {
          byIdentity[identity] = meta;
          kept.push(meta);
        } else {
          removedIds.push(meta.id);
          payload[FILE_PREFIX + meta.id] = null;
        }
        return;
      }
      // Manual files stay untouched unless the folder provides the same
      // index + language + version; the folder then becomes the source.
      if (batch[identity]) {
        byIdentity[identity] = meta;
      } else {
        kept.push(meta);
      }
    });

    var created = [];
    var added = 0;
    var updated = 0;
    var unchanged = 0;
    var processed = Object.create(null);

    (entries || []).forEach(function (entry) {
      if (!entry || !entry.parsed) return;
      var parsed = entry.parsed;
      var identity = metaIdentity(parsed);
      if (batch[identity] !== entry || processed[identity]) return;
      processed[identity] = true;
      var existing = byIdentity[identity];
      if (existing) {
        delete byIdentity[identity];
        if (isUnchangedFolderFile(existing, entry)) {
          unchanged++;
          return;
        }
        var enabled = existing.enabled !== false;
        var meta = buildFolderMeta(existing.id, parsed, entry, enabled, now);
        payload[FILE_PREFIX + existing.id] = buildFolderData(existing.id, parsed, entry, enabled, now);
        var replaced = false;
        for (var i = 0; i < kept.length; i++) {
          if (kept[i].id === existing.id) {
            kept[i] = meta;
            replaced = true;
            break;
          }
        }
        if (!replaced) kept.push(meta);
        updated++;
        return;
      }
      var id = newId();
      created.push(buildFolderMeta(id, parsed, entry, true, now));
      payload[FILE_PREFIX + id] = buildFolderData(id, parsed, entry, true, now);
      added++;
    });

    if (!backfilled && added === 0 && updated === 0 && removedIds.length === 0) {
      return { added: 0, updated: 0, removed: 0, unchanged: unchanged };
    }

    payload[INDEX_KEY] = created.concat(kept);
    await write(payload);

    if (removedIds.length) {
      try {
        await local().remove(
          removedIds.map(function (id) {
            return FILE_PREFIX + id;
          })
        );
      } catch {
        // ignore: null assignment already hides the removed files
      }
    }

    return { added: added, updated: updated, removed: removedIds.length, unchanged: unchanged };
  }

  async function updateFileMeta(id, patch) {
    var metas = await listFilesMeta();
    var nextIndex = metas.map(function (m) {
      return m.id === id ? Object.assign({}, m, patch) : m;
    });
    await write({ [INDEX_KEY]: nextIndex });
  }

  async function setFileEnabled(id, enabled) {
    await updateFileMeta(id, { enabled: !!enabled });
  }

  async function setAllFilesEnabled(enabled) {
    var metas = await listFilesMeta();
    var nextIndex = metas.map(function (m) {
      return Object.assign({}, m, { enabled: !!enabled });
    });
    await write({ [INDEX_KEY]: nextIndex });
  }

  async function removeFile(id) {
    var metas = await listFilesMeta();
    var nextIndex = metas.filter(function (m) {
      return m.id !== id;
    });
    var payload = { [INDEX_KEY]: nextIndex };
    payload[FILE_PREFIX + id] = null;
    await write(payload);
    try {
      await local().remove(FILE_PREFIX + id);
    } catch {
      // ignore: null assignment already hides the file
    }
  }

  return {
    INDEX_KEY: INDEX_KEY,
    FILE_PREFIX: FILE_PREFIX,
    SETTINGS_KEY: SETTINGS_KEY,
    SYNC_KEY: SYNC_KEY,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    DEFAULT_SYNC: DEFAULT_SYNC,
    getSettings: getSettings,
    updateSettings: updateSettings,
    getSync: getSync,
    updateSync: updateSync,
    listFilesMeta: listFilesMeta,
    loadAllFiles: loadAllFiles,
    createLibraryReader: createLibraryReader,
    addFile: addFile,
    applyFolderSync: applyFolderSync,
    updateFileMeta: updateFileMeta,
    setFileEnabled: setFileEnabled,
    setAllFilesEnabled: setAllFilesEnabled,
    removeFile: removeFile,
  };
});
