"use client";

import { useEffect, useRef } from "react";
import type { TranslateAllMode } from "@/lib/translate-all";

export function TranslateAllModal({
  open,
  scopeLabel,
  existingCount,
  remainingCount,
  onChoose,
  onCancel,
}: {
  open: boolean;
  scopeLabel: string;
  existingCount: number;
  /** null when the remaining count is not known yet (Book preparation). */
  remainingCount: number | null;
  onChoose: (mode: TranslateAllMode) => void;
  onCancel: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const draftWord = existingCount === 1 ? "draft" : "drafts";

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  const keepDisabled = remainingCount === 0;
  const remainingLabel =
    remainingCount == null
      ? "everything else without a draft"
      : remainingCount === 1
        ? "the remaining 1 item"
        : `the remaining ${remainingCount} items`;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="translate-all-title"
      aria-describedby="translate-all-description"
      className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto overscroll-contain rounded-lg border border-sefaria/25 bg-white p-5 text-zinc-900 shadow-xl backdrop:overflow-hidden backdrop:overscroll-contain backdrop:bg-sefaria/55 sm:p-6"
      onClose={onCancel}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <h2 id="translate-all-title" className="font-serif text-2xl text-sefaria">
        Translate all
      </h2>
      <p className="mt-1 text-xs font-medium uppercase tracking-wide text-zinc-500">
        {scopeLabel}
      </p>
      <p id="translate-all-description" className="mt-2 text-sm leading-relaxed text-zinc-700">
        {existingCount} existing {draftWord} found. Do you want to re-translate
        the existing {draftWord}, or keep the current translation and translate
        the rest?
      </p>

      <div className="mt-5 grid gap-2">
        <button
          type="button"
          onClick={() => onChoose("retranslate")}
          className="rounded-lg bg-sefaria px-4 py-2.5 text-left text-sm font-medium text-white hover:bg-sefaria-hover"
        >
          Re-translate existing {draftWord}
          <span className="mt-0.5 block text-xs font-normal text-white/80">
            Regenerate every translatable item, replacing the {existingCount}{" "}
            existing {draftWord}.
          </span>
        </button>
        <button
          type="button"
          onClick={() => onChoose("keep-existing")}
          disabled={keepDisabled}
          className="rounded-lg border border-sefaria/30 bg-sefaria-light px-4 py-2.5 text-left text-sm font-medium text-sefaria hover:bg-sefaria-light/80 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Keep current translation & translate the rest
          <span className="mt-0.5 block text-xs font-normal text-zinc-600">
            {keepDisabled
              ? "Nothing else remains to translate."
              : `Keep the ${existingCount} existing ${draftWord} and translate ${remainingLabel}.`}
          </span>
        </button>
      </div>

      <div className="mt-5 flex justify-end border-t border-sefaria/15 pt-4">
        <button
          type="button"
          onClick={onCancel}
          className="min-h-10 rounded-lg border border-zinc-300 px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50"
        >
          Cancel
        </button>
      </div>
    </dialog>
  );
}
