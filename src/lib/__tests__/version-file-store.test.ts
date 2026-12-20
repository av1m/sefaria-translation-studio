import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { VersionFileStore } from "../version-file-store";
import { GET as getVersionFiles } from "@/app/api/version-files/route";

describe("VersionFileStore", () => {
  let dir: string;
  let store: VersionFileStore;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "vfs-test-"));
    store = new VersionFileStore(dir);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("save + load round-trip with single-text ref", async () => {
    await store.save("Genesis", "Genesis 1:1", "In the beginning", "fr");
    const data = await store.load("Genesis", "fr");
    expect(data).not.toBeNull();
    expect(data!.segments["Genesis 1:1"]).toBe("In the beginning");
    expect(data!.indexTitle).toBe("Genesis");
  });

  it("save + load with multi-Comment ref preserves array order", async () => {
    const drafts = ["Comment 1", "Comment 2", "Comment 3"];
    await store.save("Rashi on Genesis", "Rashi on Genesis 1:1", drafts, "fr");
    const data = await store.load("Rashi on Genesis", "fr");
    expect(data!.segments["Rashi on Genesis 1:1"]).toEqual(drafts);
  });

  it("save does NOT overwrite other refs", async () => {
    await store.save("Genesis", "Genesis 1:1", "First", "fr");
    await store.save("Genesis", "Genesis 1:2", "Second", "fr");
    const data = await store.load("Genesis", "fr");
    expect(data!.segments["Genesis 1:1"]).toBe("First");
    expect(data!.segments["Genesis 1:2"]).toBe("Second");
  });

  it("save same ref twice does NOT overwrite the first", async () => {
    await store.save("Genesis", "Genesis 1:1", "Original", "fr");
    await store.save("Genesis", "Genesis 1:1", "Replacement", "fr");
    const data = await store.load("Genesis", "fr");
    expect(data!.segments["Genesis 1:1"]).toBe("Original");
  });

  it("lists Studio versions separately by language and reports malformed JSON", async () => {
    await store.save("Genesis", "Genesis 1:1", "French", "fr");
    await store.save("Genesis", "Genesis 1:1", "Spanish", "es");
    await writeFile(join(dir, "broken.json"), "{");
    await writeFile(join(dir, "external.csv"), "Ref,text");
    expect(await store.listSavedVersions()).toEqual({
      versions: [
        { indexTitle: "Genesis", actualLanguage: "es", versionTitle: "Sefaria Translation Studio [es]", refCount: 1 },
        { indexTitle: "Genesis", actualLanguage: "fr", versionTitle: "Sefaria Translation Studio [fr]", refCount: 1 },
      ],
      unreadable: ["broken.json"],
    });
  });

  it("revalidates the folder response and sends a new body when a file changes", async () => {
    vi.stubEnv("STUDIO_VERSIONS_DIR", dir);
    try {
      await store.save("Genesis", "Genesis 1:1", "First", "fr");
      const url = "http://localhost/api/version-files";
      const original = await getVersionFiles(new Request(url));
      const etag = original.headers.get("etag");
      expect(etag).toBeTruthy();
      const conditional = () => new Request(url, { headers: { "If-None-Match": etag! } });
      const unchanged = await getVersionFiles(conditional());
      expect(unchanged.status).toBe(304);
      expect(await unchanged.text()).toBe("");
      await store.save("Genesis", "Genesis 1:2", "Second", "fr");
      const changed = await getVersionFiles(conditional());
      expect(changed.status).toBe(200);
      expect(changed.headers.get("etag")).not.toBe(etag);
      expect((await changed.json()).files[0].content).toContain("Second");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("edits the exact stored key, preserves array numbering, and rejects stale deletions", async () => {
    await store.save("Genesis", "Genesis 1", ["First", "Second"], "fr");
    const edit = store.updateSegment("Genesis", "fr", "Genesis 1", ["First", "Second"], ["Edited", "Second"]);
    const save = store.save("Genesis", "Genesis 2:1", "Other", "fr");
    await expect(edit).resolves.toBe("updated");
    await save;
    await expect(store.updateSegment("Genesis", "fr", "Genesis 1", ["First", "Second"], null)).resolves.toBe("conflict");
    await expect(store.updateSegment("Genesis", "fr", "Genesis 1", ["Edited", "Second"], ["Edited"])).resolves.toBe("invalid");
    expect(await store.exportCSV("Genesis", "fr")).toContain("Genesis 1:1,Edited\nGenesis 1:2,Second");
    await expect(store.updateSegment("Genesis", "fr", "Genesis 1", ["Edited", "Second"], null)).resolves.toBe("updated");
    expect((await store.load("Genesis", "fr"))?.segments).toEqual({ "Genesis 2:1": "Other" });
  });

  it("serializes concurrent writes to the same Version across store instances", async () => {
    const otherStore = new VersionFileStore(dir);
    await Promise.all([
      store.save("Genesis", "Genesis 1:1", "first", "fr"),
      otherStore.save("Genesis", "Genesis.1.1", "duplicate", "fr"),
      otherStore.save("Genesis", "Genesis 1:2", ["second"], "fr"),
      store.save("Genesis", "Genesis 1:3", ["third"], "fr"),
    ]);
    const data = await store.load("Genesis", "fr");
    expect(data?.segments).toEqual({
      "Genesis 1:1": "first",
      "Genesis 1:2": ["second"],
      "Genesis 1:3": ["third"],
    });
  });

  it("replaces the Version atomically so an open reader keeps its snapshot", async () => {
    await store.save("Genesis", "Genesis 1:1", "First", "fr");
    const reader = await open(join(dir, "Genesis__fr.json"), "r");
    try {
      await store.save("Genesis", "Genesis 1:2", "Second", "fr");
      const before = JSON.parse(await reader.readFile("utf-8"));
      expect(before.segments).toEqual({ "Genesis 1:1": "First" });
      expect((await store.load("Genesis", "fr"))?.segments).toEqual({
        "Genesis 1:1": "First",
        "Genesis 1:2": "Second",
      });
    } finally {
      await reader.close();
    }
  });

  it("stores reader URL and dotted Ref aliases under the same normalized Ref", async () => {
    await store.save(
      "Bava Metzia",
      " https://www.sefaria.org.il/Bava_Metzia.79a.1?lang=bi#reader ",
      ["Original"],
      "fr",
    );
    await store.save("Bava Metzia", "Bava_Metzia.79a.1", "Replacement", "fr");
    const data = await store.load("Bava Metzia", "fr");
    expect(data?.segments).toEqual({ "Bava Metzia 79a:1": ["Original"] });
  });

  it("keeps a matching legacy alias and its original export unchanged", async () => {
    await store.save("Genesis", "Genesis 1:1", "Original", "fr");
    const path = join(dir, "Genesis__fr.json");
    const legacy = (await readFile(path, "utf-8")).replace("Genesis 1:1", "Genesis.1.1");
    await writeFile(path, legacy);
    const csv = await store.exportCSV("Genesis", "fr");

    await store.save("Genesis", "Genesis 1:1", "Replacement", "fr");

    expect(await readFile(path, "utf-8")).toBe(legacy);
    expect(await store.exportCSV("Genesis", "fr")).toBe(csv);
  });

  it.each(["{", '{"segments":{"Genesis 1:1":[null]}}'])(
    "rejects invalid existing Version contents without overwriting them (%s)",
    async (invalid) => {
      const path = join(dir, "Genesis__fr.json");
      await writeFile(path, invalid);

      await expect(store.save("Genesis", "Genesis 1:2", "Second", "fr"))
        .rejects.toThrow(/Invalid Version file/);
      expect(await readFile(path, "utf-8")).toBe(invalid);

      await rm(path);
      await store.save("Genesis", "Genesis 1:2", "Second", "fr");
      expect((await store.load("Genesis", "fr"))?.segments).toEqual({
        "Genesis 1:2": "Second",
      });
    },
  );

  it("exportCSV produces correct Sefaria format", async () => {
    await store.save("Genesis", "Genesis 1:1", "Au commencement", "fr");
    await store.save("Genesis", "Genesis 1:2", "La terre était", "fr");
    const csv = await store.exportCSV("Genesis", "fr");
    const lines = csv.split("\n");
    expect(lines[0]).toBe("Index Title,Genesis");
    expect(lines[1]).toContain("Version Title,Sefaria Translation Studio [fr]");
    expect(lines[2]).toBe("Language,en");
    expect(lines[4]).toBe("Version Notes,");
    expect(lines[5]).toBe("Genesis 1:1,Au commencement");
    expect(lines[6]).toBe("Genesis 1:2,La terre était");
  });

  it("exportCSV multi-Comment uses sub-Ref numbering", async () => {
    await store.save(
      "Rashi on Genesis",
      "Rashi on Genesis 1:1",
      ["A", "B", "C"],
      "fr",
    );
    const csv = await store.exportCSV("Rashi on Genesis", "fr");
    const lines = csv.split("\n");
    expect(lines[5]).toBe("Rashi on Genesis 1:1:1,A");
    expect(lines[6]).toBe("Rashi on Genesis 1:1:2,B");
    expect(lines[7]).toBe("Rashi on Genesis 1:1:3,C");
  });

  it("load non-existent index returns null", async () => {
    const data = await store.load("Nonexistent", "fr");
    expect(data).toBeNull();
  });

  it("sanitizes special chars in filenames", async () => {
    await store.save("Rashi on Genesis/Exodus", "Ref 1", "text", "fr");
    const data = await store.load("Rashi on Genesis/Exodus", "fr");
    expect(data).not.toBeNull();
    expect(data!.indexTitle).toBe("Rashi on Genesis/Exodus");
  });

  it("list returns an empty listing when the folder does not exist", async () => {
    const missing = join(dir, "missing");
    const listing = await new VersionFileStore(missing).list();
    expect(listing.directory).toBe(resolve(missing));
    expect(listing.files).toEqual([]);
  });

  it("list returns json and csv files sorted, ignoring hidden, other and nested files", async () => {
    await store.save("Genesis", "Genesis 1:1", "Au commencement", "fr");
    await writeFile(join(dir, "custom.csv"), "Index Title,Genesis\n", "utf-8");
    await writeFile(join(dir, ".hidden.json"), "{}", "utf-8");
    await writeFile(join(dir, "notes.txt"), "ignore", "utf-8");
    await mkdir(join(dir, "nested"));
    await writeFile(join(dir, "nested", "inner.json"), "{}", "utf-8");

    const listing = await store.list();
    expect(listing.directory).toBe(resolve(dir));
    const expectedNames = ["Genesis__fr.json", "custom.csv"].sort((a, b) => a.localeCompare(b));
    expect(listing.files.map((file) => file.filename)).toEqual(expectedNames);

    const json = listing.files.find((file) => file.filename === "Genesis__fr.json")!;
    expect(JSON.parse(json.content).segments["Genesis 1:1"]).toBe("Au commencement");
    expect(json.size).toBe(Buffer.byteLength(json.content, "utf8"));
    expect(json.mtimeMs).toBeGreaterThan(0);

    const csv = listing.files.find((file) => file.filename === "custom.csv")!;
    expect(csv.content).toBe("Index Title,Genesis\n");
  });

  it("uses STUDIO_VERSIONS_DIR when no explicit directory is passed", async () => {
    const previous = process.env.STUDIO_VERSIONS_DIR;
    process.env.STUDIO_VERSIONS_DIR = dir;
    try {
      const envStore = new VersionFileStore();
      expect(envStore.directory()).toBe(dir);
      await envStore.save("Genesis", "Genesis 1:1", "Test", "fr");
      const listing = await envStore.list();
      expect(listing.directory).toBe(dir);
      expect(listing.files.map((file) => file.filename)).toContain("Genesis__fr.json");
    } finally {
      if (previous === undefined) delete process.env.STUDIO_VERSIONS_DIR;
      else process.env.STUDIO_VERSIONS_DIR = previous;
    }
  });
});
