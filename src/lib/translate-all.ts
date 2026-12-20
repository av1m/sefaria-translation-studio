export type TranslateAllMode = "retranslate" | "keep-existing";

export interface TranslateAllCandidate {
  hasTargetTranslation: boolean;
  drafts: unknown[] | null;
}

export interface TranslateAllSummary {
  /** Existing local drafts or saved translations that could be replaced. */
  existingDrafts: number;
  /** Translatable items that do not have a local draft yet. */
  remaining: number;
  translatable: number;
}

/** Summarize what a Translate all action would touch for a list of items. */
export function summarizeTranslateAll(
  items: readonly TranslateAllCandidate[],
): TranslateAllSummary {
  let existingDrafts = 0;
  let remaining = 0;
  for (const item of items) {
    if (item.hasTargetTranslation) continue;
    if (item.drafts) existingDrafts++;
    else remaining++;
  }
  return {
    existingDrafts,
    remaining,
    translatable: existingDrafts + remaining,
  };
}

/**
 * Pick the translatable items for a Translate all run.
 * `keep-existing` keeps local drafts and only translates gaps; `retranslate`
 * regenerates every translatable item, replacing any existing local draft.
 */
export function pendingTranslateAllItems<T extends TranslateAllCandidate>(
  items: readonly T[],
  mode: TranslateAllMode,
): T[] {
  return items.filter(
    (item) =>
      !item.hasTargetTranslation && (mode === "retranslate" || !item.drafts),
  );
}
