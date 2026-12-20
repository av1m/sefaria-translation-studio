"use client";

import { SefariaRefLink } from "@/components/sefaria-ref-link";
import { TextPanel } from "@/components/text-panel";
import type { StudioItemState } from "@/lib/studio-items";

function Spinner() {
  return (
    <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
  );
}

export function StudioItemCard({
  item,
  targetLanguage,
  targetLanguageName,
  busy = false,
  onTranslate,
  onSave,
  onDraftChange,
}: {
  item: StudioItemState;
  targetLanguage: string;
  targetLanguageName: string;
  busy?: boolean;
  onTranslate: (item: StudioItemState) => void;
  onSave: (item: StudioItemState) => void;
  onDraftChange: (item: StudioItemState, index: number, value: string) => void;
}) {
  const isCommentary = item.kind === "commentary";
  const indent = isCommentary ? Math.min(Math.max(item.level - 1, 0) * 24, 96) : 0;
  const anchor = item.anchors[0];

  return (
    <div style={indent > 0 ? { marginLeft: indent } : undefined}>
      <div
        className={`rounded-lg border ${
          isCommentary
            ? "border-amber-300/80 border-l-4 border-l-amber-500 bg-amber-50/40"
            : "border-sefaria/20 bg-white"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 px-4 py-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${
                isCommentary
                  ? "bg-amber-100 text-amber-900"
                  : "bg-sefaria-light text-sefaria"
              }`}
            >
              {isCommentary ? `Commentary · L${item.level}` : "Fragment"}
            </span>
            <h3 className="truncate text-sm font-medium text-zinc-800">
              {item.ref}
            </h3>
            <SefariaRefLink reference={item.ref} />
            <span
              className={`text-xs ${
                isCommentary ? "text-amber-900/70" : "text-zinc-500"
              }`}
              title={`Saved in Version file "${item.indexTitle}"`}
            >
              → {item.indexTitle}
            </span>
            {isCommentary && anchor && (
              <span className="text-xs text-amber-900/70">
                on {anchor}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {item.hasTargetTranslation && (
              <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-500">
                Already in {targetLanguageName}
              </span>
            )}
            {item.status === "error" && (
              <span
                className="rounded-full bg-red-100 px-2 py-0.5 text-xs text-red-700"
                title={item.error}
              >
                Error
              </span>
            )}
            {item.status === "saved" && (
              <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs text-green-700">
                ✓ Saved
              </span>
            )}
            {!item.hasTargetTranslation && (
              <>
                <button
                  type="button"
                  onClick={() => onTranslate(item)}
                  disabled={item.status === "translating" || busy}
                  className="rounded-lg bg-sefaria px-3 py-1.5 text-xs font-medium text-white hover:bg-sefaria-hover disabled:opacity-50"
                >
                  {item.status === "translating" ? (
                    <Spinner />
                  ) : item.drafts ? (
                    "Re-translate"
                  ) : (
                    "Translate"
                  )}
                </button>
                {item.drafts && (
                  <button
                    type="button"
                    onClick={() => onSave(item)}
                    disabled={item.status === "saving" || item.status === "saved"}
                    className="rounded-lg bg-sefaria-mid px-3 py-1.5 text-xs font-medium text-white hover:bg-sefaria disabled:opacity-50"
                  >
                    {item.status === "saving" ? <Spinner /> : "Save"}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
        <div
          className={`grid gap-4 p-4 ${
            item.drafts
              ? "grid-cols-1 lg:grid-cols-3"
              : item.helperComments.length > 0
                ? "grid-cols-1 lg:grid-cols-2"
                : "grid-cols-1"
          }`}
        >
          <TextPanel
            title={`Source (${item.primary.actualLanguage.toUpperCase()})`}
            segments={item.comments}
            dir="rtl"
            font="font-serif"
            sefariaRef={item.ref}
            sefariaLang={item.primary.actualLanguage}
          />
          {item.helperComments.length > 0 && (
            <TextPanel
              title="Helper (EN)"
              segments={item.helperComments}
              sefariaRef={item.ref}
              sefariaLang="en"
            />
          )}
          {item.drafts && (
            <TextPanel
              title={`Draft (${targetLanguage.toUpperCase()})`}
              segments={item.drafts}
              editable
              onChange={(index, value) => onDraftChange(item, index, value)}
              sefariaRef={item.ref}
              sefariaLang={targetLanguage}
            />
          )}
        </div>
      </div>
    </div>
  );
}
