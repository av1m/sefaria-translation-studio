import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const M = require("../lib/matching.js");

const samplesDir = join(__dirname, "..", "samples");

describe("parseTranslationFile — Version JSON", () => {
  it("parses a Studio Version file with arrays and strings", () => {
    const text = JSON.stringify({
      indexTitle: "Bava Metzia",
      versionTitle: "Sefaria Translation Studio [fr]",
      language: "en",
      actualLanguage: "fr",
      versionSource: "https://github.com/user/sefaria-studio",
      license: "CC0",
      segments: {
        "Bava Metzia 79a:1": ["Premier segment."],
        "Bava Metzia 79a:2": "Deuxième segment.",
      },
    });
    const parsed = M.parseTranslationFile({ name: "Bava Metzia__fr.json", text });
    expect(parsed.indexTitle).toBe("Bava Metzia");
    expect(parsed.versionTitle).toBe("Sefaria Translation Studio [fr]");
    expect(parsed.language).toBe("en");
    expect(parsed.actualLanguage).toBe("fr");
    expect(parsed.license).toBe("CC0");
    expect(parsed.segmentCount).toBe(2);
    expect(parsed.skippedSegments).toBe(0);
    expect(parsed.segments["Bava Metzia 79a:1"]).toEqual(["Premier segment."]);
    expect(parsed.segments["Bava Metzia 79a:2"]).toBe("Deuxième segment.");
  });

  it("skips invalid segment values and normalizes keys", () => {
    const text = JSON.stringify({
      indexTitle: "Genesis",
      actualLanguage: "fr",
      segments: {
        "Genesis_1:1": "Au commencement",
        "Genesis 1:2": 42,
        "  Genesis   1:3 ": ["Troisième"],
      },
    });
    const parsed = M.parseTranslationFile({ name: "genesis.json", text });
    expect(parsed.segmentCount).toBe(2);
    expect(parsed.skippedSegments).toBe(1);
    expect(parsed.segments["Genesis 1:1"]).toBe("Au commencement");
    expect(parsed.segments["Genesis 1:3"]).toEqual(["Troisième"]);
  });

  it("derives actualLanguage and indexTitle from filename when absent", () => {
    const text = JSON.stringify({
      segments: { "Bava Metzia 79a:1": "Texte" },
    });
    const parsed = M.parseTranslationFile({ name: "Bava Metzia__fr.json", text });
    expect(parsed.indexTitle).toBe("Bava Metzia");
    expect(parsed.actualLanguage).toBe("fr");
    expect(parsed.versionTitle).toBe("Sefaria Translation Studio [fr]");
  });

  it("rejects invalid JSON and missing segments", () => {
    expect(() => M.parseTranslationFile({ name: "bad.json", text: "{" })).toThrow(/JSON illisible/);
    expect(() =>
      M.parseTranslationFile({ name: "empty.json", text: JSON.stringify({ indexTitle: "X" }) })
    ).toThrow(/segments/);
    expect(() =>
      M.parseTranslationFile({
        name: "none.json",
        text: JSON.stringify({ indexTitle: "X", segments: { "X 1:1": 5 } }),
      })
    ).toThrow(/Aucun segment/);
  });
});

describe("parseTranslationFile — Studio CSV export", () => {
  const csv = [
    "Index Title,Rashi on Genesis",
    "Version Title,Sefaria Translation Studio [fr]",
    "Language,en",
    "Version Source,https://github.com/user/sefaria-studio",
    "Version Notes,",
    'Rashi on Genesis 1:1:1,"Commentaire un, avec virgule"',
    "Rashi on Genesis 1:1:2,\"Commentaire deux avec \"\"guillemets\"\"\"",
    "Rashi on Genesis 1:1:3,\"Ligne une",
    "Ligne deux\"",
  ].join("\n");

  it("parses metadata rows, quoted fields, newlines and derives actualLanguage", () => {
    const parsed = M.parseTranslationFile({ name: "Rashi on Genesis [fr].csv", text: csv });
    expect(parsed.indexTitle).toBe("Rashi on Genesis");
    expect(parsed.versionTitle).toBe("Sefaria Translation Studio [fr]");
    expect(parsed.language).toBe("en");
    expect(parsed.actualLanguage).toBe("fr");
    expect(parsed.versionSource).toBe("https://github.com/user/sefaria-studio");
    expect(parsed.segmentCount).toBe(3);
    expect(parsed.segments["Rashi on Genesis 1:1:1"]).toBe("Commentaire un, avec virgule");
    expect(parsed.segments["Rashi on Genesis 1:1:2"]).toBe('Commentaire deux avec "guillemets"');
    expect(parsed.segments["Rashi on Genesis 1:1:3"]).toBe("Ligne une\nLigne deux");
  });

  it("derives actualLanguage from filename when title has no suffix", () => {
    const plain = [
      "Index Title,Genesis",
      "Version Title,Traduction locale",
      "Language,en",
      "Version Source,",
      "Version Notes,",
      "Genesis 1:1,Au commencement",
    ].join("\n");
    const parsed = M.parseTranslationFile({ name: "Genesis__fr.csv", text: plain });
    expect(parsed.actualLanguage).toBe("fr");
    expect(parsed.segments["Genesis 1:1"]).toBe("Au commencement");
  });
});

describe("createMatcher", () => {
  const files = [
    {
      id: "f1",
      indexTitle: "Bava Metzia",
      actualLanguage: "fr",
      enabled: true,
      segments: {
        "Bava Metzia 79a:1": ["Segment un"],
        "Bava Metzia 79a:2": "Segment deux",
        "Bava Metzia 79a": ["", "Deux par parent", "", "Quatre par parent"],
      },
    },
    {
      id: "f2",
      indexTitle: "Rashi on Genesis",
      actualLanguage: "fr",
      enabled: true,
      segments: {
        "Rashi on Genesis 1:1": ["Commentaire 1", "Commentaire 2", "Commentaire 3"],
      },
    },
    {
      id: "f3",
      indexTitle: "Genesis",
      actualLanguage: "fr",
      enabled: true,
      segments: {
        "Genesis 1:1:1": "Export CSV segment simple",
      },
    },
  ];

  it("matches string and single-element array segments", () => {
    const matcher = M.createMatcher(files);
    expect(matcher.lookup("Bava Metzia 79a:1")?.text).toBe("Segment un");
    expect(matcher.lookup("Bava Metzia 79a:2")?.text).toBe("Segment deux");
    expect(matcher.lookup("Bava Metzia 79a:1")?.file.id).toBe("f1");
  });

  it("maps commentary sub-refs onto arrays", () => {
    const matcher = M.createMatcher(files);
    expect(matcher.lookup("Rashi on Genesis 1:1:1")?.text).toBe("Commentaire 1");
    expect(matcher.lookup("Rashi on Genesis 1:1:2")?.text).toBe("Commentaire 2");
    expect(matcher.lookup("Rashi on Genesis 1:1:3")?.text).toBe("Commentaire 3");
    expect(matcher.lookup("Rashi on Genesis 1:1:4")).toBeNull();
  });

  it("maps parent section arrays through :N refs and skips empty entries", () => {
    const matcher = M.createMatcher(files);
    expect(matcher.lookup("Bava Metzia 79a:2")?.text).toBe("Segment deux");
    const parentOnly = M.createMatcher([
      {
        id: "f4",
        actualLanguage: "fr",
        enabled: true,
        segments: { "Bava Metzia 79a": ["Un", "", "Trois"] },
      },
    ]);
    expect(parentOnly.lookup("Bava Metzia 79a:1")?.text).toBe("Un");
    expect(parentOnly.lookup("Bava Metzia 79a:2")).toBeNull();
    expect(parentOnly.lookup("Bava Metzia 79a:3")?.text).toBe("Trois");
  });

  it("handles CSV single-segment :1 suffix and underscore normalization", () => {
    const matcher = M.createMatcher(files);
    expect(matcher.lookup("Genesis 1:1")?.text).toBe("Export CSV segment simple");
    expect(matcher.lookup("Bava_Metzia.79a.1")).toBeNull(); // dot form is not a Ref
    expect(matcher.lookup("Bava_Metzia 79a:1")?.text).toBe("Segment un");
  });

  it("matches zero-padded commentary refs from the with=Commentary panel", () => {
    const matcher = M.createMatcher([
      {
        id: "rif",
        actualLanguage: "fr",
        enabled: true,
        segments: { "Rif Bava Metzia 49a:2": ["Commentaire du Rif"] },
      },
      {
        id: "rashi-bm",
        actualLanguage: "fr",
        enabled: true,
        segments: { "Rashi on Bava Metzia 79a:7": ["Un", "Deux", "Trois"] },
      },
      {
        id: "ramban",
        actualLanguage: "fr",
        enabled: true,
        segments: { "Chiddushei Ramban on Bava Metzia 79a:1": "Ramban" },
      },
    ]);
    expect(M.normalizeRef("Rif Bava Metzia 49a:02")).toBe("Rif Bava Metzia 49a:2");
    expect(matcher.lookup("Rif Bava Metzia 49a:02")?.text).toBe("Commentaire du Rif");
    expect(matcher.lookup("Rashi on Bava Metzia 79a:7:01")?.text).toBe("Un");
    expect(matcher.lookup("Rashi on Bava Metzia 79a:7:02")?.text).toBe("Deux");
    expect(matcher.lookup("Rashi on Bava Metzia 79a:7:03")?.text).toBe("Trois");
    expect(matcher.lookup("Chiddushei Ramban on Bava Metzia 79a:01")?.text).toBe("Ramban");
    expect(matcher.lookup("Rashi on Bava Metzia 79a:7:04")).toBeNull();
  });

  it("filters by language and ignores disabled files", () => {
    const withDisabled = files.map((f) => (f.id === "f1" ? { ...f, enabled: false } : f));
    const matcher = M.createMatcher(withDisabled);
    expect(matcher.lookup("Bava Metzia 79a:1")).toBeNull();

    const frOnly = M.createMatcher([...files, { id: "f5", actualLanguage: "es", enabled: true, segments: { "Bava Metzia 79a:1": "Uno" } }], {
      language: "es",
    });
    expect(frOnly.lookup("Bava Metzia 79a:1")?.text).toBe("Uno");
  });
});

describe("analyzePage", () => {
  const refs = ["Bava Metzia 79a:1", "Bava Metzia 79a:2", "Bava Metzia 79a:3"];
  const baseFiles = [
    {
      id: "fr",
      indexTitle: "Bava Metzia",
      versionTitle: "Studio [fr]",
      actualLanguage: "fr",
      enabled: true,
      segments: { "Bava Metzia 79a:1": ["Un"], "Bava Metzia 79a:2": ["Deux"] },
    },
    {
      id: "es",
      indexTitle: "Bava Metzia",
      versionTitle: "Studio [es]",
      actualLanguage: "es",
      enabled: true,
      segments: {
        "Bava Metzia 79a:1": ["Uno"],
        "Bava Metzia 79a:2": ["Dos"],
        "Bava Metzia 79a:3": ["Tres"],
      },
    },
    {
      id: "off",
      indexTitle: "Bava Metzia",
      versionTitle: "Studio [de]",
      actualLanguage: "de",
      enabled: false,
      segments: { "Bava Metzia 79a:1": ["Eins"] },
    },
  ];

  it("prefers the requested language when it has matches", () => {
    const analysis = M.analyzePage(baseFiles, refs, "fr");
    expect(analysis.language).toBe("fr");
    expect(analysis.matchedRefs).toEqual(["Bava Metzia 79a:1", "Bava Metzia 79a:2"]);
    expect(analysis.totalRefs).toBe(3);
    const fileAnalyses = analysis.files as { file: { id: string }; matchCount: number }[];
    expect(fileAnalyses.find((f) => f.file.id === "fr")?.matchCount).toBe(2);
    expect(fileAnalyses.find((f) => f.file.id === "es")?.matchCount).toBe(3);
    expect(fileAnalyses.some((f) => f.file.id === "off")).toBe(false);
  });

  it("falls back to the language with the most matches", () => {
    const analysis = M.analyzePage(baseFiles, refs, "de");
    expect(analysis.language).toBe("es");
    expect(analysis.matchedRefs).toHaveLength(3);
  });

  it("returns no language when nothing matches the page", () => {
    const analysis = M.analyzePage(baseFiles, ["Genesis 1:1"], "fr");
    expect(analysis.language).toBeNull();
    expect(analysis.matchedRefs).toEqual([]);
    expect(analysis.totalRefs).toBe(1);
  });
});

describe("hashString", () => {
  it("is deterministic and changes with content", () => {
    expect(M.hashString("abc")).toBe(M.hashString("abc"));
    expect(M.hashString("abc")).not.toBe(M.hashString("abd"));
    expect(typeof M.hashString("")).toBe("string");
    expect(M.hashString(null)).toBe(M.hashString(""));
  });
});

describe("bundled sample files", () => {
  it("parses Bava Metzia sample", () => {
    const text = readFileSync(join(samplesDir, "bava-metzia-79a-fr.json"), "utf-8");
    const parsed = M.parseTranslationFile({ name: "bava-metzia-79a-fr.json", text });
    expect(parsed.indexTitle).toBe("Bava Metzia");
    expect(parsed.actualLanguage).toBe("fr");
    expect(parsed.segmentCount).toBeGreaterThanOrEqual(4);
    const matcher = M.createMatcher([{ ...parsed, id: "sample", enabled: true }]);
    expect(matcher.lookup("Bava Metzia 79a:1")?.text).toContain("Rabbi Shim'on");
  });

  it("parses Rashi sample", () => {
    const text = readFileSync(join(samplesDir, "rashi-on-genesis-1-1-fr.json"), "utf-8");
    const parsed = M.parseTranslationFile({ name: "rashi-on-genesis-1-1-fr.json", text });
    expect(parsed.indexTitle).toBe("Rashi on Genesis");
    const matcher = M.createMatcher([{ ...parsed, id: "sample", enabled: true }]);
    expect(matcher.lookup("Rashi on Genesis 1:1:2")?.text).toBeTruthy();
  });

  it("parses commentary samples for with=Commentary panels", () => {
    const rif = M.parseTranslationFile({
      name: "rif-bava-metzia-49a-2-fr.json",
      text: readFileSync(join(samplesDir, "rif-bava-metzia-49a-2-fr.json"), "utf-8"),
    });
    expect(rif.indexTitle).toBe("Rif Bava Metzia");
    expect(M.createMatcher([{ ...rif, id: "rif", enabled: true }]).lookup("Rif Bava Metzia 49a:02")?.text).toMatch(
      /loue un âne/
    );

    const rashi = M.parseTranslationFile({
      name: "rashi-on-bava-metzia-79a-7-fr.json",
      text: readFileSync(join(samplesDir, "rashi-on-bava-metzia-79a-7-fr.json"), "utf-8"),
    });
    expect(rashi.indexTitle).toBe("Rashi on Bava Metzia");
    const matcher = M.createMatcher([{ ...rashi, id: "rashi-bm", enabled: true }]);
    expect(matcher.lookup("Rashi on Bava Metzia 79a:7:01")?.text).toMatch(/carcasse/);
    expect(matcher.lookup("Rashi on Bava Metzia 79a:7:03")?.text).toMatch(/mishna/);
  });
});
