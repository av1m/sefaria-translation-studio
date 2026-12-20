import { parseRef } from "./parse-ref";
import type { SefariaVersion } from "./sefaria-client";

export type StudioItemKind = "fragment" | "commentary";

export interface StudioItemState {
  ref: string;
  indexTitle: string;
  kind: StudioItemKind;
  /** 0 for a fragment; 1+ for the commentary nesting level. */
  level: number;
  /** Refs this commentary is linked from (the parent fragment or commentary). */
  anchors: string[];
  /** Top-level fragment anchor used to place a commentary after its fragment. */
  rootAnchorRef?: string;
  parentRef?: string;
  primary: SefariaVersion;
  helper: SefariaVersion | null;
  comments: string[];
  helperComments: string[];
  hasTargetTranslation: boolean;
  drafts: string[] | null;
  status: "idle" | "translating" | "translated" | "saving" | "saved" | "error";
  error?: string;
}

export type VersionSegments = Record<string, string | string[]>;

export function hasContent(text: string | string[]): boolean {
  if (Array.isArray(text)) return text.some((part) => part.length > 0);
  return typeof text === "string" && text.length > 0;
}

export function getVersionComments(version: SefariaVersion): string[] {
  return Array.isArray(version.text) ? [...version.text] : [version.text];
}

export function segmentToDrafts(value: string | string[]): string[] {
  return Array.isArray(value) ? [...value] : [value];
}

export function versionLeafDraft(drafts: string[]): string | string[] {
  return drafts.length === 1 && drafts[0] ? drafts[0] : drafts;
}

export function findVersionSegmentClient(
  segments: VersionSegments | null | undefined,
  ref: string,
): string | string[] | undefined {
  if (!segments) return undefined;
  if (Object.hasOwn(segments, ref)) return segments[ref];
  let normalized: string;
  try {
    normalized = parseRef(ref).ref;
  } catch {
    return undefined;
  }
  for (const [key, value] of Object.entries(segments)) {
    try {
      if (parseRef(key).ref === normalized) return value;
    } catch {
      // Ignore malformed legacy keys.
    }
  }
  return undefined;
}

export function studioItemKey(item: {
  ref: string;
  indexTitle?: string;
}): string {
  let ref = item.ref.trim();
  try {
    ref = parseRef(item.ref).ref;
  } catch {
    // Keep the raw ref for malformed legacy data.
  }
  return `${(item.indexTitle ?? "").trim().toLowerCase()}\0${ref.toLowerCase()}`;
}

export function distinctIndexTitles(
  items: { indexTitle?: string; ref: string }[],
): string[] {
  const titles: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    let title = item.indexTitle?.trim();
    if (!title) {
      try {
        title = parseRef(item.ref).indexTitle;
      } catch {
        title = item.ref;
      }
    }
    const key = title.toLowerCase();
    if (!title || seen.has(key)) continue;
    seen.add(key);
    titles.push(title);
  }
  return titles;
}
