import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "../../app/api/commentaries/route";
import type { CommentaryEvent } from "../sefaria-commentaries";

const base = "Genesis 1:1";
const rashi = "Rashi on Genesis 1:1:1";
const rashi2 = "Rashi on Genesis 1:1:2";
const siftei = "Siftei Chakhamim, Genesis 1:1:1";

function request(body: unknown, signal?: AbortSignal): Request {
  return new Request("http://localhost/api/commentaries", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal,
    body: JSON.stringify(body),
  });
}

async function readEvents(response: Response): Promise<CommentaryEvent[]> {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("application/x-ndjson");
  return (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
}

function link(anchorRef: string, sourceRef: string, indexTitle: string, he: unknown = "מקור") {
  return {
    type: "commentary",
    category: "Commentary",
    anchorRef,
    anchorRefExpanded: [anchorRef],
    sourceRef,
    index_title: indexTitle,
    he,
    heVersionTitle: "Source edition",
    heLicense: "Public Domain",
  };
}

function mockSefaria(
  respond: (endpoint: string, ref: string, url: URL, signal?: AbortSignal | null) => Response | Promise<Response>,
) {
  const mock = vi.fn(async (input: string, init: RequestInit) => {
    const url = new URL(input);
    expect(url.origin).toBe("https://www.sefaria.org");
    expect(init.method).toBe("GET");
    expect(init.redirect).toBe("error");
    const [, api, ...parts] = url.pathname.split("/");
    expect(api).toBe("api");
    const ref = decodeURIComponent(parts.pop()!);
    return respond(parts.join("/"), ref, url, init.signal);
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/commentaries", () => {
  it("rejects invalid, empty and path-like inputs before contacting Sefaria", async () => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    for (const body of [
      null,
      { refs: [] },
      { refs: [42] },
      { refs: [base], includeNested: "true" },
      { refs: ["../links/Genesis"] },
      { refs: ["%2e%2e%2f"] },
      { refs: ["\uD800"] },
    ]) {
      expect((await POST(request(body))).status).toBe(400);
    }
    expect(upstream).not.toHaveBeenCalled();
  });

  it("splits a timed-out chapter into its anchors, preserves the original edges, and fetches missing source text", async () => {
    const linked = link(base, rashi, "Rashi on Genesis");
    const secondary = { ...link("Genesis 1:2", rashi, "Rashi on Genesis"), category: "Midrash", he: undefined };
    const missing = link("Genesis 1:2", rashi2, "Rashi on Genesis", []);
    const upstream = mockSefaria((endpoint, ref, url) => {
      if (endpoint === "v3/texts" && ref === "Genesis 1") return Response.json({ isDependant: false });
      if (endpoint === "v3/texts" && ref === rashi2) {
        expect(url.searchParams.get("version")).toBe("source");
        return Response.json({ versions: [{ actualLanguage: "he", text: [["השני"]] }] });
      }
      expect(endpoint).toBe("links");
      if (ref === "Genesis 1") {
        if (url.searchParams.get("with_text") === "1") return new Response("timeout", { status: 504 });
        return Response.json([{ ...linked, he: undefined }, secondary, missing, { ...missing, type: "quotation" }]);
      }
      if (ref === base) {
        return Response.json([
          { ...linked, he: "<b>מקור</b>" },
          link(base, "Outside original chapter", "Outside"),
        ]);
      }
      expect(ref).toBe("Genesis 1:2");
      return new Response("timeout", { status: 504 });
    });
    const events = await readEvents(await POST(request({
      refs: ["Genesis_1", "Genesis 1"],
      includeNested: false,
    })));
    expect(events[0]).toEqual({ type: "progress", processed: 0, queued: 1 });
    expect(events.filter((event) => event.type === "link")).toMatchObject([
      { fromRef: base, ref: rashi, anchorRefExpanded: [base], linkType: "commentary" },
      { fromRef: "Genesis 1:2", ref: rashi, category: "Midrash" },
      { fromRef: "Genesis 1:2", ref: rashi2 },
    ]);
    expect(events.filter((event) => event.type === "commentary")).toEqual([
      {
        type: "commentary",
        ref: rashi,
        indexTitle: "Rashi on Genesis",
        versions: [{ language: "he", text: "<b>מקור</b>", versionTitle: "Source edition", license: "Public Domain" }],
      },
      { type: "commentary", ref: rashi2, indexTitle: "Rashi on Genesis", versions: [{ language: "he", text: [["השני"]] }] },
    ]);
    expect(events.at(-2)).toMatchObject({ completedRoot: "Genesis 1", queued: 0 });
    expect(events.at(-1)).toEqual({ type: "done", complete: true, commentaryCount: 2, linkCount: 3, warningCount: 0 });
    expect(upstream).toHaveBeenCalledTimes(6);
  });

  it("retains nested links, bounds grouped discovery to known siblings and drops backlinks", async () => {
    const upstream = mockSefaria((endpoint, ref) => {
      if (endpoint === "v3/texts") {
        expect(ref).toBe(base);
        return Response.json({ isDependant: false });
      }
      if (endpoint === "v2/raw/index") {
        const title = ref === "Rashi on Genesis" ? "Genesis" : "Rashi on Genesis";
        return Response.json({ base_text_titles: [title] });
      }
      if (ref === base) return Response.json([
        link(base, rashi, "Rashi on Genesis"),
        link(base, rashi2, "Rashi on Genesis"),
      ]);
      if (ref === "Rashi on Genesis 1:1") return Response.json([
        link(rashi, base, "Genesis"),
        link(rashi, siftei, "Siftei Chakhamim"),
        link(rashi2, siftei, "Siftei Chakhamim"),
        link("Rashi on Genesis 1:1:3", "Irrelevant sibling", "Irrelevant"),
      ]);
      expect(ref).toBe(siftei);
      return Response.json([link(siftei, rashi, "Rashi on Genesis")]);
    });
    const events = await readEvents(await POST(request({ refs: [base] })));
    expect(events.filter((event) => event.type === "commentary").map(({ ref }) => ref)).toEqual([rashi, rashi2, siftei]);
    expect(events.filter((event) => event.type === "link").map(({ fromRef, ref }) => [fromRef, ref])).toEqual([
      [base, rashi],
      [base, rashi2],
      [rashi, siftei],
      [rashi2, siftei],
    ]);
    expect(events.at(-2)).toMatchObject({ completedRoot: base, processed: 4 });
    expect(events.at(-1)).toMatchObject({ type: "done", complete: true, commentaryCount: 3, linkCount: 4 });
    expect(upstream).toHaveBeenCalledTimes(8);
  });

  it("retains links that Sefaria omits from the embedded-text response", async () => {
    const upstream = mockSefaria((endpoint, ref, url) => {
      expect(ref).toBe(base);
      if (endpoint === "v3/texts") return Response.json({ isDependant: false });
      if (url.searchParams.get("with_text") === "1") return Response.json([]);
      return Response.json([link(base, rashi, "Rashi on Genesis", [])]);
    });
    const events = await readEvents(await POST(request({ refs: [base], includeNested: false })));
    expect(events).toContainEqual(expect.objectContaining({ type: "link", fromRef: base, ref: rashi }));
    expect(events).toContainEqual(expect.objectContaining({ type: "warning", ref: rashi, operation: "text" }));
    expect(events.at(-1)).toMatchObject({ type: "done", complete: false, linkCount: 1, commentaryCount: 0 });
    expect(upstream).toHaveBeenCalledTimes(3);
  });

  it("checks root dependency once for each verified index in a multi-section export", async () => {
    const requests: string[] = [];
    const rashiIndex = "Rashi on Genesis";
    mockSefaria((endpoint, ref) => {
      requests.push(`${endpoint}/${ref}`);
      if (endpoint === "v3/texts") {
        const isDependant = ref.startsWith(rashiIndex);
        return Response.json({ indexTitle: isDependant ? rashiIndex : "Genesis", isDependant });
      }
      if (endpoint === "v2/raw/index") return Response.json({ base_text_titles: ["Genesis"] });
      if (ref.startsWith(rashiIndex)) return Response.json([link(`${ref}:10:1`, "Genesis 1:10", "Genesis")]);
      return Response.json([]);
    });
    const events = await readEvents(await POST(request({
      refs: ["Genesis 1", "Genesis 2", `${rashiIndex} 1`, `${rashiIndex} 2`],
      includeNested: false,
    })));
    expect(requests.filter((entry) => entry.startsWith("v3/texts"))).toEqual([
      "v3/texts/Genesis 1",
      `v3/texts/${rashiIndex} 1`,
    ]);
    expect(requests.filter((entry) => entry.startsWith("v2/raw/index"))).toEqual([`v2/raw/index/${rashiIndex}`]);
    expect(events.at(-1)).toMatchObject({ type: "done", complete: true, linkCount: 0 });
  });

  it("honors Retry-After and retains successful roots after an upstream failure", async () => {
    const retryTimes: number[] = [];
    mockSefaria((endpoint, ref) => {
      if (endpoint === "v3/texts") return Response.json({ isDependant: false });
      if (ref === base) return new Response(null, { status: 404 });
      expect(ref).toBe("Genesis 1:2");
      retryTimes.push(Date.now());
      if (retryTimes.length === 1) {
        return new Response(null, { status: 429, headers: { "Retry-After": "1" } });
      }
      return Response.json([link(ref, rashi, "Rashi on Genesis")]);
    });
    const events = await readEvents(await POST(request({
      refs: [base, "Genesis 1:2"],
      includeNested: false,
    })));
    expect(retryTimes[1] - retryTimes[0]).toBeGreaterThanOrEqual(950);
    expect(events).toContainEqual({ type: "warning", ref: base, operation: "links", message: "Sefaria returned HTTP 404." });
    expect(events.at(-2)).toMatchObject({ completedRoot: "Genesis 1:2" });
    expect(events.at(-1)).toMatchObject({ type: "done", complete: false, commentaryCount: 1, warningCount: 1 });
  });

  it("validates maxDepth and works filters and applies them during collection", async () => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    for (const body of [
      { refs: [base], maxDepth: 0 },
      { refs: [base], maxDepth: 9 },
      { refs: [base], maxDepth: 1.5 },
      { refs: [base], maxDepth: "2" },
      { refs: [base], works: [] },
      { refs: [base], works: [42] },
      { refs: [base], works: [" "] },
      { refs: [base], works: ["bad\u0000work"] },
      { refs: [base], works: Array.from({ length: 51 }, (_, i) => `Work ${i}`) },
    ]) {
      expect((await POST(request(body))).status).toBe(400);
    }
    expect(upstream).not.toHaveBeenCalled();

    const visited: string[] = [];
    mockSefaria((endpoint, ref) => {
      visited.push(`${endpoint}:${ref}`);
      if (endpoint === "v3/texts") return Response.json({ isDependant: false });
      if (endpoint === "v2/raw/index") return Response.json({ base_text_titles: ["Genesis"] });
      if (ref === base) {
        return Response.json([
          link(base, rashi, "Rashi on Genesis"),
          { ...link(base, siftei, "Ramban on Genesis"), sourceRef: "Ramban on Genesis 1:1:1", index_title: "Ramban on Genesis" },
        ]);
      }
      if (ref === rashi) return Response.json([link(rashi, siftei, "Siftei Chakhamim")]);
      return Response.json([]);
    });
    const events = await readEvents(await POST(request({
      refs: [base],
      maxDepth: 1,
      works: ["Rashi", "Ramban"],
    })));
    expect(events.filter((event) => event.type === "commentary").map(({ ref }) => ref)).toEqual([
      rashi,
      "Ramban on Genesis 1:1:1",
    ]);
    expect(visited.some((entry) => entry.includes(rashi))).toBe(false);

    const nestedEvents = await readEvents(await POST(request({
      refs: [base],
      maxDepth: 2,
      works: ["Rashi", "Siftei"],
    })));
    expect(nestedEvents.filter((event) => event.type === "commentary").map(({ ref }) => ref)).toEqual([
      rashi,
      siftei,
    ]);
  });

  it("caps concurrent exports and aborts in-flight lookups when a reader cancels", async () => {
    let startFetch!: () => void;
    const started = new Promise<void>((resolve) => { startFetch = resolve; });
    const abortSignals: AbortSignal[] = [];
    mockSefaria((_endpoint, _ref, _url, signal) => {
      expect(signal).toBeDefined();
      abortSignals.push(signal!);
      startFetch();
      return new Promise((_resolve, reject) => {
        signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
      });
    });
    const responses = await Promise.all([base, "Genesis 1:2", "Genesis 1:3"].map((ref) => POST(request({ refs: [ref] }))));
    const busy = await POST(request({ refs: ["Genesis 1:4"] }));
    expect(busy.status).toBe(429);
    expect(busy.headers.has("retry-after")).toBe(true);
    const reader = responses[0].body!.getReader();
    await reader.read();
    const pending = reader.read();
    await started;
    await reader.cancel();
    expect(await pending).toMatchObject({ done: true });
    expect(abortSignals[0].aborted).toBe(true);
    const replacement = await POST(request({ refs: ["Genesis 1:4"] }));
    expect(replacement.status).toBe(200);
    await Promise.all([...responses.slice(1), replacement].map((response) => response.body!.cancel()));
  });
});
