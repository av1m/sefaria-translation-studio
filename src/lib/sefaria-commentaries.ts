import { setTimeout as delay } from "node:timers/promises";
import {
  MAX_COMMENTARY_DEPTH,
  type CommentaryEvent,
} from "./commentary-types";
import { parseRef } from "./parse-ref";

export type { CommentaryEvent } from "./commentary-types";

type Text = string | Text[];
type EditionField = string | (string | null)[];

interface Version {
  language: string;
  text: Text;
  versionTitle?: EditionField;
  license?: EditionField;
}

interface LinkedRef {
  fromRef: string;
  ref: string;
  anchorRefExpanded: string[];
  linkType: "commentary";
  category: string;
  indexTitle: string;
}

export const MAX_ROOTS = 2_000;
const MAX_LOOKUPS = 35_000;
const MAX_COMMENTARIES = 40_000;
const MAX_LINKS = 100_000;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 22_000;
const START_INTERVAL_MS = 300;
const MAX_RETRY_WAIT_MS = 20_000;
const ANCHOR_BATCH_SIZE = 2;
const SEFARIA_ORIGIN = "https://www.sefaria.org";

// All collectors in a server process share start pacing and Sefaria's cooldown.
let nextStart = 0;
let blockedUntil = 0;

class UpstreamError extends Error {
  constructor(
    message: string,
    readonly stop = false,
  ) {
    super(message);
  }
}

export class JsonSizeError extends Error {}

export async function readBoundedJson(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<unknown> {
  if (!body) throw new Error("Missing JSON body");
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new JsonSizeError("JSON response exceeded its size limit");
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return JSON.parse(chunks.join(""));
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function normalizeCommentaryRef(value: unknown): string | undefined {
  if (
    typeof value !== "string" ||
    value.length > 300 ||
    /[/\\%?#]|\p{Cc}|\p{Cs}/u.test(value)
  ) return;
  const ref = value.normalize("NFC").replace(/[\s_]+/g, " ").trim();
  if (ref && ref !== "." && ref !== "..") return ref;
}

function refKey(ref: string): string {
  return ref.toLowerCase();
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
}

function string(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function isText(value: unknown, depth = 0): value is Text {
  return typeof value === "string" ||
    (depth < 8 && Array.isArray(value) && value.every((part) => isText(part, depth + 1)));
}

function hasText(value: Text): boolean {
  return typeof value === "string" ? Boolean(value.trim()) : value.some(hasText);
}

function editionField(value: unknown): EditionField | undefined {
  if (Array.isArray(value) && value.every((entry) => entry === null || typeof entry === "string")) {
    return value;
  }
  return string(value);
}

function version(language: unknown, text: unknown, title: unknown, license: unknown): Version[] {
  if (typeof language !== "string" || !isText(text) || !hasText(text)) return [];
  return [{ language, text, versionTitle: editionField(title), license: editionField(license) }];
}

function retryDelay(header: string | null, attempt: number): number {
  if (header && /^\d+$/.test(header)) return Number(header) * 1000;
  const timestamp = header ? Date.parse(header) : NaN;
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : 1000 * 2 ** attempt;
}

async function waitForStart(signal: AbortSignal) {
  for (;;) {
    signal.throwIfAborted();
    const now = Date.now();
    if (blockedUntil - now > MAX_RETRY_WAIT_MS) {
      throw new UpstreamError("Sefaria requested a longer pause. Try again later.", true);
    }
    const wait = Math.max(blockedUntil, nextStart) - now;
    if (wait <= 0) {
      nextStart = now + START_INTERVAL_MS;
      return;
    }
    await delay(wait, undefined, { signal });
  }
}

function createReader(signal: AbortSignal) {
  let lookups = 0;
  return async (
    endpoint: "links" | "v3/texts" | "v2/raw/index",
    ref: string,
    query = "",
  ): Promise<unknown> => {
    const url = `${SEFARIA_ORIGIN}/api/${endpoint}/${encodeURIComponent(ref)}${query}`;
    for (let attempt = 0; ; attempt++) {
      await waitForStart(signal);
      if (lookups >= MAX_LOOKUPS) {
        throw new UpstreamError("Sefaria lookup limit reached.", true);
      }
      lookups++;
      const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]);
      try {
        const response = await fetch(url, {
          method: "GET",
          redirect: "error",
          cache: "no-store",
          signal: fetchSignal,
        });
        if (!response.ok) {
          void response.body?.cancel().catch(() => {});
          const retryAfter = response.headers.get("retry-after");
          if (response.status === 429 || (response.status === 503 && retryAfter !== null)) {
            blockedUntil = Math.max(blockedUntil, Date.now() + retryDelay(retryAfter, attempt));
            if (attempt < 2) continue;
            throw new UpstreamError(`Sefaria returned HTTP ${response.status} after retries.`, true);
          }
          throw new UpstreamError(`Sefaria returned HTTP ${response.status}.`);
        }
        return await readBoundedJson(response.body, MAX_RESPONSE_BYTES);
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof UpstreamError) throw error;
        if (error instanceof JsonSizeError || fetchSignal.aborted) {
          throw new UpstreamError("Sefaria response was too large or timed out.");
        }
        throw new UpstreamError("Sefaria did not return a readable response.");
      }
    }
  };
}

interface ResultLink {
  link: LinkedRef;
  versions: Version[];
  checkedEmbeddedText?: boolean;
}

function parseLinks(value: unknown): ResultLink[] {
  if (!Array.isArray(value)) throw new UpstreamError("Sefaria did not return a link list.");
  return value.flatMap((item) => {
    const raw = record(item);
    if (raw?.type !== "commentary") return [];
    const ref = normalizeCommentaryRef(raw.sourceRef) ?? normalizeCommentaryRef(raw.ref);
    const fromRef = normalizeCommentaryRef(raw.anchorRef);
    if (!ref || !fromRef || refKey(ref) === refKey(fromRef)) return [];
    const anchorRefExpanded = Array.isArray(raw.anchorRefExpanded)
      ? raw.anchorRefExpanded.flatMap((expanded) => normalizeCommentaryRef(expanded) ?? [])
      : [];
    return [{
      link: {
        ref,
        fromRef,
        anchorRefExpanded,
        linkType: "commentary",
        category: string(raw.category) ?? "",
        indexTitle: normalizeCommentaryRef(raw.index_title) ?? "",
      },
      versions: [
        ...version("he", raw.he, raw.heVersionTitle, raw.heLicense),
        ...version("en", raw.text, raw.versionTitle, raw.license),
      ],
    }];
  });
}

function edgeKey({ fromRef, ref }: LinkedRef): string {
  // The public links API returns the same link from both ends.
  return [refKey(fromRef), refKey(ref)].sort().join("\0");
}

type ReadSefaria = ReturnType<typeof createReader>;

async function* linkedCommentary(
  read: ReadSefaria,
  ref: string,
  accept: (link: LinkedRef) => boolean,
  downloaded: Set<string>,
): AsyncGenerator<ResultLink> {
  // Sefaria omits links with no available edition when with_text=1.
  // Discover the complete link set first, then attach text to those edges.
  const links = parseLinks(await read("links", ref, "?with_text=0")).filter(({ link }) => accept(link));
  if (!links.length) return;
  const needsText = ({ link }: ResultLink) => !downloaded.has(refKey(link.ref));

  const byAnchor = new Map<string, ResultLink[]>();
  for (const item of links) {
    const candidates = byAnchor.get(item.link.fromRef) ?? [];
    candidates.push(item);
    byAnchor.set(item.link.fromRef, candidates);
  }
  async function hydrate(anchor: string, links: ResultLink[]) {
    const candidates = new Map(links.map((item) => [edgeKey(item.link), item]));
    const hydrated = parseLinks(await read("links", anchor, "?with_text=1"));
    for (const item of links) item.checkedEmbeddedText = true;
    for (const item of hydrated) {
      const match = candidates.get(edgeKey(item.link));
      if (match?.link.fromRef === item.link.fromRef && item.versions.length) {
        match.versions = item.versions;
      }
    }
  }

  // Large chapter payloads can time out upstream. For wider selections,
  // hydrate smaller batches using the exact anchors that Sefaria returned.
  if (byAnchor.size <= 8 && links.some(needsText)) {
    try {
      await hydrate(ref, links);
      yield* links;
      return;
    } catch (error) {
      if (!(error instanceof UpstreamError) || error.stop) throw error;
    }
  }
  const anchors = [...byAnchor];
  // Overlap a slow anchor with one other request. Both still go through the
  // process-wide pacing and cooldown, with at most two reads per export.
  for (let offset = 0; offset < anchors.length; offset += ANCHOR_BATCH_SIZE) {
    const batch = anchors.slice(offset, offset + ANCHOR_BATCH_SIZE);
    const results = await Promise.allSettled(batch.map(async ([anchor, candidates]) => {
      if (refKey(anchor) === refKey(ref) || !candidates.some(needsText)) return;
      try {
        await hydrate(anchor, candidates);
      } catch (error) {
        if (!(error instanceof UpstreamError) || error.stop) throw error;
        // Missing embedded text falls back to the source text endpoint below.
      }
    }));
    for (const [index, result] of results.entries()) {
      if (result.status === "fulfilled") yield* batch[index][1];
    }
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
    }
  }
}

interface Work {
  ref: string;
  indexTitle: string;
  depth: number;
}

interface Lookup {
  ref: string;
  work: Work[];
}

function childLookups(work: Work[]): Lookup[] {
  // Group unambiguous sibling segments. Filter the resulting section links
  // back to those segments, so unrelated siblings never enter the export.
  const groups = new Map<string, Work[]>();
  for (const item of work) {
    const match = /^(.+[0-9][ab]?):[0-9]+$/.exec(item.ref);
    const parent = match?.[1] ?? item.ref;
    const key = `${item.indexTitle}\0${parent}`;
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  return Array.from(groups.values()).flatMap((group) => {
    if (group.length > 1 && group.every((item) => /:[0-9]+$/.test(item.ref))) {
      return [{ ref: group[0].ref.replace(/:[0-9]+$/, ""), work: group }];
    }
    return group.map((item) => ({ ref: item.ref, work: [item] }));
  });
}

export interface CollectCommentariesOptions {
  includeNested?: boolean;
  maxDepth?: number;
  works?: string[];
}

export async function* collectCommentaries(
  roots: string[],
  options: boolean | CollectCommentariesOptions,
  signal: AbortSignal,
): AsyncGenerator<CommentaryEvent> {
  const opts = typeof options === "boolean" ? { includeNested: options } : options;
  const maxDepth = opts.maxDepth ?? (opts.includeNested === false ? 1 : MAX_COMMENTARY_DEPTH);
  const workTerms = (opts.works ?? [])
    .map((work) => refKey(work.trim()))
    .filter(Boolean);
  const matchesWork = (indexTitle: string) =>
    workTerms.length === 0 || workTerms.some((term) => refKey(indexTitle).includes(term));
  const read = createReader(signal);
  const rootKeys = new Set(roots.map(refKey));
  const edges = new Set<string>();
  const downloaded = new Set<string>();
  const unavailable = new Set<string>();
  const checked = new Set<string>();
  const baseTitles = new Map<string, Set<string>>();
  const rootIndexes = new Map<string, string>();
  let warningCount = 0;
  let processed = 0;
  let currentRoot = roots[0] ?? "";

  function warning(ref: string, operation: "links" | "text" | "limit", message: string): CommentaryEvent {
    warningCount++;
    return { type: "warning", ref, operation, message };
  }

  yield { type: "progress", processed, queued: roots.length };
  try {
    for (const [rootIndex, root] of roots.entries()) {
      currentRoot = root;
      const warningsAtStart = warningCount;
      const rootInfo: Work = { ref: root, indexTitle: "", depth: 0 };
      let level = [{ ref: root, work: [rootInfo] }];
      while (level.length) {
        const pendingKeys = new Set(level.flatMap(({ work }) => work.map(({ ref }) => refKey(ref))));
        let remaining = level.reduce((count, { work }) => count + work.length, 0);
        const next: Work[] = [];
        for (const lookup of level) {
          signal.throwIfAborted();
          const { ref, work } = lookup;
          const { depth } = work[0];
          const workByRef = new Map(work.map((item) => [refKey(item.ref), item]));
          for (const item of work) checked.add(refKey(item.ref));
          let anchorIndex = work[0].indexTitle;
          try {
            // The links API is bidirectional. Index metadata identifies links
            // back to a commentary's underlying work, even when first selected.
            if (depth === 0) {
              const parsedIndex = refKey(parseRef(ref).indexTitle);
              const cached = rootIndexes.get(parsedIndex);
              if (cached !== undefined) {
                anchorIndex = cached;
              } else {
                const info = record(await read("v3/texts", ref, "?version=source&return_format=text_only"));
                const indexTitle = normalizeCommentaryRef(info?.indexTitle);
                if (indexTitle && typeof info?.isDependant === "boolean") {
                  anchorIndex = info.isDependant ? indexTitle : "";
                  // Only reuse the classification when Sefaria confirms our
                  // parsed index; aliases and named nodes can parse differently.
                  if (refKey(indexTitle) === parsedIndex) rootIndexes.set(parsedIndex, anchorIndex);
                }
              }
            }
            if (anchorIndex && !baseTitles.has(anchorIndex)) {
              const index = record(await read("v2/raw/index", anchorIndex));
              const titles = Array.isArray(index?.base_text_titles)
                ? index.base_text_titles.flatMap((title) => normalizeCommentaryRef(title) ?? [])
                : [];
              baseTitles.set(anchorIndex, new Set(titles.map(refKey)));
            }
          } catch (error) {
            if (!(error instanceof UpstreamError) || error.stop) throw error;
            yield warning(ref, "links", "Could not verify the direction of commentary links.");
          }

          try {
            function accept(link: LinkedRef) {
              const matchesGroup = depth === 0 || workByRef.has(refKey(link.fromRef)) ||
                link.anchorRefExpanded.some((part) => workByRef.has(refKey(part)));
              return matchesWork(link.indexTitle) && matchesGroup && !rootKeys.has(refKey(link.ref)) &&
                !baseTitles.get(anchorIndex)?.has(refKey(link.indexTitle)) && !edges.has(edgeKey(link));
            }
            for await (const { link, versions, checkedEmbeddedText } of linkedCommentary(read, ref, accept, downloaded)) {
              const key = refKey(link.ref);
              const edge = edgeKey(link);
              const fromKey = refKey(link.fromRef);
              if (!accept(link)) continue;
              if (depth === 0) {
                rootKeys.add(fromKey);
                for (const part of link.anchorRefExpanded) rootKeys.add(refKey(part));
              }
              if (edges.size >= MAX_LINKS || downloaded.size >= MAX_COMMENTARIES) {
                throw new UpstreamError("Commentary export size limit reached.", true);
              }
              edges.add(edge);
              yield { type: "link", ...link };

              if (!downloaded.has(key) && (!unavailable.has(key) || versions.length)) {
                try {
                  let content = versions;
                  if (!content.length && !checkedEmbeddedText) {
                    const data = record(await read("v3/texts", link.ref, "?version=source&return_format=text_only"));
                    content = Array.isArray(data?.versions) ? data.versions.flatMap((item) => {
                      const raw = record(item);
                      return raw ? version(raw.actualLanguage ?? raw.language, raw.text, raw.versionTitle, raw.license) : [];
                    }) : [];
                  }
                  if (!content.length) {
                    unavailable.add(key);
                    yield warning(link.ref, "text", "Sefaria did not return text for this commentary.");
                  } else {
                    downloaded.add(key);
                    yield { type: "commentary", ref: link.ref, indexTitle: link.indexTitle, versions: content };
                  }
                } catch (error) {
                  if (!(error instanceof UpstreamError) || error.stop) throw error;
                  yield warning(link.ref, "text", error.message);
                }
              }

              if (maxDepth > 1 && !checked.has(key) && !pendingKeys.has(key)) {
                pendingKeys.add(key);
                const linkLevel = depth + 1;
                if (linkLevel < maxDepth) {
                  next.push({ ref: link.ref, indexTitle: link.indexTitle, depth: linkLevel });
                }
              }
            }
          } catch (error) {
            if (!(error instanceof UpstreamError) || error.stop) throw error;
            yield warning(ref, "links", error.message);
          }
          processed += work.length;
          remaining -= work.length;
          const completedRoot = remaining === 0 && next.length === 0 && warningCount === warningsAtStart;
          yield {
            type: "progress",
            processed,
            queued: roots.length - rootIndex - 1 + remaining + next.length,
            ...(completedRoot ? { completedRoot: root } : {}),
          };
        }
        level = childLookups(next);
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof UpstreamError)) throw error;
    yield warning(currentRoot, "limit", error.message);
  }

  yield {
    type: "done",
    complete: warningCount === 0,
    commentaryCount: downloaded.size,
    linkCount: edges.size,
    warningCount,
  };
}
