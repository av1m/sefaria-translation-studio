import { describe, it, expect } from "vitest";
import { chapterRef, parseRef, refToSefariaUrl } from "../parse-ref";

describe("parseRef", () => {
  it("parses sefaria.org URL with query params (Talmud)", () => {
    const result = parseRef(
      "https://www.sefaria.org/Berakhot.3a.5?lang=he&with=all"
    );
    expect(result).toEqual({
      ref: "Berakhot 3a:5",
      indexTitle: "Berakhot",
    });
  });

  it("parses sefaria.org.il URL with underscores", () => {
    const result = parseRef(
      "https://www.sefaria.org.il/Mishnah_Peah.8.1?lang=he"
    );
    expect(result).toEqual({
      ref: "Mishnah Peah 8:1",
      indexTitle: "Mishnah Peah",
    });
  });

  it("accepts raw Ref string", () => {
    const result = parseRef("Rashi on Genesis 1:1");
    expect(result).toEqual({
      ref: "Rashi on Genesis 1:1",
      indexTitle: "Rashi on Genesis",
    });
  });

  it("parses commentary URL with underscores", () => {
    const result = parseRef(
      "https://www.sefaria.org/Rashi_on_Genesis.1.1"
    );
    expect(result).toEqual({
      ref: "Rashi on Genesis 1:1",
      indexTitle: "Rashi on Genesis",
    });
  });

  it("handles trailing slash", () => {
    const result = parseRef(
      "https://www.sefaria.org/Berakhot.3a.5/"
    );
    expect(result).toEqual({
      ref: "Berakhot 3a:5",
      indexTitle: "Berakhot",
    });
  });

  it("handles fragment", () => {
    const result = parseRef(
      "https://www.sefaria.org/Berakhot.3a.5#hash"
    );
    expect(result).toEqual({
      ref: "Berakhot 3a:5",
      indexTitle: "Berakhot",
    });
  });

  it("handles URL-encoded characters", () => {
    const result = parseRef(
      "https://www.sefaria.org/Mishnah%20Peah.8.1"
    );
    expect(result).toEqual({
      ref: "Mishnah Peah 8:1",
      indexTitle: "Mishnah Peah",
    });
  });

  it("trims whitespace from raw Ref", () => {
    const result = parseRef("  Berakhot 3a:5  ");
    expect(result).toEqual({
      ref: "Berakhot 3a:5",
      indexTitle: "Berakhot",
    });
  });

  it("handles Talmud daf ref from URL", () => {
    const result = parseRef(
      "https://www.sefaria.org/Berakhot.2a"
    );
    expect(result).toEqual({
      ref: "Berakhot 2a",
      indexTitle: "Berakhot",
    });
  });

  it("parses dotted ranges and preserves punctuation in a Ref title", () => {
    expect(parseRef("R. Bahya on Genesis.1.1-1.3")).toEqual({
      ref: "R. Bahya on Genesis 1:1-1:3",
      indexTitle: "R. Bahya on Genesis",
    });
  });
});

describe("chapterRef", () => {
  it.each([
    ["Genesis 10:2", "Genesis 10"],
    ["https://www.sefaria.org/Bava_Metzia.79a.02?lang=bi", "Bava Metzia 79a"],
    ["Meiri_on_Bava_Metzia.79a.2.1", "Meiri on Bava Metzia 79a"],
    ["Genesis 1", "Genesis 1"],
    ["Genesis 1:2-5", "Genesis 1"],
    ["R. Bahya on Genesis.1.1-1.3", "R. Bahya on Genesis 1"],
    ["Genesis 1-3", null],
    ["Bava Metzia 79a:2-79b:1", null],
    ["Genesis", null],
    ["https://www.sefaria.org/Genesis.%ZZ", null],
  ])("groups %s under %s", (ref, expected) => {
    expect(chapterRef(ref)).toBe(expected);
  });
});

describe("refToSefariaUrl", () => {
  it("builds segment URLs from canonical refs", () => {
    expect(refToSefariaUrl("Berakhot 3a:5")).toBe(
      "https://www.sefaria.org/Berakhot.3a.5",
    );
    expect(refToSefariaUrl("Rashi on Genesis 1:1")).toBe(
      "https://www.sefaria.org/Rashi_on_Genesis.1.1",
    );
    expect(refToSefariaUrl("Mishnah Peah 8:1")).toBe(
      "https://www.sefaria.org/Mishnah_Peah.8.1",
    );
  });

  it("adds lang query when provided", () => {
    expect(refToSefariaUrl("Genesis 1:1", "he")).toBe(
      "https://www.sefaria.org/Genesis.1.1?lang=he",
    );
  });
});
