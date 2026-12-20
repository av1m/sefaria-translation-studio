import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const M = require("../lib/matching.js");
const F = require("../lib/folder-sync.js")(M);

const samplesDir = join(__dirname, "..", "samples");
const bavaText = readFileSync(join(samplesDir, "bava-metzia-79a-fr.json"), "utf-8");
const rashiText = readFileSync(join(samplesDir, "rashi-on-genesis-1-1-fr.json"), "utf-8");

describe("normalizeBaseUrl / listingUrl", () => {
  it("defaults empty input and adds the http scheme", () => {
    expect(F.normalizeBaseUrl("")).toBe("http://localhost:3000");
    expect(F.normalizeBaseUrl(null)).toBe("http://localhost:3000");
    expect(F.normalizeBaseUrl("localhost:3000")).toBe("http://localhost:3000");
    expect(F.normalizeBaseUrl("  http://127.0.0.1:3000/  ")).toBe("http://127.0.0.1:3000");
    expect(F.normalizeBaseUrl("http://localhost:3000/base/?x=1#y")).toBe(
      "http://localhost:3000/base"
    );
  });

  it("rejects invalid URLs and non-http schemes", () => {
    expect(() => F.normalizeBaseUrl("ftp://localhost:3000")).toThrow(/invalide/);
    expect(() => F.normalizeBaseUrl("http://")).toThrow(/invalide/);
  });

  it("builds the version-files listing URL", () => {
    expect(F.listingUrl("http://localhost:3000")).toBe(
      "http://localhost:3000/api/version-files"
    );
    expect(F.listingUrl("127.0.0.1:3001/")).toBe("http://127.0.0.1:3001/api/version-files");
  });
});

describe("isLocalStudioUrl", () => {
  it("accepts localhost, 127.0.0.1 and IPv6 loopback", () => {
    expect(F.isLocalStudioUrl("http://localhost:3000")).toBe(true);
    expect(F.isLocalStudioUrl("localhost:3001")).toBe(true);
    expect(F.isLocalStudioUrl("http://127.0.0.1:3000/")).toBe(true);
    expect(F.isLocalStudioUrl("http://[::1]:3000")).toBe(true);
  });

  it("rejects remote or malformed URLs", () => {
    expect(F.isLocalStudioUrl("http://example.com:3000")).toBe(false);
    expect(F.isLocalStudioUrl("http://192.168.1.20:3000")).toBe(false);
    expect(F.isLocalStudioUrl("ftp://localhost:3000")).toBe(false);
  });
});

describe("requestUrl", () => {
  it("builds the local Studio translation-request endpoint", () => {
    expect(F.requestUrl("")).toBe("http://localhost:3000/api/translate-request");
    expect(F.requestUrl("http://localhost:3000/")).toBe(
      "http://localhost:3000/api/translate-request"
    );
    expect(F.requestUrl("127.0.0.1:3100/base/")).toBe(
      "http://127.0.0.1:3100/base/api/translate-request"
    );
    expect(F.requestUrl("http://[::1]:3000")).toBe(
      "http://[::1]:3000/api/translate-request"
    );
  });

  it("rejects remote or malformed Studio URLs", () => {
    expect(() => F.requestUrl("http://example.com:3000")).toThrow(/locale requise/);
    expect(() => F.requestUrl("http://192.168.1.20:3000")).toThrow(/locale requise/);
    expect(() => F.requestUrl("ftp://localhost:3000")).toThrow(/invalide/);
  });
});

describe("request target language resolution", () => {
  it("normalizes supported codes and full names, including accents and case", () => {
    expect(F.targetLanguageCode("fr")).toBe("fr");
    expect(F.targetLanguageCode("French")).toBe("fr");
    expect(F.targetLanguageCode("français")).toBe("fr");
    expect(F.targetLanguageCode("ES")).toBe("es");
    expect(F.targetLanguageCode("spanish")).toBe("es");
    expect(F.targetLanguageCode("español")).toBe("es");
    expect(F.targetLanguageCode("Deutsch")).toBe("de");
    expect(F.targetLanguageCode("IT")).toBe("it");
    expect(F.targetLanguageCode("Português")).toBe("pt");
    expect(F.targetLanguageCode("pt-BR")).toBe("pt");
    expect(F.targetLanguageCode("english")).toBeNull();
    expect(F.targetLanguageCode("constructor")).toBeNull();
    expect(F.targetLanguageCode("")).toBeNull();
    expect(F.targetLanguageCode(null)).toBeNull();
  });

  it("normalizeTargetLanguage falls back to the supplied fallback or French", () => {
    expect(F.normalizeTargetLanguage("Spanish")).toBe("es");
    expect(F.normalizeTargetLanguage("en", "de")).toBe("de");
    expect(F.normalizeTargetLanguage(undefined)).toBe("fr");
    expect(F.normalizeTargetLanguage("xx", "it")).toBe("it");
  });

  it("resolveRequestLanguage prefers a supported preferred language, then page language, then fr", () => {
    expect(F.resolveRequestLanguage("spanish", "fr")).toBe("es");
    expect(F.resolveRequestLanguage("fr-FR", "de")).toBe("fr");
    expect(F.resolveRequestLanguage("en", "de")).toBe("de");
    expect(F.resolveRequestLanguage("", "pt")).toBe("pt");
    expect(F.resolveRequestLanguage("en", null)).toBe("fr");
    expect(F.resolveRequestLanguage(null, "english")).toBe("fr");
  });
});

describe("parseListing", () => {
  const payload = {
    directory: "/studio/data/versions",
    files: [
      { filename: "Bava Metzia__fr.json", content: bavaText, mtimeMs: 1, size: 10 },
      { filename: "broken.json", content: "{", mtimeMs: 1, size: 1 },
      { filename: "Rashi on Genesis__fr.json", content: rashiText, mtimeMs: 1, size: 10 },
      { filename: "ignored.txt", content: "nope" },
      null,
    ],
  };

  it("parses valid files, keeps metadata and reports invalid ones", () => {
    const listing = F.parseListing(payload);
    expect(listing.directory).toBe("/studio/data/versions");
    expect(listing.entries).toHaveLength(2);
    expect(listing.entries.map((entry: { filename: string }) => entry.filename)).toEqual([
      "Bava Metzia__fr.json",
      "Rashi on Genesis__fr.json",
    ]);
    expect(listing.filenames).toEqual([
      "Bava Metzia__fr.json",
      "broken.json",
      "Rashi on Genesis__fr.json",
    ]);
    expect(listing.failedFilenames).toEqual(["broken.json"]);
    expect(listing.errors).toHaveLength(1);
    expect(listing.errors[0]).toMatch(/^broken\.json : JSON illisible/);

    const bava = listing.entries[0];
    expect(bava.parsed.indexTitle).toBe("Bava Metzia");
    expect(bava.parsed.segmentCount).toBeGreaterThanOrEqual(4);
    expect(bava.contentHash).toBe(M.hashString(bavaText));
  });

  it("rejects malformed listings", () => {
    expect(() => F.parseListing(null)).toThrow(/invalide/);
    expect(() => F.parseListing({})).toThrow(/invalide/);
    expect(() => F.parseListing({ files: "nope" })).toThrow(/invalide/);
  });

  it("collapses duplicate index + language + version within one listing (last wins)", () => {
    const makeContent = (label: string) =>
      JSON.stringify({
        indexTitle: "Genesis",
        versionTitle: "Test [fr]",
        language: "en",
        actualLanguage: "fr",
        segments: { "Genesis 1:1": label },
      });
    const listing = F.parseListing({
      directory: "/x",
      files: [
        { filename: "a.json", content: makeContent("premier") },
        { filename: "b.json", content: makeContent("second") },
      ],
    });
    expect(listing.entries).toHaveLength(1);
    expect(listing.entries[0].filename).toBe("b.json");
    expect(listing.entries[0].parsed.segments["Genesis 1:1"]).toBe("second");
  });
});
