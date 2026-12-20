/* global chrome, importScripts */
importScripts("lib/matching.js", "lib/storage.js", "lib/folder-sync.js");

(function () {
  "use strict";

  var S = globalThis.STSStorage;
  var FS = globalThis.STSFolderSync;
  var ALARM_NAME = "sts:sync-folder";
  var SYNC_TIMEOUT_MS = 12000;
  var REQUEST_TIMEOUT_MS = 180000;
  var syncPromise = null;

  function errorMessage(err) {
    if (!err) return "erreur inconnue";
    return err.message ? String(err.message) : String(err);
  }

  function ensureAlarm(enabled) {
    try {
      if (enabled) {
        chrome.alarms.create(ALARM_NAME, { delayInMinutes: 0.5, periodInMinutes: 0.5 });
      } else {
        var result = chrome.alarms.clear(ALARM_NAME);
        if (result && typeof result.catch === "function") result.catch(function () {});
      }
    } catch (err) {
      console.warn("[Sefaria Studio] alarme de synchronisation indisponible", err);
    }
  }

  async function fetchListing(baseUrl) {
    if (!FS.isLocalStudioUrl(baseUrl)) {
      throw new Error("adresse locale requise (http://localhost:3000 ou http://127.0.0.1:3000)");
    }
    var url = FS.listingUrl(baseUrl);
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var timer = controller
      ? setTimeout(function () {
          controller.abort();
        }, SYNC_TIMEOUT_MS)
      : null;
    try {
      var response;
      try {
        response = await fetch(url, {
          method: "GET",
          cache: "no-cache",
          headers: { Accept: "application/json" },
          signal: controller ? controller.signal : undefined,
        });
      } catch (err) {
        if (err && err.name === "AbortError") {
          throw new Error("le Studio n’a pas répondu (délai dépassé)");
        }
        throw new Error("Studio injoignable — lance `npm run dev` dans le dossier Studio");
      }
      var bodyText = await response.text();
      var payload = null;
      try {
        payload = JSON.parse(bodyText);
      } catch {
        payload = null;
      }
      if (!response.ok) {
        var detail = payload && payload.error ? payload.error : "HTTP " + response.status;
        throw new Error("le Studio a renvoyé une erreur (" + detail + ")");
      }
      if (!payload) throw new Error("réponse du Studio illisible");
      return FS.parseListing(payload);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function performTranslateRequest(message) {
    var ref = typeof message.ref === "string" ? message.ref.trim() : "";
    if (!ref) {
      return { ok: false, error: "Référence manquante pour la demande de traduction." };
    }
    var config;
    try {
      config = await S.getSync();
    } catch (err) {
      return {
        ok: false,
        error:
          "Impossible de lire la configuration du Studio (" +
          errorMessage(err) +
          ")",
      };
    }
    var url;
    try {
      url = FS.requestUrl(config.baseUrl || FS.DEFAULT_BASE_URL);
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    }
    var targetLanguage = FS.normalizeTargetLanguage(message.targetLanguage);
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var timer = controller
      ? setTimeout(function () {
          controller.abort();
        }, REQUEST_TIMEOUT_MS)
      : null;
    try {
      var response;
      try {
        response = await fetch(url, {
          method: "POST",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            ref: ref,
            targetLanguage: targetLanguage,
          }),
          signal: controller ? controller.signal : undefined,
        });
      } catch (err) {
        if (err && err.name === "AbortError") {
          throw new Error("le Studio n’a pas répondu à temps (délai dépassé)");
        }
        throw new Error("Studio injoignable — lance `npm run dev` dans le dossier Studio");
      }
      var bodyText = await response.text();
      var payload = null;
      try {
        payload = JSON.parse(bodyText);
      } catch {
        payload = null;
      }
      if (!response.ok) {
        var detail =
          payload && payload.error ? payload.error : "HTTP " + response.status;
        throw new Error("le Studio a refusé la demande (" + detail + ")");
      }
      if (!payload) throw new Error("réponse du Studio illisible");
      return { ok: true, data: payload };
    } catch (err) {
      return { ok: false, error: errorMessage(err) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function performSync(options) {
    var config = await S.getSync();
    if (config.enabled !== true && !options.force) {
      return { ok: true, skipped: true, reason: "disabled" };
    }

    var baseUrl;
    try {
      baseUrl = FS.normalizeBaseUrl(config.baseUrl);
    } catch (err) {
      var badUrlMessage = errorMessage(err);
      await S.updateSync({ lastSyncAt: Date.now(), lastError: badUrlMessage });
      return { ok: false, error: badUrlMessage };
    }

    try {
      var listing = await fetchListing(baseUrl);
      var summary = await S.applyFolderSync(listing.entries, {
        preserveFilenames: listing.failedFilenames,
      });
      await S.updateSync({
        lastSyncAt: Date.now(),
        lastSuccessAt: Date.now(),
        lastError: "",
        directory: listing.directory,
        folderFileCount: listing.entries.length,
        syncErrors: listing.errors,
        lastSummary: summary,
      });
      return {
        ok: true,
        directory: listing.directory,
        fileCount: listing.entries.length,
        errors: listing.errors,
        summary: summary,
      };
    } catch (err) {
      var message = errorMessage(err);
      await S.updateSync({ lastSyncAt: Date.now(), lastError: message });
      return { ok: false, error: message };
    }
  }

  function runFolderSync(options) {
    options = options || {};
    if (syncPromise) return syncPromise;
    var promise = performSync(options)
      .catch(function (err) {
        return { ok: false, error: errorMessage(err) };
      })
      .finally(function () {
        if (syncPromise === promise) syncPromise = null;
      });
    syncPromise = promise;
    return promise;
  }

  chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    if (!message || typeof message !== "object") return false;
    if (message.type === "sts:translate-request") {
      performTranslateRequest(message).then(sendResponse, function (err) {
        sendResponse({ ok: false, error: errorMessage(err) });
      });
      return true;
    }
    if (message.type === "sts:sync-now") {
      runFolderSync({ force: true }).then(sendResponse);
      return true;
    }
    if (message.type === "sts:sync-if-enabled") {
      runFolderSync({ force: false }).then(sendResponse);
      return true;
    }
    return false;
  });

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== "local" || !changes[S.SYNC_KEY]) return;
    var before = changes[S.SYNC_KEY].oldValue || {};
    var after = changes[S.SYNC_KEY].newValue || {};
    if (before.enabled === after.enabled && before.baseUrl === after.baseUrl) return;
    ensureAlarm(after.enabled === true);
    if (after.enabled === true) {
      runFolderSync({ force: true });
    }
  });

  chrome.alarms.onAlarm.addListener(function (alarm) {
    if (alarm && alarm.name === ALARM_NAME) {
      runFolderSync({ force: false });
    }
  });

  async function boot() {
    try {
      var config = await S.getSync();
      ensureAlarm(config.enabled === true);
      if (config.enabled === true) {
        await runFolderSync({ force: false });
      }
    } catch (err) {
      console.warn("[Sefaria Studio] démarrage de la synchronisation impossible", err);
    }
  }

  boot();
})();
