import { describe, expect, it, vi } from "vitest";
import {
  buildCommentaryItems,
  buildCommentarySelection,
  CommentaryCollection,
  fetchCommentaryCollection,
  loadLocalSegmentsForCommentaries,
  mergeFragmentAndCommentaryItems,
  parseCommentaryWorks,
  selectionRequestWorks,
} from "../commentary-client";
import { MAX_COMMENTARY_DEPTH, MAX_COMMENTARY_WORKS } from "../commentary-types";
import {
  distinctIndexTitles,
  findVersionSegmentClient,
  studioItemKey,
  type StudioItemState,
} from "../studio-items";
import type { CommentaryEvent } from "../commentary-types";
import type { SefariaVersion } from "../sefaria-client";

const root = "Genesis 1:1";
const rashi1 = "Rashi on Genesis 1:1:1";
const rashi2 = "Rashi on Genesis 1:1:2";
const ramban1 = "Ramban on Genesis 1:1:1";
const siftei = "Siftei Chakhamim on Rashi on Genesis 1:1:1";

function eventLink(
  fromRef: string,
  ref: string,
  indexTitle: string,
): CommentaryEvent {
  return {
    type: "link",
    fromRef,
    ref,
    anchorRefExpanded: [fromRef],
    linkType: "commentary",
    category: "Commentary",
    indexTitle,
  };
}

function eventCommentary(
  ref: string,
  indexTitle: string,
  he: unknown,
  en?: string,
): CommentaryEvent {
  return {
    type: "commentary",
    ref,
    indexTitle,
    versions: [
      { language: "he", text: he as string | string[], versionTitle: "Source", license: "PD" },
      ...(en ? [{ language: "en", text: en, versionTitle: "English" }] : []),
    ],
  };
}

function fragment(ref: string, indexTitle: string): StudioItemState {
  const primary: SefariaVersion = {
    versionTitle: "Source",
    language: "he",
    actualLanguage: "he",
    isPrimary: true,
    isSource: true,
    text: ref,
  };
  return {
    ref,
    indexTitle,
    kind: "fragment",
    level: 0,
    anchors: [],
    primary,
    helper: null,
    comments: [ref],
    helperComments: [],
    hasTargetTranslation: false,
    drafts: null,
    status: "idle",
  };
}

function collect(events: CommentaryEvent[]): CommentaryCollection {
  const collection = new CommentaryCollection();
  for (const event of events) collection.receive(event);
  return collection;
}

describe("buildCommentaryItems", () => {
  it("orders commentaries by fragment, nests children, flattens text and loads saved drafts", () => {
    const collection = collect([
      eventLink("Genesis 1:2", rashi2, "Rashi on Genesis"),
      eventLink(root, rashi1, "Rashi on Genesis"),
      eventLink(root, ramban1, "Ramban on Genesis"),
      eventLink(rashi1, siftei, "Siftei Chakhamim"),
      eventCommentary(rashi1, "Rashi on Genesis", ["רש\"י ", ["ראשון"]], "Rashi one"),
      eventCommentary(rashi2, "Rashi on Genesis", "רש\"י שני"),
      eventCommentary(ramban1, "Ramban on Genesis", [["רמב\"ן"]], "Ramban one"),
      eventCommentary(siftei, "Siftei Chakhamim", "שפתי", "Siftei one"),
    ]);

    const items = buildCommentaryItems(collection, {
      order: [root, "Genesis 1:2"],
      localSegmentsByIndex: {
        "Rashi on Genesis": {
          "Rashi on Genesis 1:1:1": ["Déjà sauvé"],
        },
      },
    });

    expect(items.map((item) => [item.ref, item.level, item.anchors, item.rootAnchorRef])).toEqual([
      [rashi1, 1, [root], root],
      [siftei, 2, [rashi1], root],
      [ramban1, 1, [root], root],
      [rashi2, 1, ["Genesis 1:2"], "Genesis 1:2"],
    ]);
    expect(items[0]).toMatchObject({
      indexTitle: "Rashi on Genesis",
      kind: "commentary",
      comments: ["רש\"י ", "ראשון"],
      helperComments: ["Rashi one"],
      drafts: ["Déjà sauvé"],
      status: "saved",
      primary: { actualLanguage: "he", isPrimary: true, isSource: true },
    });
    expect(items[0].helper).toMatchObject({ actualLanguage: "en", text: "Rashi one" });
    expect(items[2].comments).toEqual(["רמב\"ן"]);
    expect(items[3].drafts).toBeNull();
    expect(items[3].status).toBe("idle");
  });

  it("matches outline sections to their leaf anchors in display order", () => {
    const collection = collect([
      eventLink("Genesis 2:1", ramban1, "Ramban on Genesis"),
      eventLink("Genesis 1:1", rashi1, "Rashi on Genesis"),
      eventCommentary(ramban1, "Ramban on Genesis", "רמב\"ן"),
      eventCommentary(rashi1, "Rashi on Genesis", "רש\"י"),
    ]);
    const items = buildCommentaryItems(collection, {
      order: ["Genesis 1", "Genesis 2"],
    });
    expect(items.map((item) => [item.ref, item.rootAnchorRef])).toEqual([
      [rashi1, "Genesis 1"],
      [ramban1, "Genesis 2"],
    ]);
  });

  it("deduplicates a commentary reachable from multiple anchors and keeps all anchors", () => {
    const collection = collect([
      eventLink(root, rashi1, "Rashi on Genesis"),
      eventLink("Genesis 1:2", rashi1, "Rashi on Genesis"),
      eventCommentary(rashi1, "Rashi on Genesis", "רש\"י"),
    ]);
    const items = buildCommentaryItems(collection, {
      order: [root, "Genesis 1:2"],
    });
    expect(items).toHaveLength(1);
    expect(items[0].anchors).toEqual([root, "Genesis 1:2"]);
  });
});

describe("mergeFragmentAndCommentaryItems", () => {
  it("places each commentary thread after its fragment and keeps leftovers", () => {
    const fragments = [
      fragment(root, "Genesis"),
      fragment("Genesis 1:2", "Genesis"),
    ];
    const collection = collect([
      eventLink(root, rashi1, "Rashi on Genesis"),
      eventLink(rashi1, siftei, "Siftei Chakhamim"),
      eventLink("Outside 1:1", ramban1, "Ramban"),
      eventCommentary(rashi1, "Rashi on Genesis", "רש\"י"),
      eventCommentary(siftei, "Siftei Chakhamim", "שפתי"),
      eventCommentary(ramban1, "Ramban", "רמב\"ן"),
    ]);
    const commentaries = buildCommentaryItems(collection, {
      order: [root, "Genesis 1:2"],
    });
    const merged = mergeFragmentAndCommentaryItems(fragments, commentaries);
    expect(merged.map((item) => `${item.kind}:${item.ref}`)).toEqual([
      `fragment:${root}`,
      `commentary:${rashi1}`,
      `commentary:${siftei}`,
      `fragment:Genesis 1:2`,
      `commentary:${ramban1}`,
    ]);
  });
});

describe("commentary selection", () => {
  it("parses, trims and deduplicates works and clamps depth", () => {
    expect(parseCommentaryWorks(" Rashi, rashi , , Ramban ")).toEqual(["Rashi", "Ramban"]);
    const many = Array.from({ length: MAX_COMMENTARY_WORKS + 5 }, (_, i) => `Work ${i}`);
    expect(parseCommentaryWorks(many.join(","))).toHaveLength(MAX_COMMENTARY_WORKS);

    const selection = buildCommentarySelection(true, 99, "Rashi, Ramban");
    expect(selection).toEqual({
      includeCommentaries: true,
      maxDepth: MAX_COMMENTARY_DEPTH,
      works: ["Rashi", "Ramban"],
    });
    expect(selectionRequestWorks(selection)).toEqual(["Rashi", "Ramban"]);
    expect(buildCommentarySelection(false, 0, "")).toEqual({
      includeCommentaries: false,
      maxDepth: 1,
      works: [],
    });
  });
});

describe("loadLocalSegmentsForCommentaries", () => {
  it("fetches each missing commentary Index once and preserves existing case-insensitive entries", async () => {
    const collection = collect([
      eventLink(root, rashi1, "Rashi on Genesis"),
      eventLink(root, rashi2, "Rashi on Genesis"),
      eventLink(root, ramban1, "Ramban on Genesis"),
      eventCommentary(rashi1, "Rashi on Genesis", "א"),
      eventCommentary(rashi2, "Rashi on Genesis", "ב"),
      eventCommentary(ramban1, "Ramban on Genesis", "ג"),
    ]);
    const fetchSegments = vi.fn(
      async (title: string): Promise<Record<string, string | string[]>> =>
        title === "Ramban on Genesis" ? { [ramban1]: "saved" } : {},
    );
    const result = await loadLocalSegmentsForCommentaries(
      collection,
      fetchSegments,
      { "rashi on genesis": { [rashi1]: "existing" } },
    );
    expect(fetchSegments).toHaveBeenCalledTimes(1);
    expect(fetchSegments).toHaveBeenCalledWith("Ramban on Genesis");
    expect(result["rashi on genesis"]).toEqual({ [rashi1]: "existing" });
    expect(result["Ramban on Genesis"]).toEqual({ [ramban1]: "saved" });
  });
});

describe("studio item helpers", () => {
  it("finds normalized Version segments and distinct Index titles", () => {
    expect(
      findVersionSegmentClient({ "Rashi on Genesis 1:1": "x" }, "Rashi on Genesis 1:01"),
    ).toBe("x");
    expect(
      findVersionSegmentClient(
        { "Bava Metzia 79a.2": "draft", "Rashi on Genesis 1:1": "saved" },
        "Bava Metzia 79a:2",
      ),
    ).toBe("draft");
    expect(
      distinctIndexTitles([
        { ref: "Genesis 1:1" },
        { ref: "Genesis 1:2" },
        { ref: "Rashi on Genesis 1:1", indexTitle: "Rashi on Genesis" },
        { ref: "Rashi on Genesis 1:1:1", indexTitle: "rashi on genesis" },
      ]),
    ).toEqual(["Genesis", "Rashi on Genesis"]);
    expect(
      studioItemKey({
        ref: "Bava Metzia 79a.2",
        indexTitle: "Bava Metzia",
      }),
    ).toBe(
      studioItemKey({
        ref: "Bava Metzia 79a:2",
        indexTitle: " bava metzia ",
      }),
    );
    expect(
      studioItemKey({ ref: "Genesis 1:1", indexTitle: "Genesis" }),
    ).not.toBe(
      studioItemKey({ ref: "Genesis 1:1", indexTitle: "Rashi on Genesis" }),
    );
  });
});

describe("fetchCommentaryCollection", () => {
  it("streams NDJSON, sends selected depth/work filters and reports progress", async () => {
    const encoder = new TextEncoder();
    const events: CommentaryEvent[] = [
      eventLink(root, rashi1, "Rashi on Genesis"),
      eventCommentary(rashi1, "Rashi on Genesis", "רש\"י"),
      { type: "progress", processed: 1, queued: 0, completedRoot: root },
      { type: "done", complete: true, commentaryCount: 1, linkCount: 1, warningCount: 0 },
    ];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body).toEqual({ refs: [root], maxDepth: 2, works: ["Rashi"] });
      const stream = new ReadableStream({
        start(controller) {
          const text = events.map((event) => `${JSON.stringify(event)}\n`).join("");
          controller.enqueue(encoder.encode(text));
          controller.close();
        },
      });
      return new Response(stream, {
        headers: { "Content-Type": "application/x-ndjson" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const onProgress = vi.fn();
    try {
      const result = await fetchCommentaryCollection({
        refs: [root],
        maxDepth: 2,
        works: ["Rashi"],
        onProgress,
      });
      expect(result.error).toBeNull();
      expect(result.aborted).toBe(false);
      expect(result.collection.commentaries.size).toBe(1);
      expect(result.collection.completion).toMatchObject({ complete: true });
      expect(onProgress).toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("returns partial results when aborted", async () => {
    const controller = new AbortController();
    const encoder = new TextEncoder();
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const stream = new ReadableStream({
        start(streamController) {
          streamController.enqueue(
            encoder.encode(`${JSON.stringify(eventLink(root, rashi1, "Rashi on Genesis"))}\n`),
          );
          init?.signal?.addEventListener("abort", () => {
            streamController.error(init.signal?.reason);
          });
        },
      });
      return new Response(stream, {
        headers: { "Content-Type": "application/x-ndjson" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const pending = fetchCommentaryCollection({
        refs: [root],
        maxDepth: 1,
        signal: controller.signal,
        onProgress: () => controller.abort(),
      });
      const result = await pending;
      expect(result.aborted).toBe(true);
      expect(result.error).toBeNull();
      expect(result.collection.links).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
