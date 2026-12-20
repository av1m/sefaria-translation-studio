import { parseRef } from "./parse-ref";
import {
  MAX_COMMENTARY_DEPTH,
  MAX_COMMENTARY_WORKS,
  type CommentaryEvent,
  type CommentaryLinkedRef,
  type CommentaryVersion,
} from "./commentary-types";
import {
  findVersionSegmentClient,
  getVersionComments,
  hasContent,
  segmentToDrafts,
  type StudioItemState,
  type VersionSegments,
} from "./studio-items";
import type { SefariaVersion } from "./sefaria-client";

export interface CommentarySelection {
  includeCommentaries: boolean;
  /** 1 = direct commentaries; 2+ follows commentaries on commentaries. */
  maxDepth: number;
  /** Optional case-insensitive substring filters on the commentary Index title. */
  works: string[];
}

export const DEFAULT_COMMENTARY_SELECTION: CommentarySelection = {
  includeCommentaries: false,
  maxDepth: 1,
  works: [],
};

export interface CollectedCommentaryWarning {
  ref: string;
  operation: "links" | "text" | "limit";
  message: string;
}

export interface CollectedCommentarySource {
  ref: string;
  indexTitle: string;
  versions: CommentaryVersion[];
}

function keyOf(ref: string): string {
  return ref.trim().toLowerCase();
}

function safeCanonicalRef(ref: string): string {
  try {
    return parseRef(ref).ref;
  } catch {
    return ref.trim();
  }
}

function safeParseIndexTitle(ref: string): string {
  try {
    return parseRef(ref).indexTitle;
  } catch {
    return "";
  }
}

export class CommentaryCollection {
  readonly links: CommentaryLinkedRef[] = [];
  readonly commentaries = new Map<string, CollectedCommentarySource>();
  readonly warnings: CollectedCommentaryWarning[] = [];
  readonly completedRoots: string[] = [];
  completion: Extract<CommentaryEvent, { type: "done" }> | null = null;
  processed = 0;
  queued = 0;
  private readonly linkKeys = new Set<string>();

  receive(event: CommentaryEvent): void {
    switch (event.type) {
      case "link": {
        const edge = `${keyOf(event.fromRef)}\0${keyOf(event.ref)}`;
        if (this.linkKeys.has(edge)) break;
        this.linkKeys.add(edge);
        this.links.push({
          fromRef: event.fromRef,
          ref: event.ref,
          anchorRefExpanded: event.anchorRefExpanded,
          linkType: "commentary",
          category: event.category,
          indexTitle: event.indexTitle,
        });
        break;
      }
      case "commentary":
        this.commentaries.set(keyOf(event.ref), {
          ref: safeCanonicalRef(event.ref),
          indexTitle: event.indexTitle.trim() || safeCanonicalRef(event.ref),
          versions: event.versions,
        });
        break;
      case "warning":
        this.warnings.push({
          ref: event.ref,
          operation: event.operation,
          message: event.message,
        });
        break;
      case "progress":
        this.processed = event.processed;
        this.queued = event.queued;
        if (event.completedRoot) this.completedRoots.push(event.completedRoot);
        break;
      case "done":
        this.completion = event;
        this.queued = 0;
        break;
    }
  }
}

function flattenCommentaryText(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(flattenCommentaryText);
  return [];
}

function editionText(value: string | (string | null)[] | undefined): string {
  if (Array.isArray(value)) return value.find((entry): entry is string => typeof entry === "string") ?? "";
  return value ?? "";
}

function editionString(value: string | (string | null)[] | undefined): string | undefined {
  const text = editionText(value);
  return text || undefined;
}

function mapCommentaryVersion(version: CommentaryVersion): SefariaVersion | null {
  const parts = flattenCommentaryText(version.text);
  if (!parts.some((part) => part.length > 0)) return null;
  const actualLanguage = typeof version.language === "string" ? version.language : "";
  const text: string | string[] = parts.length === 1 ? parts[0] : parts;
  return {
    versionTitle: editionText(version.versionTitle),
    language: actualLanguage,
    actualLanguage,
    isPrimary: false,
    isSource: false,
    ...(editionString(version.license) ? { license: editionString(version.license) } : {}),
    text,
  };
}

function isSourceLanguage(language: string): boolean {
  return ["he", "arc", "yi"].includes(language);
}

export interface CommentaryBuildOptions {
  /** Known anchors in display order, typically the loaded fragment Refs. */
  order: string[];
  /** Local Version segments keyed by Index title. */
  localSegmentsByIndex?: Record<string, VersionSegments>;
  /** Keep only direct links matching this predicate (nested links follow included parents). */
  includeDirect?: (link: CommentaryLinkedRef) => boolean;
}

interface AnchorMatch {
  rank: number;
  anchor: string;
}

function matchAnchor(
  ref: string,
  ranks: Map<string, number>,
  order: string[],
): AnchorMatch | null {
  const key = keyOf(ref);
  const exact = ranks.get(key);
  if (exact !== undefined) return { rank: exact, anchor: order[exact] };
  // Book outlines list sections (Genesis 1) while link anchors are leaves
  // (Genesis 1:1); match the leaf to its section in display order.
  for (let rank = 0; rank < order.length; rank++) {
    if (key.startsWith(`${keyOf(order[rank])}:`)) {
      return { rank, anchor: order[rank] };
    }
  }
  return null;
}

function rankAnchors(
  link: CommentaryLinkedRef,
  ranks: Map<string, number>,
  order: string[],
): number {
  let best = matchAnchor(link.fromRef, ranks, order)?.rank;
  for (const expanded of link.anchorRefExpanded) {
    const expandedRank = matchAnchor(expanded, ranks, order)?.rank;
    if (expandedRank !== undefined && (best === undefined || expandedRank < best)) {
      best = expandedRank;
    }
  }
  return best ?? Number.POSITIVE_INFINITY;
}

function rootAnchorFor(
  link: CommentaryLinkedRef,
  ranks: Map<string, number>,
  order: string[],
): string {
  const fromMatch = matchAnchor(link.fromRef, ranks, order);
  if (fromMatch) return fromMatch.anchor;
  let best: AnchorMatch | null = null;
  for (const expanded of link.anchorRefExpanded) {
    const match = matchAnchor(expanded, ranks, order);
    if (match && (!best || match.rank < best.rank)) best = match;
  }
  return best?.anchor ?? link.fromRef;
}

function commentarySourceToItem(
  source: CollectedCommentarySource,
  level: number,
  localSegmentsByIndex: Record<string, VersionSegments>,
): StudioItemState | null {
  const versions = source.versions.flatMap((version) => {
    const mapped = mapCommentaryVersion(version);
    return mapped ? [mapped] : [];
  });
  if (versions.length === 0) return null;

  const primary =
    versions.find((version) => isSourceLanguage(version.actualLanguage) && hasContent(version.text)) ??
    versions.find((version) => hasContent(version.text));
  if (!primary) return null;
  const helper =
    versions.find(
      (version) =>
        version !== primary &&
        version.actualLanguage === "en" &&
        hasContent(version.text),
    ) ?? null;

  const comments = getVersionComments(primary);
  const helperComments = helper ? getVersionComments(helper) : [];
  const ref = safeCanonicalRef(source.ref);
  const indexTitle =
    source.indexTitle.trim() ||
    safeParseIndexTitle(source.ref) ||
    ref;
  const segments =
    localSegmentsByIndex[indexTitle] ??
    Object.entries(localSegmentsByIndex).find(
      ([title]) => keyOf(title) === keyOf(indexTitle),
    )?.[1];
  const saved = findVersionSegmentClient(segments, ref);

  return {
    ref,
    indexTitle,
    kind: "commentary",
    level,
    anchors: [],
    primary: primary.isPrimary
      ? primary
      : { ...primary, isPrimary: true, isSource: isSourceLanguage(primary.actualLanguage) },
    helper,
    comments,
    helperComments,
    hasTargetTranslation: false,
    drafts: saved !== undefined ? segmentToDrafts(saved) : null,
    status: saved !== undefined ? "saved" : "idle",
  };
}

/**
 * Turn streamed link/commentary events into ordered, deduplicated commentary
 * items. Nested commentaries follow their parent and inherit its root anchor.
 */
export function buildCommentaryItems(
  collection: CommentaryCollection,
  options: CommentaryBuildOptions,
): StudioItemState[] {
  const byRef = collection.commentaries;
  const keys = new Set(byRef.keys());
  const ranks = new Map<string, number>();
  options.order.forEach((ref, index) => {
    const key = keyOf(ref);
    if (!ranks.has(key)) ranks.set(key, index);
  });
  const localSegmentsByIndex = options.localSegmentsByIndex ?? {};

  const directLinks: { link: CommentaryLinkedRef; eventIndex: number; rank: number }[] = [];
  const nestedByParent = new Map<string, { link: CommentaryLinkedRef; eventIndex: number }[]>();
  collection.links.forEach((link, eventIndex) => {
    if (!keys.has(keyOf(link.ref))) return;
    const parentKey = keyOf(link.fromRef);
    if (keys.has(parentKey)) {
      const children = nestedByParent.get(parentKey) ?? [];
      children.push({ link, eventIndex });
      nestedByParent.set(parentKey, children);
    } else {
      directLinks.push({
        link,
        eventIndex,
        rank: rankAnchors(link, ranks, options.order),
      });
    }
  });
  directLinks.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.eventIndex - b.eventIndex;
  });
  for (const children of nestedByParent.values()) {
    children.sort((a, b) => a.eventIndex - b.eventIndex);
  }

  const items: StudioItemState[] = [];
  const itemByKey = new Map<string, StudioItemState>();

  function addAnchor(item: StudioItemState, anchor: string) {
    if (!item.anchors.some((existing) => keyOf(existing) === keyOf(anchor))) {
      item.anchors.push(anchor);
    }
  }

  function visit(
    link: CommentaryLinkedRef,
    level: number,
    rootAnchorRef: string,
  ): void {
    const targetKey = keyOf(link.ref);
    const existing = itemByKey.get(targetKey);
    if (existing) {
      addAnchor(existing, link.fromRef);
      return;
    }
    const source = byRef.get(targetKey);
    if (!source) return;
    const item = commentarySourceToItem(source, level, localSegmentsByIndex);
    if (!item) return;
    item.anchors.push(link.fromRef);
    item.parentRef = link.fromRef;
    item.rootAnchorRef = rootAnchorRef;
    items.push(item);
    itemByKey.set(targetKey, item);

    const children = nestedByParent.get(targetKey) ?? [];
    for (const child of children) {
      visit(child.link, level + 1, rootAnchorRef);
    }
  }

  for (const { link } of directLinks) {
    if (options.includeDirect && !options.includeDirect(link)) continue;
    visit(link, 1, rootAnchorFor(link, ranks, options.order));
  }

  return items;
}

/** Place each commentary thread after its top-level fragment. */
export function mergeFragmentAndCommentaryItems(
  fragments: StudioItemState[],
  commentaries: StudioItemState[],
): StudioItemState[] {
  const fragmentKeys = new Set(fragments.map((fragment) => keyOf(fragment.ref)));
  const groups = new Map<string, StudioItemState[]>();
  const leftovers: StudioItemState[] = [];
  for (const commentary of commentaries) {
    const rootKey = [commentary.rootAnchorRef, ...commentary.anchors]
      .filter((ref): ref is string => Boolean(ref))
      .map(keyOf)
      .find((key) => fragmentKeys.has(key));
    if (!rootKey) {
      leftovers.push(commentary);
      continue;
    }
    const group = groups.get(rootKey) ?? [];
    group.push(commentary);
    groups.set(rootKey, group);
  }

  const merged: StudioItemState[] = [];
  for (const fragment of fragments) {
    merged.push(fragment);
    merged.push(...(groups.get(keyOf(fragment.ref)) ?? []));
  }
  merged.push(...leftovers);
  return merged;
}

export interface CommentaryFetchResult {
  collection: CommentaryCollection;
  error: string | null;
  aborted: boolean;
}

export async function fetchCommentaryCollection(options: {
  refs: string[];
  maxDepth: number;
  works?: string[];
  signal?: AbortSignal;
  onProgress?: (collection: CommentaryCollection) => void;
}): Promise<CommentaryFetchResult> {
  const collection = new CommentaryCollection();
  try {
    const response = await fetch("/api/commentaries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        refs: options.refs,
        maxDepth: options.maxDepth,
        ...(options.works && options.works.length > 0 ? { works: options.works } : {}),
      }),
      signal: options.signal,
    });
    if (
      !response.ok ||
      !response.body ||
      !response.headers.get("content-type")?.includes("ndjson")
    ) {
      const details = (await response.json().catch(() => null)) as { error?: string } | null;
      throw new Error(details?.error ?? `Could not load commentaries (${response.status}).`);
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = "";
    function receive(line: string) {
      if (!line.trim()) return;
      const event = JSON.parse(line) as CommentaryEvent;
      collection.receive(event);
      options.onProgress?.(collection);
    }
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const lines = (pending + value).split("\n");
        pending = lines.pop() ?? "";
        lines.forEach(receive);
      }
      receive(pending);
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (!collection.completion) {
      throw new Error("The commentary stream ended before it was complete.");
    }
    return { collection, error: null, aborted: false };
  } catch (failure) {
    if (options.signal?.aborted) {
      return { collection, error: null, aborted: true };
    }
    return {
      collection,
      error: failure instanceof Error ? failure.message : "Could not load commentaries.",
      aborted: false,
    };
  }
}

export function parseCommentaryWorks(raw: string | string[]): string[] {
  const values = Array.isArray(raw) ? raw : raw.split(",");
  const seen = new Set<string>();
  const works: string[] = [];
  for (const value of values) {
    const work = value.trim();
    const key = work.toLowerCase();
    if (!work || seen.has(key)) continue;
    seen.add(key);
    works.push(work);
    if (works.length >= MAX_COMMENTARY_WORKS) break;
  }
  return works;
}

export function selectionRequestWorks(selection: CommentarySelection): string[] {
  return parseCommentaryWorks(selection.works);
}

/** Capture the pre-Load controls as a safe request selection. */
export function buildCommentarySelection(
  includeCommentaries: boolean,
  maxDepth: number,
  worksText: string,
): CommentarySelection {
  const depth = Number.isFinite(maxDepth)
    ? Math.min(MAX_COMMENTARY_DEPTH, Math.max(1, Math.trunc(maxDepth)))
    : 1;
  return {
    includeCommentaries,
    maxDepth: depth,
    works: parseCommentaryWorks(worksText),
  };
}

/** Fetch the local saved Versions for every commentary Index in a collection. */
export async function loadLocalSegmentsForCommentaries(
  collection: CommentaryCollection,
  fetchSegments: (indexTitle: string) => Promise<VersionSegments>,
  existing: Record<string, VersionSegments> = {},
): Promise<Record<string, VersionSegments>> {
  const result: Record<string, VersionSegments> = { ...existing };
  const titles = new Map<string, string>();
  const known = new Set(Object.keys(existing).map((title) => keyOf(title)));
  for (const source of collection.commentaries.values()) {
    const title =
      source.indexTitle.trim() || safeParseIndexTitle(source.ref) || source.ref;
    const key = keyOf(title);
    if (!known.has(key) && !titles.has(key)) titles.set(key, title);
  }
  const fetched = await Promise.all(
    [...titles.values()].map(async (title) => [title, await fetchSegments(title)] as const),
  );
  for (const [title, segments] of fetched) result[title] = segments;
  return result;
}
