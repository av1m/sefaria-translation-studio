/*
 * End-to-end check of the Sefaria Translation Studio Chrome extension.
 *
 * Needs Playwright with a Chromium build that supports extensions:
 *   npm test  (unit tests cover lib/matching.js)
 *   node extension/e2e/extension.e2e.mjs
 *
 * Playwright is resolved from PLAYWRIGHT_MODULE when set, otherwise from the
 * normal module resolution ("playwright").
 * Optional: set SHOTS_DIR=/path/to/dir to save screenshots.
 */
import { createRequire } from "node:module";
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

const extensionDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const M = require(path.join(extensionDir, "lib", "matching.js"));
const shotsDir = process.env.SHOTS_DIR || "";
if (shotsDir) fs.mkdirSync(shotsDir, { recursive: true });
const shot = async (page, name) => {
  if (!shotsDir) return;
  await page.screenshot({ path: path.join(shotsDir, name) });
};

async function waitFor(predicate, label, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sts-e2e-"));
const context = await chromium.launchPersistentContext(userDataDir, {
  headless: true,
  channel: "chromium",
  args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
  viewport: { width: 1360, height: 900 },
});
await context.addCookies([
  { name: "cookiesNotificationAccepted", value: "1", domain: ".sefaria.org", path: "/" },
]);

let [sw] = context.serviceWorkers();
if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 15000 });
const extId = new URL(sw.url()).host;
const popupUrl = `chrome-extension://${extId}/popup.html`;

const page = await context.newPage();

async function gotoReader(pathPart, query = "?lang=bi", firstRef = "Bava Metzia 79a:1") {
  await page.goto(`https://www.sefaria.org/${pathPart}${query}`, {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  await page.waitForSelector(`.segment[data-ref="${firstRef}"] .contentSpan.translation`, {
    timeout: 60000,
    state: "attached",
  });
  // content.js marks the document once it has loaded the extension storage and
  // applied (or skipped) translations.
  await page.waitForFunction(() => document.documentElement.dataset.stsReady === "1", null, {
    timeout: 30000,
  });
}

// --- Initial page state -----------------------------------------------------
await gotoReader("Bava_Metzia.79a");
const initial = await page.evaluate(() => {
  const seg = document.querySelector('.segment[data-ref="Bava Metzia 79a:1"]');
  return {
    translation: seg.querySelector(".contentSpan.translation")?.textContent || "",
    segCount: document.querySelectorAll(".segment[data-ref]").length,
    applied: document.querySelectorAll(".contentSpan.translation.sts-translation").length,
    panelHost: !!document.getElementById("sts-panel-host"),
  };
});
assert.equal(initial.segCount, 16);
assert.match(initial.translation, /This is the statement/);
assert.equal(initial.applied, 0);
// The extension must not inject any in-page control panel.
assert.equal(initial.panelHost, false);
await shot(page, "01-before.png");

// --- Popup loads a Version JSON file ---------------------------------------
const popup = await context.newPage();
await popup.goto(popupUrl);
await popup.locator("#target-language:enabled").waitFor();
assert.equal(await popup.locator("#global-enabled").isVisible(), true);
assert.equal(await popup.locator("#studio-url").isVisible(), false);
assert.equal(await popup.locator("#dropzone").isVisible(), false);
assert.equal(await popup.locator("#file-count").innerText(), "0");
await shot(popup, "02-popup-compact.png");
await popup.locator("#file-settings summary").press("Enter");
const [fileChooser] = await Promise.all([
  popup.waitForEvent("filechooser"),
  popup.locator("#dropzone").press("Enter"),
]);
await fileChooser.setFiles(path.join(extensionDir, "samples", "bava-metzia-79a-fr.json"));
await popup.waitForSelector(".notice.show");
assert.match(await popup.locator("#notice").innerText(), /1 fichier chargé/);
await popup.waitForSelector(".file-item");
const popupItem = await popup.locator(".file-item").first().innerText();
assert.match(popupItem, /Bava Metzia/);
assert.match(popupItem, /6 segments/);
await shot(popup, "02-popup-loaded.png");

await page.waitForFunction(
  () => document.querySelectorAll(".contentSpan.translation.sts-translation").length === 6,
  null,
  { timeout: 15000 }
);
const applied = await page.evaluate(() => {
  const seg1 = document.querySelector('.segment[data-ref="Bava Metzia 79a:1"]');
  const span1 = seg1.querySelector(".contentSpan.translation");
  const seg5 = document.querySelector('.segment[data-ref="Bava Metzia 79a:5"]');
  const seg7 = document.querySelector('.segment[data-ref="Bava Metzia 79a:7"]');
  return {
    count: document.querySelectorAll(".contentSpan.translation.sts-translation").length,
    seg1: span1.textContent,
    seg1Lang: span1.getAttribute("lang"),
    badge: span1.querySelector(".sts-badge")?.textContent,
    seg5Bold: seg5.querySelector(".sts-text b")?.textContent,
    seg7Applied: seg7.querySelector(".contentSpan.translation").classList.contains("sts-translation"),
    seg7Text: seg7.querySelector(".contentSpan.translation").textContent,
  };
});
assert.equal(applied.count, 6);
assert.match(applied.seg1, /Ce sont les paroles/);
assert.equal(applied.seg1Lang, "fr");
assert.equal(applied.badge, "Studio FR");
assert.equal(applied.seg5Bold, "La Guemara demande :");
assert.equal(applied.seg7Applied, false);
assert.match(applied.seg7Text, /The Gemara further inquires/);
await page.locator('.segment[data-ref="Bava Metzia 79a:1"]').scrollIntoViewIfNeeded();
await page.waitForTimeout(300);
await shot(page, "03-bava-french.png");

// --- Popup checkbox disables the file, restoring Sefaria's text ------------
await popup.locator(".file-item input[type=checkbox]").first().uncheck({ force: true });
await page.waitForFunction(
  () => document.querySelectorAll(".contentSpan.translation.sts-translation").length === 0,
  null,
  { timeout: 10000 }
);
const restored = await page.evaluate(() => {
  const span = document.querySelector('.segment[data-ref="Bava Metzia 79a:1"] .contentSpan.translation');
  return { text: span.textContent, cls: span.className, lang: span.getAttribute("lang") };
});
assert.match(restored.text, /This is the statement/);
assert.equal(restored.cls, "contentSpan en translation");
assert.equal(restored.lang, "en");

// --- Re-enable from the popup ----------------------------------------------
await popup.locator(".file-item input[type=checkbox]").first().check({ force: true });
await page.waitForFunction(
  () => document.querySelectorAll(".contentSpan.translation.sts-translation").length === 6,
  null,
  { timeout: 10000 }
);

// --- Remove from popup, then load again from the popup ---------------------
await popup.locator('.file-item button[data-action="remove"]').first().click();
await page.waitForFunction(
  () => document.querySelectorAll(".contentSpan.translation.sts-translation").length === 0,
  null,
  { timeout: 10000 }
);
await popup.waitForFunction(() => document.querySelectorAll(".file-item").length === 0);

await popup.setInputFiles("#file-input", path.join(extensionDir, "samples", "bava-metzia-79a-fr.json"));
await popup.waitForSelector(".notice.show");
await page.waitForFunction(
  () => document.querySelectorAll(".contentSpan.translation.sts-translation").length === 6,
  null,
  { timeout: 10000 }
);
assert.match(await popup.locator("#notice").innerText(), /1 fichier chargé/);

// --- Language modes --------------------------------------------------------
await gotoReader("Bava_Metzia.79a", "?lang=en");
await page.waitForFunction(
  () => document.querySelectorAll(".contentSpan.translation.sts-translation").length === 6,
  null,
  { timeout: 10000 }
);

await gotoReader("Bava_Metzia.79a", "?lang=he");
assert.equal(await page.locator(".contentSpan.translation.sts-translation").count(), 0);
assert.equal(await page.locator(".sts-request-btn").count(), 0);

// --- SPA/navigation to pages without matches or with the whole daf --------
await gotoReader("Bava_Metzia.79b", "?lang=bi", "Bava Metzia 79b:1");
assert.equal(await page.locator(".contentSpan.translation.sts-translation").count(), 0);

await gotoReader("Bava_Metzia.79a.2");
await page.waitForFunction(
  () => document.querySelectorAll(".contentSpan.translation.sts-translation").length === 6,
  null,
  { timeout: 10000 }
);

// --- CSV export import + newer file priority --------------------------------
const csv = [
  "Index Title,Bava Metzia",
  "Version Title,Export CSV Test [fr]",
  "Language,en",
  "Version Source,https://example.org",
  "Version Notes,",
  'Bava Metzia 79a:1,"CSV premier, avec virgule"',
].join("\n");
await popup.bringToFront();
await popup.locator("#file-input").setInputFiles({
  name: "bava-metzia-csv__fr.csv",
  mimeType: "text/csv",
  buffer: Buffer.from(csv, "utf-8"),
});
await popup.waitForFunction(() => document.querySelectorAll(".file-item").length === 2, null, {
  timeout: 10000,
});

await gotoReader("Bava_Metzia.79a");
await page.waitForFunction(
  () => document.querySelectorAll(".contentSpan.translation.sts-translation").length === 6,
  null,
  { timeout: 10000 }
);
const csvState = await page.evaluate(() => {
  const span = document.querySelector('.segment[data-ref="Bava Metzia 79a:1"] .contentSpan.translation');
  return { seg1: span.textContent };
});
assert.match(csvState.seg1, /CSV premier, avec virgule/);

// --- Commentary arrays (Rashi on Genesis) + global toggle -------------------
await gotoReader("Rashi_on_Genesis.1.1", "?lang=bi", "Rashi on Genesis 1:1:1");
await popup.locator("#file-input").setInputFiles(path.join(extensionDir, "samples", "rashi-on-genesis-1-1-fr.json"));
await popup.waitForFunction(() => document.querySelectorAll(".file-item").length === 3);
await page.waitForFunction(
  () => document.querySelectorAll(".contentSpan.translation.sts-translation").length === 3,
  null,
  { timeout: 10000 }
);
const rashiTexts = await page.evaluate(() =>
  [...document.querySelectorAll(".segment[data-ref]")].map((s) => ({
    ref: s.getAttribute("data-ref"),
    text: s.querySelector(".contentSpan.translation").textContent,
  }))
);
assert.equal(rashiTexts.length, 3);
assert.match(rashiTexts[1].text, /c'est par la Torah/);
await page.locator('.segment[data-ref="Rashi on Genesis 1:1:1"]').scrollIntoViewIfNeeded();
await page.waitForTimeout(300);
await shot(page, "04-rashi-french.png");

await popup.bringToFront();
await popup.locator("#global-enabled").uncheck({ force: true });
await page.waitForFunction(
  () => document.querySelectorAll(".contentSpan.translation.sts-translation").length === 0,
  null,
  { timeout: 10000 }
);
await popup.locator("#global-enabled").check({ force: true });
await page.waitForFunction(
  () => document.querySelectorAll(".contentSpan.translation.sts-translation").length === 3,
  null,
  { timeout: 10000 }
);

// --- HTML sanitization -----------------------------------------------------
await page.bringToFront();
const unsafe = JSON.stringify({
  indexTitle: "Rashi on Genesis",
  versionTitle: "Sanitize test [fr]",
  language: "en",
  actualLanguage: "fr",
  segments: {
    "Rashi on Genesis 1:1": [
      'Premier <img src=x onerror="window.__stsXss=1"><script>window.__stsXss=2<\/script><b>gras</b> <a href="javascript:alert(1)">lien</a>',
      "Deuxième",
    ],
  },
});
await popup.locator("#file-input").setInputFiles({
  name: "sanitize-fr.json",
  mimeType: "application/json",
  buffer: Buffer.from(unsafe, "utf-8"),
});
await page.waitForFunction(
  () => {
    const t = document.querySelector('.segment[data-ref="Rashi on Genesis 1:1:1"] .contentSpan.translation');
    return !!t && t.textContent.includes("Premier");
  },
  null,
  { timeout: 10000 }
);
const sanitized = await page.evaluate(() => {
  const span = document.querySelector('.segment[data-ref="Rashi on Genesis 1:1:1"] .contentSpan.translation');
  return {
    xss: window.__stsXss,
    imgs: span.querySelectorAll("img").length,
    scripts: span.querySelectorAll("script").length,
    anchors: [...span.querySelectorAll("a")].map((a) => a.getAttribute("href")),
    bold: span.querySelector("b")?.textContent,
    text: span.textContent,
  };
});
assert.equal(sanitized.xss, undefined);
assert.equal(sanitized.imgs, 0);
assert.equal(sanitized.scripts, 0);
assert.deepEqual(sanitized.anchors, [null]);
assert.equal(sanitized.bold, "gras");
assert.match(sanitized.text, /lien/);

// --- Commentary side panel (with=Commentary) ------------------------------
await popup.locator("#file-input").setInputFiles([
  path.join(extensionDir, "samples", "rif-bava-metzia-49a-2-fr.json"),
  path.join(extensionDir, "samples", "rashi-on-bava-metzia-79a-7-fr.json"),
]);
await popup.waitForFunction(
  () => (document.querySelector("#notice")?.textContent || "").includes("2 fichiers chargés"),
  null,
  { timeout: 10000 }
);

await gotoReader("Bava_Metzia.79a.6", "?lang=bi&with=Commentary&lang2=en");
await page.waitForFunction(
  () => document.querySelectorAll(".contentSpan.translation.sts-translation").length === 10,
  null,
  { timeout: 15000 }
);
const commentaryState = await page.evaluate(() => {
  const rifRange = document.querySelector('.textRange[data-ref="Rif Bava Metzia 49a:2"]');
  const rifSeg = rifRange?.querySelector(".segment[data-ref]");
  const rifSpan = rifSeg?.querySelector(".contentSpan.translation");
  const rifStyle = rifSpan ? getComputedStyle(rifSpan) : null;
  const rashiRanges = [...document.querySelectorAll('.textRange[data-ref^="Rashi on Bava Metzia 79a:7:"]')];
  const rashi = rashiRanges.map((range) => {
    const seg = range.querySelector(".segment[data-ref]");
    const span = seg?.querySelector(".contentSpan.translation");
    return {
      segmentRef: seg?.getAttribute("data-ref"),
      className: span?.className || "",
      display: span ? getComputedStyle(span).display : "",
      rects: span ? span.getClientRects().length : 0,
      text: span?.textContent || "",
    };
  });
  return {
    rif: rifSpan
      ? {
          segmentRef: rifSeg.getAttribute("data-ref"),
          className: rifSpan.className,
          display: rifStyle.display,
          rects: rifSpan.getClientRects().length,
          text: rifSpan.textContent,
          primary: rifSeg.querySelector(".contentSpan.primary")?.textContent || "",
        }
      : null,
    rashi,
    forcedCount: document.querySelectorAll(".contentSpan.translation.sts-force-display").length,
  };
});
assert.ok(commentaryState.rif);
assert.match(commentaryState.rif.segmentRef, /^Rif Bava Metzia 49a:0?2$/);
assert.match(commentaryState.rif.text, /celui qui loue un âne/);
assert.match(commentaryState.rif.primary, /דמי איתמר/);
assert.notEqual(commentaryState.rif.display, "none");
assert.ok(commentaryState.rif.rects > 0);
assert.match(commentaryState.rif.className, /sts-translation/);
assert.match(commentaryState.rif.className, /sts-force-display/);
assert.equal(commentaryState.rashi.length, 3);
assert.match(commentaryState.rashi[0].text, /carcasse/);
assert.match(commentaryState.rashi[1].text, /d'acheter/);
assert.match(commentaryState.rashi[2].text, /mishna/);
for (const entry of commentaryState.rashi) {
  assert.match(entry.segmentRef, /^Rashi on Bava Metzia 79a:7:0[123]$/);
  assert.notEqual(entry.display, "none");
  assert.ok(entry.rects > 0);
  assert.match(entry.className, /sts-force-display/);
}
assert.equal(commentaryState.forcedCount, 4);

// Untranslated `.segment.heOnly` commentary slots carry the request button
// inside `.segmentText` (visible), while locally matched ones do not.
const heOnlyRequests = await page.evaluate(() =>
  [...document.querySelectorAll(".segment.heOnly[data-ref]")].map((seg) => {
    const button = seg.querySelector(".sts-request-btn");
    return {
      ref: seg.getAttribute("data-ref") || "",
      hasButton: !!button,
      hostIsSegmentText: !!button && !!button.parentElement?.classList.contains("segmentText"),
      insideTranslation: !!button && !!button.closest(".contentSpan.translation"),
      rects: button ? button.getClientRects().length : 0,
      state: button?.dataset.stsState || "",
      text: button?.textContent || "",
    };
  })
);
const untranslatedHeOnly = heOnlyRequests.filter((entry) => entry.hasButton);
assert.ok(untranslatedHeOnly.length >= 1, "expected request buttons on untranslated heOnly segments");
for (const entry of untranslatedHeOnly) {
  assert.equal(entry.hostIsSegmentText, true);
  assert.equal(entry.insideTranslation, false);
  assert.ok(entry.rects > 0);
  assert.equal(entry.state, "idle");
  assert.equal(entry.text, "+ Studio");
}
for (const matched of heOnlyRequests.filter((entry) =>
  /Rif Bava Metzia 49a:0?2|Rashi on Bava Metzia 79a:7:0[123]/.test(entry.ref)
)) {
  assert.equal(matched.hasButton, false, `${matched.ref} already has a local translation`);
}
const zeroPaddedButton = untranslatedHeOnly.find((entry) => /:0\d$/.test(entry.ref));
if (zeroPaddedButton) {
  const normalizedRequestRef = await page.evaluate(
    (ref) => document.querySelector(`.segment[data-ref="${ref}"] .sts-request-btn`)?.dataset.stsRef || "",
    zeroPaddedButton.ref
  );
  assert.equal(normalizedRequestRef, M.normalizeRef(zeroPaddedButton.ref));
  assert.notEqual(normalizedRequestRef, zeroPaddedButton.ref);
}

await page.locator('.textRange[data-ref="Rif Bava Metzia 49a:2"]').scrollIntoViewIfNeeded();
await page.waitForTimeout(300);
await shot(page, "05-commentary-french.png");

// Disabling restores Sefaria's hidden translation slot (no forced display).
await popup.bringToFront();
await popup.locator("#global-enabled").uncheck({ force: true });
await page.waitForFunction(
  () => {
    const span = document.querySelector(
      '.textRange[data-ref="Rif Bava Metzia 49a:2"] .segment[data-ref] .contentSpan.translation'
    );
    return (
      span &&
      !span.classList.contains("sts-translation") &&
      !span.classList.contains("sts-force-display") &&
      getComputedStyle(span).display === "none"
    );
  },
  null,
  { timeout: 10000 }
);
const rifRestored = await page.evaluate(() => {
  const span = document.querySelector(
    '.textRange[data-ref="Rif Bava Metzia 49a:2"] .segment[data-ref] .contentSpan.translation'
  );
  return { cls: span.className, lang: span.getAttribute("lang"), text: span.textContent };
});
assert.equal(rifRestored.cls, "contentSpan en translation");
assert.equal(rifRestored.lang, "en");
assert.equal(rifRestored.text.trim(), "");

await popup.locator("#global-enabled").check({ force: true });
await page.waitForFunction(
  () =>
    document.querySelectorAll(".contentSpan.translation.sts-translation").length === 10 &&
    document.querySelectorAll(".contentSpan.translation.sts-force-display").length === 4,
  null,
  { timeout: 10000 }
);

// Direct source/commentary page (link target of a commentary title).
await page.goto("https://www.sefaria.org/Rif_Bava_Metzia.49a.2?lang=bi", {
  waitUntil: "domcontentloaded",
  timeout: 60000,
});
await page.waitForSelector('.segment[data-ref="Rif Bava Metzia 49a:2"] .contentSpan.translation.sts-translation', {
  timeout: 30000,
});
const directRif = await page.evaluate(() => {
  const span = document.querySelector(
    '.segment[data-ref="Rif Bava Metzia 49a:2"] .contentSpan.translation'
  );
  return { text: span.textContent, display: getComputedStyle(span).display, rects: span.getClientRects().length };
});
assert.match(directRif.text, /celui qui loue un âne/);
assert.notEqual(directRif.display, "none");
assert.ok(directRif.rects > 0);

// --- Folder sync through the local Studio API ------------------------------
const bavaSampleText = fs.readFileSync(
  path.join(extensionDir, "samples", "bava-metzia-79a-fr.json"),
  "utf-8"
);
const rashiSampleText = fs.readFileSync(
  path.join(extensionDir, "samples", "rashi-on-genesis-1-1-fr.json"),
  "utf-8"
);
const studioDirectory = "/tmp/studio/data/versions";
const translateRequests = [];
const translateFailOnce = new Set();
let translateDelay = null;
let folderPayload = {
  directory: studioDirectory,
  files: [
    {
      filename: "Bava Metzia__fr.json",
      content: bavaSampleText,
      mtimeMs: Date.now(),
      size: bavaSampleText.length,
    },
  ],
};

function updateBavaFolderSegment(ref, targetLanguage, text) {
  const filename = `Bava Metzia__${targetLanguage}.json`;
  let file = folderPayload.files.find((f) => f.filename === filename);
  const data = file
    ? JSON.parse(file.content)
    : {
        indexTitle: "Bava Metzia",
        versionTitle: `Studio [${targetLanguage}]`,
        language: "en",
        actualLanguage: targetLanguage,
        segments: {},
      };
  if (!file) {
    file = { filename };
    folderPayload.files.push(file);
  }
  data.segments[ref] = [text];
  file.content = JSON.stringify(data, null, 2);
  file.mtimeMs = Date.now();
  file.size = file.content.length;
}

function sendFolderJson(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

const folderServer = http.createServer(async (req, res) => {
  if (req.url === "/api/version-files") {
    sendFolderJson(res, 200, folderPayload);
    return;
  }
  if (req.url === "/api/translate-request" && req.method === "POST") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    let body = null;
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
    translateRequests.push(body);
    if (translateDelay) {
      const gate = translateDelay;
      translateDelay = null;
      await gate;
    }
    const ref = body && typeof body.ref === "string" ? body.ref : "";
    if (!ref) {
      sendFolderJson(res, 400, { error: "Missing ref" });
      return;
    }
    if (translateFailOnce.has(ref)) {
      translateFailOnce.delete(ref);
      sendFolderJson(res, 500, { error: "Provider indisponible (mock)" });
      return;
    }
    const targetLanguage = body?.targetLanguage || "fr";
    const draft = `Traduction demandée pour ${ref}`;
    if (ref.startsWith("Bava Metzia ")) updateBavaFolderSegment(ref, targetLanguage, draft);
    sendFolderJson(res, 200, {
      success: true,
      alreadyExists: false,
      saved: true,
      ref,
      indexTitle: "Bava Metzia",
      targetLanguage,
      drafts: [draft],
    });
    return;
  }
  sendFolderJson(res, 404, { error: "Not found" });
});
await new Promise((resolve) => folderServer.listen(0, "127.0.0.1", resolve));
const studioUrl = `http://127.0.0.1:${folderServer.address().port}`;

await popup.bringToFront();
await popup.evaluate(async () => {
  await chrome.storage.local.clear();
});
await popup.reload();
await popup.locator("#sync-settings summary").click();
await popup.locator("#file-settings summary").click();
await popup.waitForSelector("#studio-url");

await popup.locator("#studio-url").fill(studioUrl);
await popup.locator("#studio-url").press("Tab");
await popup.waitForFunction(
  (url) =>
    chrome.storage.local
      .get("sts:sync")
      .then((result) => result["sts:sync"] && result["sts:sync"].baseUrl === url),
  studioUrl
);

await popup.locator("#folder-sync-enabled").check({ force: true });
await popup.waitForFunction(
  () =>
    (document.querySelector("#sync-status")?.textContent || "").includes("Dernière synchro") &&
    document.querySelectorAll(".file-item").length === 1,
  null,
  { timeout: 20000 }
);
const folderPopupState = await popup.evaluate(() => ({
  item: document.querySelector(".file-item")?.innerText || "",
  source: document.querySelector(".file-item .source-pill")?.textContent || "",
  hasRemove: !!document.querySelector('.file-item [data-action="remove"]'),
  status: document.querySelector("#sync-status")?.textContent || "",
  count: document.querySelector("#file-count")?.textContent || "",
}));
assert.match(folderPopupState.item, /Bava Metzia/);
assert.equal(folderPopupState.source, "Dossier Studio");
assert.equal(folderPopupState.hasRemove, false);
assert.match(folderPopupState.status, /1 fichier dans le dossier/);
assert.ok(folderPopupState.status.includes(studioDirectory));
assert.equal(folderPopupState.count, "1");
await shot(popup, "06-folder-sync-popup.png");

// The synced file is applied automatically, with no manual upload.
await gotoReader("Bava_Metzia.79a");
await page.waitForFunction(
  () =>
    document.querySelectorAll(".contentSpan.translation.sts-translation").length === 6 &&
    document.querySelectorAll(".sts-request-btn").length === 10,
  null,
  { timeout: 15000 }
);

// --- On-demand translation request button ----------------------------------
const translatedRefs = new Set(
  Array.from({ length: 6 }, (_, i) => `Bava Metzia 79a:${i + 1}`)
);
const initialButtons = await page.evaluate(() => ({
  panelHost: !!document.getElementById("sts-panel-host"),
  segments: [...document.querySelectorAll(".segment[data-ref]")].map((seg) => {
    const button = seg.querySelector(".sts-request-btn");
    return {
      ref: seg.getAttribute("data-ref") || "",
      button: button
        ? {
            state: button.dataset.stsState || "",
            text: button.textContent || "",
            hostIsSegmentText: !!button.parentElement?.classList.contains("segmentText"),
            insideTranslation: !!button.closest(".contentSpan.translation"),
          }
        : null,
    };
  }),
}));
assert.equal(initialButtons.panelHost, false);
const buttonRefs = new Set();
for (const segment of initialButtons.segments) {
  if (translatedRefs.has(segment.ref)) {
    assert.equal(segment.button, null, `${segment.ref} is locally translated and must not show a request button`);
    continue;
  }
  assert.ok(segment.button, `${segment.ref} lacks a local translation and should show a request button`);
  buttonRefs.add(segment.ref);
  assert.equal(segment.button.state, "idle");
  assert.equal(segment.button.text, "+ Studio");
  assert.equal(segment.button.hostIsSegmentText, true);
  assert.equal(segment.button.insideTranslation, false);
}
assert.equal(buttonRefs.size, 10);

// Disabling the extension removes request buttons and does not alter Sefaria.
await popup.bringToFront();
await popup.locator("#global-enabled").uncheck({ force: true });
await page.waitForFunction(
  () =>
    document.querySelectorAll(".contentSpan.translation.sts-translation").length === 0 &&
    document.querySelectorAll(".sts-request-btn").length === 0,
  null,
  { timeout: 10000 }
);
await popup.locator("#global-enabled").check({ force: true });
await page.waitForFunction(
  () =>
    document.querySelectorAll(".contentSpan.translation.sts-translation").length === 6 &&
    document.querySelectorAll(".sts-request-btn").length === 10,
  null,
  { timeout: 10000 }
);

// Turn automatic folder sync off: a successful request must still force a
// sync so the Studio-saved draft appears in Sefaria.
await popup.bringToFront();
await popup.locator("#folder-sync-enabled").uncheck({ force: true });
await popup.waitForFunction(
  () =>
    chrome.storage.local
      .get("sts:sync")
      .then((result) => result["sts:sync"] && result["sts:sync"].enabled === false),
  null,
  { timeout: 10000 }
);

await page.bringToFront();
const ref7 = "Bava Metzia 79a:7";
await page.evaluate((ref) => {
  window.__stsRequestStates7 = [];
  const seg = document.querySelector(`.segment[data-ref="${ref}"]`);
  const record = () => {
    const button = seg.querySelector(".sts-request-btn");
    const state = button ? button.dataset.stsState || "" : "";
    if (state && window.__stsRequestStates7[window.__stsRequestStates7.length - 1] !== state) {
      window.__stsRequestStates7.push(state);
    }
  };
  record();
  window.__stsRequestObserver7 = new MutationObserver(record);
  window.__stsRequestObserver7.observe(seg, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-sts-state", "disabled", "class"],
  });
}, ref7);

let releaseTranslateDelay;
translateDelay = new Promise((resolve) => {
  releaseTranslateDelay = resolve;
});
await page.locator(`.segment[data-ref="${ref7}"] .sts-request-btn`).click();
await page.waitForFunction(
  (ref) => {
    const button = document.querySelector(`.segment[data-ref="${ref}"] .sts-request-btn`);
    return (
      !!button &&
      button.dataset.stsState === "pending" &&
      button.disabled === true &&
      button.getAttribute("aria-busy") === "true" &&
      button.textContent === "…"
    );
  },
  ref7,
  { timeout: 10000 }
);
await waitFor(() => translateRequests.length >= 1, "first translate request");
assert.deepEqual(translateRequests[0], { ref: ref7, targetLanguage: "fr" });
assert.equal(translateRequests[0].llmConfig, undefined);

// Duplicate clicks while pending are ignored (including synthetic events).
await page.evaluate((ref) => {
  const button = document.querySelector(`.segment[data-ref="${ref}"] .sts-request-btn`);
  button.click();
  button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}, ref7);
await page.waitForTimeout(200);
assert.equal(translateRequests.length, 1, "pending request must not send duplicates");
const pendingTranslation = await page.evaluate(
  (ref) =>
    document.querySelector(`.segment[data-ref="${ref}"] .contentSpan.translation`)?.textContent || "",
  ref7
);
assert.match(pendingTranslation, /The Gemara further inquires/);

releaseTranslateDelay();
await page.waitForFunction(
  (ref) => {
    const span = document.querySelector(`.segment[data-ref="${ref}"] .contentSpan.translation`);
    const button = document.querySelector(`.segment[data-ref="${ref}"] .sts-request-btn`);
    return !!span && span.classList.contains("sts-translation") && !button;
  },
  ref7,
  { timeout: 15000 }
);
const ref7Result = await page.evaluate((ref) => {
  window.__stsRequestObserver7?.disconnect();
  const span = document.querySelector(`.segment[data-ref="${ref}"] .contentSpan.translation`);
  return {
    states: window.__stsRequestStates7,
    text: span?.textContent || "",
    buttonCount: document.querySelectorAll(".sts-request-btn").length,
  };
}, ref7);
assert.deepEqual(ref7Result.states, ["idle", "pending", "success"]);
assert.match(ref7Result.text, /Traduction demandée pour Bava Metzia 79a:7/);
assert.equal(ref7Result.buttonCount, 9);
assert.equal(translateRequests.length, 1);

// A Studio error shows a retryable error state without touching the segment.
const ref8 = "Bava Metzia 79a:8";
const beforeRef8 = await page.evaluate(
  (ref) =>
    document.querySelector(`.segment[data-ref="${ref}"] .contentSpan.translation`)?.textContent || "",
  ref8
);
translateFailOnce.add(ref8);
await page.locator(`.segment[data-ref="${ref8}"] .sts-request-btn`).click();
await page.waitForFunction(
  (ref) => {
    const button = document.querySelector(`.segment[data-ref="${ref}"] .sts-request-btn`);
    return !!button && button.dataset.stsState === "error";
  },
  ref8,
  { timeout: 10000 }
);
await waitFor(
  () => translateRequests.filter((request) => request?.ref === ref8).length === 1,
  "failed translate request"
);
const ref8Error = await page.evaluate((ref) => {
  const button = document.querySelector(`.segment[data-ref="${ref}"] .sts-request-btn`);
  const span = document.querySelector(`.segment[data-ref="${ref}"] .contentSpan.translation`);
  return {
    state: button?.dataset.stsState || "",
    text: button?.textContent || "",
    disabled: button?.disabled,
    title: button?.title || "",
    translated: !!span?.classList.contains("sts-translation"),
    translation: span?.textContent || "",
  };
}, ref8);
assert.equal(ref8Error.state, "error");
assert.equal(ref8Error.text, "↻ Studio");
assert.equal(ref8Error.disabled, false);
assert.match(ref8Error.title, /^Erreur : le Studio a refusé la demande \(Provider indisponible \(mock\)\)/);
assert.match(ref8Error.title, /réessayer/);
assert.equal(ref8Error.translated, false);
assert.equal(ref8Error.translation, beforeRef8);

await page.locator(`.segment[data-ref="${ref8}"] .sts-request-btn`).click();
await page.waitForFunction(
  (ref) => {
    const span = document.querySelector(`.segment[data-ref="${ref}"] .contentSpan.translation`);
    const button = document.querySelector(`.segment[data-ref="${ref}"] .sts-request-btn`);
    return !!span && span.classList.contains("sts-translation") && !button;
  },
  ref8,
  { timeout: 15000 }
);
await waitFor(
  () => translateRequests.filter((request) => request?.ref === ref8).length === 2,
  "retried translate request"
);
const ref8Success = await page.evaluate((ref) => ({
  text: document.querySelector(`.segment[data-ref="${ref}"] .contentSpan.translation`)?.textContent || "",
  buttonCount: document.querySelectorAll(".sts-request-btn").length,
}), ref8);
assert.match(ref8Success.text, /Traduction demandée pour Bava Metzia 79a:8/);
assert.equal(ref8Success.buttonCount, 8);
assert.equal(translateRequests.filter((request) => request?.ref === ref8).length, 2);

// An explicit language takes precedence over the Sefaria cookie and limits the
// overlay even when another local language covers the page.
await context.addCookies([
  { name: "translation_language_preference", value: "fr", domain: ".sefaria.org", path: "/" },
]);
const language = popup.getByLabel("Langue de traduction");
assert.equal(await language.inputValue(), "");
assert.deepEqual(await language.locator("option").evaluateAll((options) => options.map((option) => option.value)), [
  "", "fr", "es", "de", "it", "pt",
]);
await language.selectOption("es");
await page.waitForSelector('.segment[data-ref="Bava Metzia 79a:1"] .sts-request-btn[data-sts-target-language="es"]');
assert.equal(await page.locator(".sts-translation").count(), 0);
const firstSegment = page.locator('.segment[data-ref="Bava Metzia 79a:1"]');
assert.match(await firstSegment.locator(".contentSpan.translation").innerText(), /This is the statement/);

await popup.reload();
await popup.waitForFunction(() => document.querySelector("#target-language").value === "es");
assert.equal(await popup.locator("#studio-url").isVisible(), false);
assert.equal(await popup.locator("#dropzone").isVisible(), false);
await firstSegment.locator(".sts-request-btn").click();
await waitFor(() => translateRequests.at(-1)?.targetLanguage === "es", "explicit Spanish request");
assert.deepEqual(translateRequests.at(-1), { ref: "Bava Metzia 79a:1", targetLanguage: "es" });
await firstSegment.locator('[data-sts-lang="es"] .sts-badge').waitFor();
assert.equal(await page.locator(".sts-translation").count(), 1);
assert.equal(await firstSegment.locator(".sts-request-btn").count(), 0);

await language.selectOption("");
await firstSegment.locator('[data-sts-lang="fr"] .sts-badge').waitFor();
assert.equal(await page.locator('.sts-request-btn[data-sts-target-language="es"]').count(), 0);

// Re-enable automatic folder sync for the remaining folder tests.
await popup.bringToFront();
await popup.locator("#sync-settings summary").click();
await popup.locator("#file-settings summary").click();
await popup.locator("#folder-sync-enabled").check({ force: true });
await popup.waitForFunction(
  () =>
    chrome.storage.local
      .get("sts:sync")
      .then((result) => result["sts:sync"] && result["sts:sync"].enabled === true),
  null,
  { timeout: 10000 }
);

// Updating the folder content is picked up on the next reader page load.
const updatedBava = JSON.parse(folderPayload.files[0].content);
updatedBava.segments["Bava Metzia 79a:1"] = ["Traduction mise à jour depuis le dossier."];
const updatedBavaText = JSON.stringify(updatedBava, null, 2);
folderPayload = {
  directory: studioDirectory,
  files: [
    {
      filename: "Bava Metzia__fr.json",
      content: updatedBavaText,
      mtimeMs: Date.now(),
      size: updatedBavaText.length,
    },
  ],
};
await page.reload({ waitUntil: "domcontentloaded", timeout: 60000 });
await page.waitForFunction(
  () => {
    const span = document.querySelector(
      '.segment[data-ref="Bava Metzia 79a:1"] .contentSpan.translation'
    );
    return !!span && /Traduction mise à jour depuis le dossier/.test(span.textContent || "");
  },
  null,
  { timeout: 30000 }
);
await popup.waitForFunction(() => document.querySelectorAll(".file-item").length === 1);
const popupAfterUpdate = await popup.evaluate(() => ({
  count: document.querySelectorAll(".file-item").length,
  item: document.querySelector(".file-item")?.innerText || "",
}));
assert.equal(popupAfterUpdate.count, 1);
assert.match(popupAfterUpdate.item, /Bava Metzia/);
assert.match(popupAfterUpdate.item, /Dossier Studio/);

// Removing a file from the folder removes it locally; the next folder file syncs.
folderPayload = {
  directory: studioDirectory,
  files: [
    {
      filename: "Rashi on Genesis__fr.json",
      content: rashiSampleText,
      mtimeMs: Date.now(),
      size: rashiSampleText.length,
    },
  ],
};
await popup.bringToFront();
await popup.locator("#sync-now").click();
await popup.waitForFunction(
  () =>
    document.querySelectorAll(".file-item").length === 1 &&
    (document.querySelector(".file-item")?.innerText || "").includes("Rashi on Genesis"),
  null,
  { timeout: 20000 }
);
await page.waitForFunction(
  () => document.querySelectorAll(".contentSpan.translation.sts-translation").length === 0,
  null,
  { timeout: 15000 }
);
await gotoReader("Rashi_on_Genesis.1.1", "?lang=bi", "Rashi on Genesis 1:1:1");
await page.waitForFunction(
  () =>
    document.querySelectorAll(".contentSpan.translation.sts-translation").length === 3 &&
    document.querySelectorAll(".sts-request-btn").length === 0,
  null,
  { timeout: 15000 }
);

// A sync failure keeps previously synced files and reports the error.
await new Promise((resolve) => folderServer.close(resolve));
await popup.bringToFront();
await popup.locator("#sync-now").click();
await popup.waitForFunction(
  () => (document.querySelector("#sync-status")?.textContent || "").includes("Échec"),
  null,
  { timeout: 20000 }
);
const folderErrorState = await popup.evaluate(() => ({
  status: document.querySelector("#sync-status")?.textContent || "",
  count: document.querySelectorAll(".file-item").length,
  item: document.querySelector(".file-item")?.innerText || "",
}));
assert.match(folderErrorState.status, /Studio injoignable/);
assert.equal(await popup.locator("#sync-overview").innerText(), "À vérifier");
assert.equal(folderErrorState.count, 1);
assert.match(folderErrorState.item, /Rashi on Genesis/);

await popup.locator("#folder-sync-enabled").uncheck({ force: true });
await popup.waitForFunction(
  () =>
    chrome.storage.local
      .get("sts:sync")
      .then((result) => result["sts:sync"] && result["sts:sync"].enabled === false),
  null,
  { timeout: 10000 }
);

await context.close();
console.log("E2E PASSED");
