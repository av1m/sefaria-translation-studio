"use client";

import type { BatchUiState } from "@/lib/batch-ui";
import { batchStatusLabel, isBatchPhaseBusy } from "@/lib/batch-ui";

function Spinner() {
  return (
    <div className="inline-block h-5 w-5 animate-spin rounded-full border-2 border-current border-t-transparent" />
  );
}

export function BatchPanel({
  state,
  onCancel,
  onImport,
  onDismiss,
  importLabel = "Import results",
}: {
  state: BatchUiState;
  onCancel?: () => void;
  onImport?: () => void;
  onDismiss?: () => void;
  importLabel?: string;
}) {
  if (
    state.phase === "idle" &&
    !state.notice &&
    !state.error
  ) {
    return null;
  }

  const busy = isBatchPhaseBusy(state.phase);
  const canCancel =
    !!onCancel &&
    !state.cancelRequested &&
    (state.phase === "preparing" ||
      state.phase === "fallback" ||
      (state.phase === "polling" && !!state.jobId));
  const showImport =
    state.phase === "ready" &&
    state.resultsReady &&
    !!state.jobId &&
    !!onImport;

  const total = state.counts?.total ?? state.total ?? 0;
  const completed = state.counts?.completed ?? 0;
  const failed = state.counts?.failed ?? 0;
  const processed = Math.min(total, completed + failed);
  const percent = total > 0 ? Math.round((processed / total) * 100) : 0;

  const statusText =
    state.phase === "preparing"
      ? `Preparing sections ${state.prepared ?? 0}/${state.totalSections ?? "…"}`
      : state.phase === "submitting"
        ? "Submitting batch…"
        : state.phase === "importing"
          ? "Importing results…"
          : state.phase === "saving"
            ? "Saving drafts…"
            : state.phase === "fallback"
              ? "Sequential fallback"
              : state.phase === "ready"
                ? "Batch completed — results ready to import"
                : state.phase === "done"
                  ? "Done"
                  : state.phase === "cancelled"
                    ? "Cancelled"
                    : state.phase === "error"
                      ? "Error"
                      : state.status
                        ? batchStatusLabel(state.status)
                        : "Working…";

  const showProgress =
    state.phase === "preparing" ||
    state.phase === "submitting" ||
    state.phase === "polling" ||
    state.phase === "importing" ||
    state.phase === "saving" ||
    state.phase === "ready" ||
    state.phase === "fallback";

  const containerClass =
    state.phase === "error"
      ? "border-red-200 bg-red-50"
      : state.phase === "cancelled" || state.phase === "fallback"
        ? "border-amber-200 bg-amber-50"
        : state.phase === "done" || state.phase === "ready"
          ? "border-green-200 bg-green-50"
          : "border-zinc-200 bg-white";

  return (
    <div
      className={`mt-4 rounded-lg border px-4 py-3 text-sm ${containerClass}`}
      data-batch-phase={state.phase}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 font-medium text-zinc-800">
            <span>{statusText}</span>
            {busy &&
              (state.phase === "submitting" ||
                state.phase === "polling" ||
                state.phase === "fallback") && <Spinner />}
            {state.provider && (
              <span className="rounded-full bg-white/70 px-2 py-0.5 text-xs font-normal text-zinc-500">
                {state.provider}
                {state.model ? ` · ${state.model}` : ""}
              </span>
            )}
          </div>
          {showProgress && total > 0 && (
            <div className="mt-2">
              <div className="h-1.5 w-full max-w-md overflow-hidden rounded-full bg-zinc-200">
                <div
                  className="h-full rounded-full bg-sefaria transition-all"
                  style={{ width: `${percent}%` }}
                />
              </div>
              <div className="mt-1 text-xs text-zinc-500">
                {processed}/{total} requests processed
                {failed > 0 ? ` · ${failed} failed` : ""}
                {state.status ? ` · ${batchStatusLabel(state.status)}` : ""}
              </div>
            </div>
          )}
          {state.notice && (
            <p className="mt-2 text-zinc-700">{state.notice}</p>
          )}
          {state.error && (
            <p className="mt-2 text-red-700" role="alert">
              {state.error}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {showImport && (
            <button
              type="button"
              onClick={onImport}
              className="rounded-lg bg-sefaria px-3 py-1.5 text-sm font-medium text-white hover:bg-sefaria-hover"
            >
              {importLabel}
            </button>
          )}
          {canCancel && (
            <button
              type="button"
              onClick={onCancel}
              disabled={state.cancelRequested}
              className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50"
            >
              {state.phase === "preparing" ? "Cancel preparation" : "Cancel batch"}
            </button>
          )}
          {state.cancelRequested &&
            state.phase === "polling" &&
            state.status === "cancelling" && (
              <span className="text-xs text-zinc-500">Cancelling…</span>
            )}
          {onDismiss &&
            !busy &&
            state.phase !== "ready" && (
              <button
                type="button"
                onClick={onDismiss}
                className="rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs text-zinc-600 hover:bg-zinc-50"
              >
                Dismiss
              </button>
            )}
        </div>
      </div>
    </div>
  );
}
