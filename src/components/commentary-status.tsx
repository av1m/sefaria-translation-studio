"use client";

import type { CollectedCommentaryWarning, CommentarySelection } from "@/lib/commentary-client";

export interface CommentaryLoadState {
  status: "idle" | "loading" | "done" | "cancelled" | "error";
  label: string;
  selection: CommentarySelection | null;
  collected: number;
  linkCount: number;
  processed: number;
  queued: number;
  warnings: CollectedCommentaryWarning[];
  complete: boolean | null;
  error?: string;
}

export const IDLE_COMMENTARY_LOAD: CommentaryLoadState = {
  status: "idle",
  label: "",
  selection: null,
  collected: 0,
  linkCount: 0,
  processed: 0,
  queued: 0,
  warnings: [],
  complete: null,
};

function selectionSummary(selection: CommentarySelection | null): string {
  if (!selection) return "";
  const levels = selection.maxDepth === 1 ? "level 1" : `levels 1–${selection.maxDepth}`;
  const works = selection.works.length > 0 ? ` · works: ${selection.works.join(", ")}` : " · all works";
  return `${levels}${works}`;
}

export function CommentaryStatus({
  state,
  onCancel,
}: {
  state: CommentaryLoadState;
  onCancel?: () => void;
}) {
  if (state.status === "idle") return null;
  const summary = selectionSummary(state.selection);
  const progress =
    `${state.collected} commentaries found · ${state.processed} references checked` +
    (state.queued > 0 ? ` · ${state.queued} queued` : "");
  const partial = state.complete === false || state.warnings.length > 0 || state.status === "cancelled" || state.status === "error";

  return (
    <section
      aria-label="Sefaria commentary loading"
      className={`mb-4 rounded-lg border px-4 py-3 text-sm ${
        state.status === "error"
          ? "border-red-200 bg-red-50 text-red-800"
          : state.status === "loading"
            ? "border-sefaria/20 bg-sefaria-light/60 text-zinc-800"
            : partial
              ? "border-amber-200 bg-amber-50 text-amber-900"
              : "border-emerald-200 bg-emerald-50 text-emerald-900"
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 font-medium">
            {state.status === "loading" && (
              <span className="inline-block h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" />
            )}
            <span>
              {state.status === "loading"
                ? `Loading Sefaria commentaries for ${state.label}…`
                : state.status === "cancelled"
                  ? `Commentary loading cancelled for ${state.label}.`
                  : state.status === "error"
                    ? `Could not load Sefaria commentaries for ${state.label}.`
                    : `${state.collected} Sefaria commentar${state.collected === 1 ? "y" : "ies"} loaded for ${state.label}.`}
            </span>
          </div>
          <p className="mt-1 text-xs opacity-80">
            {state.status === "loading" ? progress : summary}
            {state.status === "done" && (
              <> · {state.collected} loaded from {state.linkCount} link{state.linkCount === 1 ? "" : "s"}</>
            )}
            {partial && state.status !== "loading" && state.collected > 0 && (
              <> · partial results kept ({state.collected})</>
            )}
          </p>
          {state.error && <p className="mt-1 text-xs font-medium">{state.error}</p>}
          {state.warnings.length > 0 && (
            <details className="mt-2">
              <summary className="cursor-pointer text-xs font-medium">
                {state.warnings.length} warning{state.warnings.length === 1 ? "" : "s"}
              </summary>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
                {state.warnings.slice(0, 30).map((warning, index) => (
                  <li key={`${warning.ref}-${index}`}>
                    {warning.ref}: {warning.message}
                  </li>
                ))}
                {state.warnings.length > 30 && (
                  <li>… and {state.warnings.length - 30} more</li>
                )}
              </ul>
            </details>
          )}
        </div>
        {state.status === "loading" && onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-sefaria/25 bg-white px-3 py-1.5 text-xs font-medium text-sefaria hover:bg-sefaria-light"
          >
            Cancel
          </button>
        )}
      </div>
    </section>
  );
}
