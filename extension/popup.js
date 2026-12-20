/* global chrome */
(function () {
  "use strict";

  var M = globalThis.STSMatching;
  var S = globalThis.STSStorage;
  var F = globalThis.STSFolderSync;

  var els = {
    globalEnabled: document.getElementById("global-enabled"),
    targetLanguage: document.getElementById("target-language"),
    dropzone: document.getElementById("dropzone"),
    fileInput: document.getElementById("file-input"),
    notice: document.getElementById("notice"),
    fileCount: document.getElementById("file-count"),
    emptyState: document.getElementById("empty-state"),
    fileList: document.getElementById("file-list"),
    enableAll: document.getElementById("enable-all"),
    disableAll: document.getElementById("disable-all"),
    folderSyncEnabled: document.getElementById("folder-sync-enabled"),
    studioUrl: document.getElementById("studio-url"),
    syncNow: document.getElementById("sync-now"),
    syncOverview: document.getElementById("sync-overview"),
    syncStatus: document.getElementById("sync-status"),
  };

  var settings = Object.assign({}, S.DEFAULT_SETTINGS);
  var sync = Object.assign({}, S.DEFAULT_SYNC);
  var metas = [];
  var syncing = false;
  var noticeTimer = null;
  var reloadId = 0;

  F.TARGET_LANGUAGES.forEach(function (code) {
    var option = new Option(M.languageLabel(code), code);
    option.lang = code;
    els.targetLanguage.add(option);
  });

  function showNotice(message, isError, persist) {
    if (noticeTimer) {
      clearTimeout(noticeTimer);
      noticeTimer = null;
    }
    if (!message) {
      els.notice.classList.remove("show", "error");
      els.notice.textContent = "";
      return;
    }
    els.notice.textContent = message;
    els.notice.classList.toggle("error", !!isError);
    els.notice.classList.add("show");
    if (!isError && !persist) {
      noticeTimer = setTimeout(function () {
        els.notice.classList.remove("show");
      }, 6000);
    }
  }

  function sendMessage(message) {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage(message, function (response) {
          void chrome.runtime.lastError;
          resolve(response || null);
        });
      } catch (err) {
        resolve({ ok: false, error: err && err.message ? err.message : String(err) });
      }
    });
  }

  function formatRelative(ts) {
    if (!ts) return "";
    var diff = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (diff < 5) return "à l’instant";
    if (diff < 60) return "il y a " + diff + " s";
    if (diff < 3600) return "il y a " + Math.round(diff / 60) + " min";
    return new Date(ts).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  }

  function renderSync() {
    els.folderSyncEnabled.checked = sync.enabled === true;
    if (document.activeElement !== els.studioUrl) {
      els.studioUrl.value = sync.baseUrl || S.DEFAULT_SYNC.baseUrl;
    }
    els.syncNow.disabled = syncing;
    els.syncNow.textContent = syncing ? "Synchro…" : "Synchroniser";
    els.syncStatus.classList.remove("error");

    var ignored = Array.isArray(sync.syncErrors) && sync.syncErrors.length > 0;
    var needsAttention = !syncing && (Boolean(sync.lastError) || ignored);
    var overview = syncing ? "En cours…" : needsAttention ? "À vérifier" : sync.enabled ? "Auto" : "Auto désactivée";
    if (els.syncOverview.textContent !== overview) els.syncOverview.textContent = overview;
    els.syncOverview.classList.toggle("error", needsAttention);

    var text = "";
    var title = "";
    if (syncing) {
      text = "Synchronisation en cours…";
    } else if (sync.lastError) {
      els.syncStatus.classList.add("error");
      text = "Échec : " + sync.lastError;
      if (sync.lastSuccessAt) {
        text += "\nDernière réussite : " + formatRelative(sync.lastSuccessAt);
      }
    } else if (sync.lastSuccessAt) {
      var count = typeof sync.folderFileCount === "number" ? sync.folderFileCount : 0;
      text =
        "Dernière synchro : " +
        formatRelative(sync.lastSuccessAt) +
        " · " +
        count +
        " fichier" +
        (count > 1 ? "s" : "") +
        " dans le dossier";
      if (sync.directory) text += "\n" + sync.directory;
      if (ignored) {
        text +=
          "\n" +
          sync.syncErrors.length +
          " fichier" +
          (sync.syncErrors.length > 1 ? "s" : "") +
          " ignoré" +
          (sync.syncErrors.length > 1 ? "s" : "");
        title = sync.syncErrors.join("\n");
      } else if (sync.lastSummary) {
        var summary = sync.lastSummary;
        var bits = [];
        if (summary.added) bits.push(summary.added + " ajouté" + (summary.added > 1 ? "s" : ""));
        if (summary.updated) bits.push(summary.updated + " mis à jour");
        if (summary.removed) bits.push(summary.removed + " retiré" + (summary.removed > 1 ? "s" : ""));
        if (bits.length) text += "\n" + bits.join(" · ");
      }
      if (sync.enabled !== true) {
        text += "\nSynchronisation automatique désactivée.";
      }
    } else if (sync.enabled === true) {
      text = "En attente de synchronisation avec le Studio local.";
    } else {
      text = "Synchronisation automatique désactivée.";
    }
    els.syncStatus.textContent = text;
    els.syncStatus.title = title;
  }

  function render() {
    els.globalEnabled.checked = settings.enabled !== false;
    els.targetLanguage.value = F.targetLanguageCode(settings.targetLanguage) || "";
    els.fileCount.textContent = String(metas.length);
    els.emptyState.hidden = metas.length > 0;
    els.enableAll.hidden = metas.length === 0;
    els.disableAll.hidden = metas.length === 0;
    renderSync();

    els.fileList.textContent = "";
    metas.forEach(function (meta) {
      var enabled = meta.enabled !== false;
      var isFolder = meta.source === "folder";
      var li = document.createElement("li");
      li.className = "file-item" + (enabled ? "" : " disabled");
      li.setAttribute("data-id", meta.id);

      var main = document.createElement("div");
      main.className = "file-item-main";

      var top = document.createElement("div");
      top.className = "file-item-top";
      var index = document.createElement("span");
      index.className = "file-item-index";
      index.textContent = meta.indexTitle;
      var lang = document.createElement("span");
      lang.className = "lang-pill";
      lang.textContent = String(meta.actualLanguage || "").toUpperCase() || "??";
      lang.title = M.languageLabel(meta.actualLanguage);
      top.appendChild(index);
      top.appendChild(lang);
      if (isFolder) {
        var source = document.createElement("span");
        source.className = "source-pill";
        source.textContent = "Dossier Studio";
        source.title = meta.filename
          ? "Synchronisé depuis le dossier Studio (" + meta.filename + ")"
          : "Synchronisé depuis le dossier Studio";
        top.appendChild(source);
      }

      var version = document.createElement("div");
      version.className = "file-item-version";
      version.textContent = meta.versionTitle || "";

      var metaLine = document.createElement("div");
      metaLine.className = "file-item-meta";
      var parts = [
        String(meta.segmentCount || 0) + " segment" + (meta.segmentCount > 1 ? "s" : ""),
      ];
      if (meta.skippedSegments) parts.push(meta.skippedSegments + " ignoré" + (meta.skippedSegments > 1 ? "s" : ""));
      if (meta.filename) parts.push(meta.filename);
      metaLine.textContent = parts.join(" · ");

      main.appendChild(top);
      main.appendChild(version);
      main.appendChild(metaLine);

      var actions = document.createElement("div");
      actions.className = "file-item-actions";

      var toggle = document.createElement("input");
      toggle.type = "checkbox";
      toggle.className = "switch";
      toggle.checked = enabled;
      toggle.setAttribute("data-action", "toggle");
      toggle.setAttribute("aria-label", "Activer " + meta.indexTitle);
      toggle.title = enabled ? "Désactiver ce fichier" : "Activer ce fichier";
      actions.appendChild(toggle);

      if (!isFolder) {
        var remove = document.createElement("button");
        remove.type = "button";
        remove.className = "icon-btn";
        remove.setAttribute("data-action", "remove");
        remove.setAttribute("aria-label", "Supprimer " + meta.indexTitle);
        remove.title = "Supprimer ce fichier";
        remove.textContent = "×";
        actions.appendChild(remove);
      }

      li.appendChild(main);
      li.appendChild(actions);
      els.fileList.appendChild(li);
    });
  }

  async function reload() {
    var id = ++reloadId;
    try {
      var results = await Promise.all([S.getSettings(), S.listFilesMeta(), S.getSync()]);
      if (id !== reloadId) return;
      settings = results[0];
      metas = results[1];
      sync = results[2];
      els.targetLanguage.disabled = false;
    } catch (err) {
      showNotice("Impossible de lire le stockage de l’extension : " + (err && err.message ? err.message : err), true, true);
    }
    render();
  }

  async function saveStudioUrl() {
    var normalized;
    try {
      normalized = F.normalizeBaseUrl(els.studioUrl.value);
    } catch (err) {
      showNotice(err && err.message ? err.message : String(err), true, true);
      return false;
    }
    if (!F.isLocalStudioUrl(normalized)) {
      showNotice(
        "Adresse locale requise : http://localhost:3000 ou http://127.0.0.1:3000.",
        true,
        true
      );
      return false;
    }
    els.studioUrl.value = normalized;
    if (normalized !== sync.baseUrl) {
      sync = await S.updateSync({ baseUrl: normalized });
      renderSync();
    }
    return true;
  }

  async function runSyncNow() {
    if (syncing) return;
    if (!(await saveStudioUrl())) return;
    syncing = true;
    renderSync();
    try {
      var result = await sendMessage({ type: "sts:sync-now" });
      if (result && result.ok === false && result.error) {
        showNotice("Synchronisation impossible : " + result.error, true, true);
      }
    } finally {
      syncing = false;
      await reload();
    }
  }

  async function loadFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    var loaded = [];
    var errors = [];
    for (var i = 0; i < files.length; i++) {
      var file = files[i];
      try {
        var text = await file.text();
        var parsed = M.parseTranslationFile({ name: file.name, text: text });
        var result = await S.addFile(parsed, file.name);
        loaded.push(
          parsed.indexTitle +
            " [" +
            String(parsed.actualLanguage).toUpperCase() +
            "] — " +
            parsed.segmentCount +
            " segment" +
            (parsed.segmentCount > 1 ? "s" : "") +
            (result.replaced ? " (version mise à jour)" : "")
        );
      } catch (err) {
        errors.push(file.name + " : " + (err && err.message ? err.message : String(err)));
      }
    }
    var message = "";
    if (loaded.length) {
      message =
        loaded.length +
        " fichier" +
        (loaded.length > 1 ? "s" : "") +
        " chargé" +
        (loaded.length > 1 ? "s" : "") +
        " :\n" +
        loaded.join("\n");
    }
    if (errors.length) {
      message += (message ? "\n" : "") + errors.join("\n");
    }
    showNotice(message, errors.length > 0 && loaded.length === 0);
    await reload();
  }

  els.globalEnabled.addEventListener("change", async function () {
    settings = await S.updateSettings({ enabled: els.globalEnabled.checked });
    render();
  });

  els.targetLanguage.addEventListener("change", async function () {
    try {
      settings = await S.updateSettings({ targetLanguage: els.targetLanguage.value });
    } catch (err) {
      showNotice("Impossible d’enregistrer la langue : " + (err && err.message ? err.message : err), true, true);
    }
    render();
  });

  els.folderSyncEnabled.addEventListener("change", async function () {
    var enabled = els.folderSyncEnabled.checked;
    sync = await S.updateSync({ enabled: enabled });
    if (enabled) {
      syncing = true;
      renderSync();
      var result = await sendMessage({ type: "sts:sync-now" });
      if (result && result.ok === false && result.error) {
        showNotice("Synchronisation impossible : " + result.error, true, true);
      }
      syncing = false;
    }
    await reload();
  });

  els.syncNow.addEventListener("click", function () {
    runSyncNow();
  });

  els.studioUrl.addEventListener("change", async function () {
    var before = sync.baseUrl;
    if (!(await saveStudioUrl())) return;
    if (sync.baseUrl !== before && sync.enabled === true) {
      await runSyncNow();
    } else {
      renderSync();
    }
  });

  els.studioUrl.addEventListener("keydown", function (event) {
    if (event.key === "Enter") {
      event.preventDefault();
      els.studioUrl.blur();
    }
  });

  els.dropzone.addEventListener("click", function () {
    els.fileInput.click();
  });
  ["dragenter", "dragover"].forEach(function (name) {
    els.dropzone.addEventListener(name, function (event) {
      event.preventDefault();
      els.dropzone.classList.add("dragging");
    });
  });
  ["dragleave", "dragend"].forEach(function (name) {
    els.dropzone.addEventListener(name, function (event) {
      event.preventDefault();
      els.dropzone.classList.remove("dragging");
    });
  });
  els.dropzone.addEventListener("drop", function (event) {
    event.preventDefault();
    els.dropzone.classList.remove("dragging");
    if (event.dataTransfer && event.dataTransfer.files) {
      loadFiles(event.dataTransfer.files);
    }
  });
  els.fileInput.addEventListener("change", function () {
    var files = Array.prototype.slice.call(els.fileInput.files || []);
    els.fileInput.value = "";
    loadFiles(files);
  });

  els.enableAll.addEventListener("click", async function () {
    await S.setAllFilesEnabled(true);
    await reload();
  });
  els.disableAll.addEventListener("click", async function () {
    await S.setAllFilesEnabled(false);
    await reload();
  });

  els.fileList.addEventListener("change", async function (event) {
    var target = event.target;
    if (!target || target.getAttribute("data-action") !== "toggle") return;
    var item = target.closest(".file-item");
    if (!item) return;
    await S.setFileEnabled(item.getAttribute("data-id"), target.checked);
    await reload();
  });

  els.fileList.addEventListener("click", async function (event) {
    var target = event.target.closest ? event.target.closest("button[data-action='remove']") : null;
    if (!target) return;
    var item = target.closest(".file-item");
    if (!item) return;
    await S.removeFile(item.getAttribute("data-id"));
    await reload();
  });

  try {
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== "local") return;
      var relevant = Object.keys(changes).some(function (key) {
        return (
          key === S.INDEX_KEY ||
          key === S.SETTINGS_KEY ||
          key === S.SYNC_KEY ||
          key.indexOf(S.FILE_PREFIX) === 0
        );
      });
      if (relevant) reload();
    });
  } catch {
    // ignore
  }

  reload().then(function () {
    if (sync.enabled === true) {
      sendMessage({ type: "sts:sync-if-enabled" });
    }
  });
})();
