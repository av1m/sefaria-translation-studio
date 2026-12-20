import { describe, it, expect, beforeEach } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const M = require("../lib/matching.js");
const S = require("../lib/storage.js")(M);
const F = require("../lib/folder-sync.js")(M);

const samplesDir = join(__dirname, "..", "samples");
const bavaText = readFileSync(join(samplesDir, "bava-metzia-79a-fr.json"), "utf-8");
const rashiText = readFileSync(join(samplesDir, "rashi-on-genesis-1-1-fr.json"), "utf-8");
const rifText = readFileSync(join(samplesDir, "rif-bava-metzia-49a-2-fr.json"), "utf-8");

function createChromeMock() {
  const store = new Map<string, unknown>();
  let setCalls = 0;
  const reads: Array<string | string[] | null | undefined> = [];
  const local = {
    async get(keys?: string | string[] | null) {
      reads.push(keys);
      if (keys == null) {
        const all: Record<string, unknown> = {};
        for (const [key, value] of store) all[key] = value;
        return all;
      }
      const list = Array.isArray(keys) ? keys : [keys];
      const result: Record<string, unknown> = {};
      for (const key of list) {
        if (store.has(key)) result[key] = store.get(key);
      }
      return result;
    },
    async set(obj: Record<string, unknown>) {
      setCalls++;
      for (const [key, value] of Object.entries(obj)) {
        store.set(key, value === null ? null : structuredClone(value));
      }
    },
    async remove(keys: string | string[]) {
      for (const key of Array.isArray(keys) ? keys : [keys]) store.delete(key);
    },
  };
  Object.assign(globalThis, { chrome: { storage: { local } } });
  return { store, reads, getSetCalls: () => setCalls };
}

function folderListing(files: Array<{ filename: string; content: string }>) {
  return F.parseListing({ directory: "/studio/data/versions", files });
}

describe("scoped library reader", () => {
  it("reads only matching payloads, keeps index order, and picks up DOM refs that appear later", async () => {
    const mock = createChromeMock();
    const listing = folderListing(Array.from({ length: 100 }, (_, i) => ({
      filename: `Unrelated ${i}.json`,
      content: JSON.stringify({
        indexTitle: `Unrelated volume ${i}`,
        actualLanguage: "fr",
        segments: { [`Unrelated volume ${i} 1:1`]: "Non pertinent" },
      }),
    })));
    await S.applyFolderSync(listing.entries);

    const manual = async (versionTitle: string, actualLanguage: string, segments: Record<string, string | string[]>) =>
      (await S.addFile(M.parseTranslationFile({
        name: "export.json",
        text: JSON.stringify({ indexTitle: "Filename and metadata title differ", versionTitle, actualLanguage, segments }),
      }), "export.json")).meta;
    const exact = await manual("Exact", "fr", { "Bava Metzia 79a:1": "Exact dans un fichier plus ancien" });
    const parent = await manual("Array", "fr", {
      "Bava Metzia 79a": ["Parent dans un fichier plus récent"],
      "Notes_on_Rashi_on_Bava_Metzia 79a:7": ["Première note", "Deuxième note"],
    });
    const spanish = await manual("Spanish", "es", { "Bava Metzia 79a:1": "Traducción" });
    const disabled = await manual("Disabled", "fr", { "Bava Metzia 79a:1": "Traduction désactivée" });
    const commentary = await manual("Commentary", "fr", {
      "Rif Bava Metzia 49a:2:1": "Export CSV avec suffixe",
    });
    await S.setFileEnabled(disabled.id, false);

    mock.reads.length = 0;
    const reader = S.createLibraryReader();
    expect(await reader.load([], null)).toEqual([]);
    const initial = await reader.load(["Bava_Metzia 79a:01"], null);
    expect(initial.map((file: { id: string }) => file.id)).toEqual([spanish.id, parent.id, exact.id]);
    expect(M.analyzePage(initial, ["Bava Metzia 79a:1"], "en").language).toBe("fr");
    expect(M.analyzePage(initial, ["Bava Metzia 79a:1"], "es").language).toBe("es");
    expect(M.createMatcher(initial, { language: "fr" }).lookup("Bava Metzia 79a:01")?.text)
      .toBe("Parent dans un fichier plus récent");
    expect(mock.reads).toEqual([S.INDEX_KEY, [spanish.id, parent.id, exact.id].map((id) => S.FILE_PREFIX + id)]);

    const commentaryRefs = ["Notes on Rashi on Bava Metzia 79a:7:02", "Rif Bava Metzia 49a:02"];
    const later = await reader.load(commentaryRefs, "fr");
    expect(later.map((file: { id: string }) => file.id)).toEqual([commentary.id, parent.id]);
    expect(later[1].segments).toBe(initial[1].segments);
    const matcher = M.createMatcher(later);
    expect(matcher.lookup(commentaryRefs[0])?.text).toBe("Deuxième note");
    expect(matcher.lookup(commentaryRefs[1])?.text).toBe("Export CSV avec suffixe");
    expect(mock.reads.slice(2)).toEqual([[S.FILE_PREFIX + commentary.id]]);
  });

  it("keeps legacy versions eligible and invalidates changed payloads without refetching others", async () => {
    const mock = createChromeMock();
    const ref = "Bereshit 1:1";
    const legacyMeta = { id: "legacy", indexTitle: "Genesis", actualLanguage: "en" };
    const legacyData = { actualLanguage: "fr", segments: { [ref]: "Alias historique" } };
    mock.store.set(S.INDEX_KEY, [legacyMeta]);
    mock.store.set(S.FILE_PREFIX + legacyMeta.id, legacyData);
    const parsed = M.parseTranslationFile({
      name: "new.json",
      text: JSON.stringify({ segments: { [ref]: "Nouvelle version" }, actualLanguage: "fr" }),
    });
    const { meta } = await S.addFile(parsed, "new.json");
    const reader = S.createLibraryReader();
    const original = await reader.load([ref], "fr");
    expect(M.createMatcher(original, { language: "fr" }).lookup(ref)?.text).toBe("Nouvelle version");
    expect(original).toHaveLength(2);

    await S.addFile({ ...parsed, segments: { [ref]: "Version remplacée" } }, "new.json");
    reader.invalidate({ [S.INDEX_KEY]: {}, [S.FILE_PREFIX + meta.id]: {} });
    mock.reads.length = 0;
    const reloaded = await reader.load([ref], "fr");
    expect(M.createMatcher(reloaded).lookup(ref)?.text).toBe("Version remplacée");
    expect(reloaded[1].segments).toBe(original[1].segments);
    expect(mock.reads).toEqual([S.INDEX_KEY, [S.FILE_PREFIX + meta.id]]);

    await S.removeFile(meta.id);
    reader.invalidate({ [S.INDEX_KEY]: {}, [S.FILE_PREFIX + meta.id]: {} });
    expect(M.createMatcher(await reader.load([ref], "fr"), { language: "fr" }).lookup(ref)?.text)
      .toBe("Alias historique");
  });
});

describe("folder sync storage", () => {
  let mock: ReturnType<typeof createChromeMock>;

  beforeEach(() => {
    mock = createChromeMock();
  });

  it("defaults legacy settings to automatic and preserves concurrent popup changes", async () => {
    mock.store.set(S.SETTINGS_KEY, { enabled: true, preferredLanguage: "fr" });
    expect((await S.getSettings()).targetLanguage).toBe("");

    await Promise.all([
      S.updateSettings({ enabled: false }),
      S.updateSettings({ targetLanguage: "es" }),
    ]);
    expect(await S.getSettings()).toMatchObject({
      enabled: false,
      preferredLanguage: "fr",
      targetLanguage: "es",
    });

    await S.updateSettings({ targetLanguage: "" });
    expect((await S.getSettings()).targetLanguage).toBe("");
  });

  it("sync settings default and merge", async () => {
    expect(await S.getSync()).toEqual({ enabled: false, baseUrl: "http://localhost:3000" });
    const next = await S.updateSync({ enabled: true, baseUrl: "http://127.0.0.1:3001" });
    expect(next).toEqual({ enabled: true, baseUrl: "http://127.0.0.1:3001" });
    expect(await S.getSync()).toEqual({ enabled: true, baseUrl: "http://127.0.0.1:3001" });
    const patched = await S.updateSync({ lastError: "boom" });
    expect(patched.enabled).toBe(true);
    expect(patched.baseUrl).toBe("http://127.0.0.1:3001");
    expect(patched.lastError).toBe("boom");
  });

  it("addFile marks manual uploads and replaces the same identity in place", async () => {
    const parsed = M.parseTranslationFile({ name: "bava.json", text: bavaText });
    const first = await S.addFile(parsed, "bava.json");
    expect(first.replaced).toBe(false);
    const firstId = first.meta.id;
    let metas = await S.listFilesMeta();
    expect(metas).toHaveLength(1);
    expect(metas[0].source).toBe("manual");
    expect(metas[0].filename).toBe("bava.json");

    const changed = Object.assign({}, parsed, {
      segments: { "Bava Metzia 79a:1": ["Texte mis à jour"] },
      segmentCount: 1,
    });
    const second = await S.addFile(changed, "bava-v2.json");
    expect(second.replaced).toBe(true);
    metas = await S.listFilesMeta();
    expect(metas).toHaveLength(1);
    expect(metas[0].id).toBe(firstId);
    expect(metas[0].filename).toBe("bava-v2.json");
    expect(metas[0].segmentCount).toBe(1);
    const files = await S.loadAllFiles();
    expect(files).toHaveLength(1);
    expect(files[0].source).toBe("manual");
    expect(files[0].segments["Bava Metzia 79a:1"]).toEqual(["Texte mis à jour"]);
  });

  it("applyFolderSync adds folder files with source and content hash", async () => {
    const listing = folderListing([
      { filename: "Bava Metzia__fr.json", content: bavaText },
      { filename: "Rashi on Genesis__fr.json", content: rashiText },
    ]);
    const summary = await S.applyFolderSync(listing.entries, {
      preserveFilenames: listing.failedFilenames,
    });
    expect(summary).toEqual({ added: 2, updated: 0, removed: 0, unchanged: 0 });

    const metas = await S.listFilesMeta();
    expect(metas).toHaveLength(2);
    for (const meta of metas) {
      expect(meta.source).toBe("folder");
      expect(meta.contentHash).toBeTruthy();
      expect(meta.enabled).toBe(true);
    }
    const files = await S.loadAllFiles();
    const bava = files.find((file: { indexTitle: string }) => file.indexTitle === "Bava Metzia");
    expect(bava.source).toBe("folder");
    expect(bava.filename).toBe("Bava Metzia__fr.json");
    expect(bava.segments["Bava Metzia 79a:2"]).toBeTruthy();

    const callsBefore = mock.getSetCalls();
    const again = await S.applyFolderSync(listing.entries, {
      preserveFilenames: listing.failedFilenames,
    });
    expect(again).toEqual({ added: 0, updated: 0, removed: 0, unchanged: 2 });
    expect(mock.getSetCalls()).toBe(callsBefore);
  });

  it("applyFolderSync updates changed content in place, keeping id and enabled state", async () => {
    const listing = folderListing([{ filename: "Bava Metzia__fr.json", content: bavaText }]);
    await S.applyFolderSync(listing.entries);
    const before = (await S.listFilesMeta())[0];
    await S.setFileEnabled(before.id, false);

    const updatedJson = JSON.parse(bavaText);
    updatedJson.segments["Bava Metzia 79a:1"] = ["Nouvelle traduction locale"];
    const updatedText = JSON.stringify(updatedJson, null, 2);
    const updatedListing = folderListing([
      { filename: "Bava Metzia__fr.json", content: updatedText },
    ]);
    const summary = await S.applyFolderSync(updatedListing.entries);
    expect(summary).toEqual({ added: 0, updated: 1, removed: 0, unchanged: 0 });

    const after = await S.listFilesMeta();
    expect(after).toHaveLength(1);
    expect(after[0].id).toBe(before.id);
    expect(after[0].enabled).toBe(false);
    expect(after[0].contentHash).toBe(M.hashString(updatedText));
    const files = await S.loadAllFiles();
    expect(files).toHaveLength(1);
    expect(files[0].enabled).toBe(false);
    expect(files[0].segments["Bava Metzia 79a:1"]).toEqual(["Nouvelle traduction locale"]);
  });

  it("backfills the manifest for an unchanged legacy folder file without rewriting its payload", async () => {
    const listing = folderListing([{ filename: "Bava Metzia__fr.json", content: bavaText }]);
    await S.applyFolderSync(listing.entries);
    const [meta] = await S.listFilesMeta();
    const key = S.FILE_PREFIX + meta.id;
    const legacyMeta = { ...meta, enabled: false, loadedAt: 123 };
    delete legacyMeta.refTitlesV1;
    delete legacyMeta.lookupLanguageV1;
    const ref = "Notes on Rashi on Bava Metzia 79a:1:2";
    const legacyPayload = {
      ...mock.store.get(key) as object,
      actualLanguage: "es",
      segments: { "Notes on Rashi on Bava Metzia 79a:1": ["Primera", "Segunda"] },
    };
    mock.store.set(S.INDEX_KEY, [legacyMeta]);
    mock.store.set(key, legacyPayload);

    expect(await S.applyFolderSync(listing.entries)).toEqual({
      added: 0, updated: 0, removed: 0, unchanged: 1,
    });
    expect(await S.listFilesMeta()).toEqual([{
      ...legacyMeta,
      refTitlesV1: ["Notes on Rashi on Bava Metzia"],
      lookupLanguageV1: "es",
    }]);
    expect(mock.store.get(key)).toBe(legacyPayload);
    const writes = mock.getSetCalls();
    await S.applyFolderSync(listing.entries);
    expect(mock.getSetCalls()).toBe(writes);

    await S.setFileEnabled(meta.id, true);
    const reader = S.createLibraryReader();
    expect(await reader.load(["Bava Metzia 79a:1"], null)).toEqual([]);
    const files = await reader.load([ref], "es");
    expect(M.createMatcher(files, { language: "es" }).lookup(ref)?.text).toBe("Segunda");
  });

  it("applyFolderSync removes folder files missing from the folder and keeps manual files", async () => {
    const listing = folderListing([
      { filename: "Bava Metzia__fr.json", content: bavaText },
      { filename: "Rashi on Genesis__fr.json", content: rashiText },
    ]);
    await S.applyFolderSync(listing.entries);
    const rif = M.parseTranslationFile({ name: "rif.json", text: rifText });
    await S.addFile(rif, "rif.json");
    const metasBefore = await S.listFilesMeta();
    const bavaMeta = metasBefore.find((meta: { indexTitle: string }) => meta.indexTitle === "Bava Metzia");

    const onlyRashi = folderListing([
      { filename: "Rashi on Genesis__fr.json", content: rashiText },
    ]);
    const summary = await S.applyFolderSync(onlyRashi.entries);
    expect(summary).toEqual({ added: 0, updated: 0, removed: 1, unchanged: 1 });

    const metas = await S.listFilesMeta();
    expect(metas.map((meta: { indexTitle: string }) => meta.indexTitle).sort()).toEqual([
      "Rashi on Genesis",
      "Rif Bava Metzia",
    ]);
    expect(metas.find((meta: { indexTitle: string }) => meta.indexTitle === "Rif Bava Metzia").source).toBe(
      "manual"
    );
    expect(mock.store.has(S.FILE_PREFIX + bavaMeta.id)).toBe(false);
  });

  it("applyFolderSync takes over a manual file with the same identity, then manages it", async () => {
    const parsed = M.parseTranslationFile({ name: "manual.json", text: bavaText });
    await S.addFile(parsed, "manual.json");
    const listing = folderListing([{ filename: "Bava Metzia__fr.json", content: bavaText }]);
    let summary = await S.applyFolderSync(listing.entries);
    expect(summary).toEqual({ added: 0, updated: 1, removed: 0, unchanged: 0 });
    let metas = await S.listFilesMeta();
    expect(metas).toHaveLength(1);
    expect(metas[0].source).toBe("folder");
    expect(metas[0].filename).toBe("Bava Metzia__fr.json");

    summary = await S.applyFolderSync([]);
    expect(summary).toEqual({ added: 0, updated: 0, removed: 1, unchanged: 0 });
    metas = await S.listFilesMeta();
    expect(metas).toEqual([]);
  });

  it("applyFolderSync preserves a previously synced copy when its file fails to parse", async () => {
    const listing = folderListing([{ filename: "Bava Metzia__fr.json", content: bavaText }]);
    await S.applyFolderSync(listing.entries);

    const preserved = await S.applyFolderSync([], {
      preserveFilenames: ["Bava Metzia__fr.json"],
    });
    expect(preserved).toEqual({ added: 0, updated: 0, removed: 0, unchanged: 0 });
    expect(await S.listFilesMeta()).toHaveLength(1);

    const removed = await S.applyFolderSync([], { preserveFilenames: [] });
    expect(removed).toEqual({ added: 0, updated: 0, removed: 1, unchanged: 0 });
    expect(await S.listFilesMeta()).toEqual([]);
  });

  it("applyFolderSync handles a deleted folder by removing folder files", async () => {
    const listing = folderListing([{ filename: "Bava Metzia__fr.json", content: bavaText }]);
    await S.applyFolderSync(listing.entries);
    const summary = await S.applyFolderSync([], { preserveFilenames: [] });
    expect(summary).toEqual({ added: 0, updated: 0, removed: 1, unchanged: 0 });
    expect(await S.listFilesMeta()).toEqual([]);
    expect(await S.loadAllFiles()).toEqual([]);
  });
});
