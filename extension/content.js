/* global chrome */
(function () {
  "use strict";

  if (window.top !== window) return;

  var M = globalThis.STSMatching;
  var S = globalThis.STSStorage;
  var FS = globalThis.STSFolderSync;
  if (!M || !S || !FS) return;

  var ALLOWED_TAGS = {
    B: true,
    STRONG: true,
    I: true,
    EM: true,
    U: true,
    SUP: true,
    SUB: true,
    BR: true,
    A: true,
    SPAN: true,
  };
  var SKIPPED_TAGS = {
    SCRIPT: true,
    STYLE: true,
    IFRAME: true,
    OBJECT: true,
    EMBED: true,
    LINK: true,
    META: true,
  };

  var library = S.createLibraryReader();
  var settingsRead;

  var appliedOriginals = new WeakMap();
  var appliedSpans = new Set();
  var requestButtons = new Set();
  var requestStates = Object.create(null);
  var lastHref = location.href;
  var scanTimer = null;
  var scanVersion = 0;

  /* ------------------------------------------------------------------ */
  /* Utilities                                                           */
  /* ------------------------------------------------------------------ */

  function readCookie(name) {
    var parts = document.cookie ? document.cookie.split("; ") : [];
    for (var i = 0; i < parts.length; i++) {
      var eq = parts[i].indexOf("=");
      var key = eq >= 0 ? parts[i].slice(0, eq) : parts[i];
      if (key === name) {
        var value = eq >= 0 ? parts[i].slice(eq + 1) : "";
        try {
          return decodeURIComponent(value);
        } catch {
          return value;
        }
      }
    }
    return null;
  }

  function preferredLanguage(settings) {
    var fromCookie = readCookie("translation_language_preference");
    if (fromCookie) return fromCookie.toLowerCase();
    if (settings.preferredLanguage) return String(settings.preferredLanguage).toLowerCase();
    return null;
  }

  function hashString(input) {
    var hash = 5381;
    for (var i = 0; i < input.length; i++) {
      hash = ((hash << 5) + hash + input.charCodeAt(i)) >>> 0;
    }
    return hash.toString(36);
  }

  /* ------------------------------------------------------------------ */
  /* Translation rendering                                               */
  /* ------------------------------------------------------------------ */

  function appendSanitized(sourceParent, targetParent) {
    var children = Array.prototype.slice.call(sourceParent.childNodes);
    for (var i = 0; i < children.length; i++) {
      var node = children[i];
      if (node.nodeType === Node.TEXT_NODE) {
        targetParent.appendChild(document.createTextNode(node.nodeValue || ""));
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      var tag = node.tagName.toUpperCase();
      if (SKIPPED_TAGS[tag]) continue;
      if (!ALLOWED_TAGS[tag]) {
        appendSanitized(node, targetParent);
        continue;
      }
      if (tag === "BR") {
        targetParent.appendChild(document.createElement("br"));
        continue;
      }
      var el = document.createElement(tag.toLowerCase());
      if (tag === "A") {
        var href = M.sanitizeHref(node.getAttribute("href"));
        if (href) {
          el.setAttribute("href", href);
          if (/^https?:\/\//i.test(href)) {
            el.setAttribute("target", "_blank");
            el.setAttribute("rel", "noopener noreferrer");
          }
        }
      }
      appendSanitized(node, el);
      targetParent.appendChild(el);
    }
  }

  function buildTranslationNodes(text, file) {
    var wrap = document.createElement("span");
    wrap.className = "sts-text";
    if (/<[a-z][^>]*>/i.test(text)) {
      var doc = new DOMParser().parseFromString("<body>" + text + "</body>", "text/html");
      appendSanitized(doc.body, wrap);
    } else {
      wrap.textContent = text;
    }

    var badge = document.createElement("span");
    badge.className = "sts-badge";
    badge.textContent = "Studio " + String(file.actualLanguage || "").toUpperCase();
    badge.title =
      "Traduction locale — " +
      (file.versionTitle || "Sefaria Translation Studio") +
      (file.filename ? " (" + file.filename + ")" : "");
    return [wrap, badge];
  }

  function rememberOriginal(span) {
    if (appliedOriginals.has(span)) return appliedOriginals.get(span);
    var original = {
      html: span.innerHTML,
      lang: span.getAttribute("lang"),
      dir: span.getAttribute("dir"),
    };
    appliedOriginals.set(span, original);
    return original;
  }

  function restoreSpan(span) {
    var original = appliedOriginals.get(span);
    if (original) {
      span.innerHTML = original.html;
      if (original.lang === null) span.removeAttribute("lang");
      else span.setAttribute("lang", original.lang);
      if (original.dir === null) span.removeAttribute("dir");
      else span.setAttribute("dir", original.dir);
      appliedOriginals.delete(span);
    }
    span.classList.remove("sts-translation", "sts-force-display");
    if (span.dataset) {
      delete span.dataset.stsSig;
      delete span.dataset.stsFileId;
      delete span.dataset.stsLang;
    }
  }

  function applyTranslation(span, text, file, forceDisplay) {
    var sig = file.id + ":" + hashString(text) + ":" + (file.loadedAt || 0);
    if (
      span.dataset &&
      span.dataset.stsSig === sig &&
      span.querySelector(":scope > .sts-badge")
    ) {
      span.classList.toggle("sts-force-display", !!forceDisplay);
      return;
    }
    rememberOriginal(span);
    var nodes = buildTranslationNodes(text, file);
    span.replaceChildren(nodes[0], nodes[1]);
    span.classList.add("sts-translation");
    span.classList.toggle("sts-force-display", !!forceDisplay);
    span.setAttribute("lang", file.actualLanguage || "fr");
    span.setAttribute("dir", "ltr");
    span.dataset.stsSig = sig;
    span.dataset.stsFileId = file.id;
    span.dataset.stsLang = file.actualLanguage || "";
  }

  function isDisplayed(span) {
    if (!span.isConnected) return false;
    var style = getComputedStyle(span);
    if (style.display === "none" || style.visibility === "hidden") return false;
    return span.getClientRects().length > 0;
  }

  function isHebrewOnlyPanel(segment) {
    var panelEl = segment.closest ? segment.closest(".readerPanel") : null;
    if (!panelEl || !panelEl.classList) return false;
    return panelEl.classList.contains("hebrew") && !panelEl.classList.contains("bilingual");
  }

  /* ------------------------------------------------------------------ */
  /* Studio translation requests                                         */
  /* ------------------------------------------------------------------ */

  function sendMessage(message) {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage(message, function (response) {
          var runtimeError = chrome.runtime.lastError;
          if (runtimeError) {
            resolve({ ok: false, error: runtimeError.message || String(runtimeError) });
            return;
          }
          resolve(response || { ok: false, error: "Réponse du Studio vide" });
        });
      } catch (err) {
        resolve({
          ok: false,
          error: err && err.message ? err.message : String(err),
        });
      }
    });
  }

  function requestKey(targetLanguage, ref) {
    return targetLanguage + "|" + M.normalizeRef(ref);
  }

  function sefariaTranslationLanguage(span) {
    if (!span) return null;
    var code = FS.targetLanguageCode(span.getAttribute("lang"));
    if (code) return code;
    if (span.classList) {
      return FS.TARGET_LANGUAGES.find(function (target) {
        return span.classList.contains(target);
      }) || null;
    }
    return null;
  }

  function hasSefariaTraductionsIn(span, targetLanguage) {
    if (!span) return false;
    if (!String(span.textContent || "").trim()) return false;
    return sefariaTranslationLanguage(span) === targetLanguage;
  }

  function renderRequestButton(button) {
    var key = button.dataset.stsKey || "";
    var targetLanguage = button.dataset.stsTargetLanguage || "fr";
    var entry = requestStates[key] || { status: "idle" };
    var status = entry.status || "idle";
    var langLabel = M.languageLabel(targetLanguage);
    var text;
    var title;
    var ariaLabel;
    var disabled = false;
    var className = "sts-request-btn sts-request-" + status;

    if (status === "pending") {
      text = "…";
      title = "Demande de traduction " + langLabel + " en cours auprès du Studio…";
      ariaLabel = "Demande de traduction en cours";
      disabled = true;
    } else if (status === "success") {
      text = "✓";
      title = "Traduction " + langLabel + " enregistrée dans le Studio — synchronisation…";
      ariaLabel = "Traduction demandée au Studio";
      disabled = true;
    } else if (status === "error") {
      text = "↻ Studio";
      title = "Erreur : " + (entry.message || "échec de la demande") + " — cliquer pour réessayer.";
      ariaLabel = "Réessayer la demande de traduction au Studio";
    } else {
      text = "+ Studio";
      title = "Demander une traduction en " + langLabel + " au Studio local";
      ariaLabel = title;
    }

    if (button.textContent !== text) button.textContent = text;
    if (button.className !== className) button.className = className;
    if (button.title !== title) button.title = title;
    if (button.disabled !== disabled) button.disabled = disabled;
    if (button.getAttribute("aria-label") !== ariaLabel) {
      button.setAttribute("aria-label", ariaLabel);
    }
    if (status === "pending") {
      if (button.getAttribute("aria-busy") !== "true") {
        button.setAttribute("aria-busy", "true");
      }
    } else if (button.hasAttribute("aria-busy")) {
      button.removeAttribute("aria-busy");
    }
    if (button.dataset.stsState !== status) {
      button.dataset.stsState = status;
    }
  }

  function setRequestState(key, status, message) {
    if (status === "idle") {
      delete requestStates[key];
    } else {
      var entry = { status: status };
      if (message) entry.message = String(message);
      requestStates[key] = entry;
    }
    requestButtons.forEach(function (button) {
      if (button.dataset && button.dataset.stsKey === key) {
        renderRequestButton(button);
      }
    });
  }

  function requestTranslation(button) {
    if (!button || !button.isConnected) return;
    var key = button.dataset.stsKey;
    var ref = button.dataset.stsRef;
    var targetLanguage = button.dataset.stsTargetLanguage;
    if (!key || !ref || !targetLanguage) return;
    var current = requestStates[key];
    if (current && (current.status === "pending" || current.status === "success")) {
      return;
    }

    setRequestState(key, "pending");
    sendMessage({
      type: "sts:translate-request",
      ref: ref,
      targetLanguage: targetLanguage,
    })
      .then(function (result) {
        if (result && result.ok) {
          setRequestState(key, "success");
          // Force a folder sync even when automatic sync is disabled, so the
          // saved draft from Studio appears in Sefaria without a manual action.
          sendMessage({ type: "sts:sync-now" });
          scheduleScan();
          return;
        }
        setRequestState(
          key,
          "error",
          (result && result.error) || "échec de la demande au Studio"
        );
      })
      .catch(function (err) {
        setRequestState(
          key,
          "error",
          err && err.message ? err.message : String(err)
        );
      });
  }

  function ensureRequestButton(segment, host, ref, targetLanguage, key) {
    var normalizedRef = M.normalizeRef(ref);
    var existing = segment.querySelector(".sts-request-btn");
    if (existing) {
      if (
        existing.dataset.stsKey !== key ||
        existing.dataset.stsRef !== normalizedRef ||
        existing.dataset.stsTargetLanguage !== targetLanguage
      ) {
        removeRequestButton(existing);
        existing = null;
      }
    }
    if (existing) {
      if (existing.parentNode !== host) host.appendChild(existing);
      requestButtons.add(existing);
      renderRequestButton(existing);
      return existing;
    }

    var button = document.createElement("button");
    button.type = "button";
    button.className = "sts-request-btn";
    button.dataset.stsKey = key;
    button.dataset.stsRef = normalizedRef;
    button.dataset.stsTargetLanguage = targetLanguage;
    button.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      requestTranslation(button);
    });
    host.appendChild(button);
    requestButtons.add(button);
    renderRequestButton(button);
    return button;
  }

  function removeRequestButton(button) {
    if (!button) return;
    requestButtons.delete(button);
    if (button.parentNode) button.parentNode.removeChild(button);
  }

  function clearRequestButtons() {
    requestButtons.forEach(function (button) {
      if (button.parentNode) button.parentNode.removeChild(button);
    });
    requestButtons = new Set();
  }

  function updateRequestButtons(segments, targetLanguage, matcher) {
    var kept = new Set();
    segments.forEach(function (segment) {
      var ref = segment.getAttribute("data-ref");
      if (!ref) return;
      var existing = segment.querySelector(".sts-request-btn");
      if (isHebrewOnlyPanel(segment)) {
        removeRequestButton(existing);
        return;
      }
      var localMatch = matcher ? matcher.lookup(ref) : null;
      var translationSpan = segment.querySelector(".contentSpan.translation");
      var alreadyInTarget = hasSefariaTraductionsIn(
        translationSpan,
        targetLanguage
      );
      if (localMatch || alreadyInTarget) {
        removeRequestButton(existing);
        return;
      }
      var host = segment.querySelector(".segmentText") || segment;
      if (!host) return;
      var key = requestKey(targetLanguage, ref);
      var button = ensureRequestButton(
        segment,
        host,
        ref,
        targetLanguage,
        key
      );
      kept.add(button);
    });
    requestButtons.forEach(function (button) {
      if (!kept.has(button)) removeRequestButton(button);
    });
    requestButtons = kept;
  }

  /* ------------------------------------------------------------------ */
  /* Core scan                                                           */
  /* ------------------------------------------------------------------ */

  async function scanAndApply() {
    var version = ++scanVersion;
    if (!settingsRead) {
      var pendingSettings = S.getSettings().catch(function (err) {
        if (settingsRead === pendingSettings) settingsRead = null;
        throw err;
      });
      settingsRead = pendingSettings;
    }
    var settings = await settingsRead;
    if (version !== scanVersion) return;
    if (settings.enabled === false) {
      appliedSpans.forEach(function (span) {
        if (span.isConnected) restoreSpan(span);
      });
      appliedSpans = new Set();
      clearRequestButtons();
      await library.load([]);
      return;
    }

    var segmentNodes = Array.prototype.slice.call(document.querySelectorAll(".segment[data-ref]"));
    var refs = segmentNodes.map(function (node) {
      return node.getAttribute("data-ref");
    });
    var chosenLanguage = FS.targetLanguageCode(settings.targetLanguage);
    var files = await library.load(refs, chosenLanguage);
    if (version !== scanVersion) return;
    var overlayLanguage = chosenLanguage;
    var requestLanguage = chosenLanguage;
    if (!chosenLanguage) {
      var preferred = preferredLanguage(settings);
      overlayLanguage = M.analyzePage(files, refs, preferred).language;
      requestLanguage = FS.resolveRequestLanguage(preferred, overlayLanguage);
    }

    var matcher = overlayLanguage ? M.createMatcher(files, { language: overlayLanguage }) : null;
    var touched = new Set();

    segmentNodes.forEach(function (segment) {
      var span = segment.querySelector(".contentSpan.translation");
      if (!span) return;
      var ref = segment.getAttribute("data-ref");
      var result = matcher ? matcher.lookup(ref) : null;
      var hebrewOnly = isHebrewOnlyPanel(segment);
      // Commentary/source segments rendered without a Sefaria translation
      // carry `.segment.heOnly`, whose CSS hides `.contentSpan.translation`.
      // When we have a local translation, override that hiding.
      var forceable = !hebrewOnly && segment.classList.contains("heOnly");
      var displayed = !hebrewOnly && isDisplayed(span);

      if (result && (displayed || forceable)) {
        applyTranslation(span, result.text, result.file, forceable);
        touched.add(span);
      } else if (appliedOriginals.has(span)) {
        restoreSpan(span);
      }
    });

    appliedSpans.forEach(function (oldSpan) {
      if (touched.has(oldSpan)) return;
      if (oldSpan.isConnected && appliedOriginals.has(oldSpan)) restoreSpan(oldSpan);
    });
    appliedSpans = touched;

    updateRequestButtons(segmentNodes, requestLanguage, matcher);
  }

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(function () {
      scanTimer = null;
      runScan();
    }, 60);
  }

  async function runScan() {
    try {
      await scanAndApply();
    } catch (err) {
      console.warn("[Sefaria Studio] impossible de lire le stockage", err);
    }
    scanAndApply();
    document.documentElement.dataset.stsReady = "1";
  }

  /* ------------------------------------------------------------------ */
  /* Boot                                                                */
  /* ------------------------------------------------------------------ */

  var lastSyncRequestAt = 0;

  function requestFolderSync() {
    var now = Date.now();
    if (now - lastSyncRequestAt < 3000) return;
    lastSyncRequestAt = now;
    try {
      chrome.runtime.sendMessage({ type: "sts:sync-if-enabled" }, function () {
        void chrome.runtime.lastError;
      });
    } catch {
      // extension context invalidated; ignore
    }
  }

  function boot() {
    if (!document.body) {
      document.addEventListener("DOMContentLoaded", boot, { once: true });
      return;
    }

    var observer = new MutationObserver(function () {
      scheduleScan();
    });
    observer.observe(document.documentElement, {
      childList: true,
      characterData: true,
      subtree: true,
      attributeFilter: ["data-ref"],
    });

    window.addEventListener("popstate", function () {
      requestFolderSync();
      scheduleScan();
    });
    window.addEventListener("hashchange", function () {
      requestFolderSync();
      scheduleScan();
    });
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible") requestFolderSync();
    });
    setInterval(function () {
      if (location.href !== lastHref) {
        lastHref = location.href;
        requestFolderSync();
        scheduleScan();
      }
    }, 1000);

    try {
      chrome.storage.onChanged.addListener(function (changes, area) {
        if (area !== "local") return;
        var relevant = Object.keys(changes).some(function (key) {
          return (
            key === S.INDEX_KEY ||
            key === S.SETTINGS_KEY ||
            key.indexOf(S.FILE_PREFIX) === 0
          );
        });
        if (!relevant) return;
        if (Object.hasOwn(changes, S.SETTINGS_KEY)) settingsRead = null;
        library.invalidate(changes);
        scanVersion++;
        scheduleScan();
      });
    } catch {
      // ignore
    }

    requestFolderSync();
    runScan();
  }

  boot();
})();
