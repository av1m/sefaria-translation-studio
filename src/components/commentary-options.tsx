"use client";

import { useId } from "react";
import { MAX_COMMENTARY_DEPTH } from "@/lib/commentary-types";

export function CommentaryOptions({
  enabled,
  maxDepth,
  worksText,
  disabled = false,
  onEnabledChange,
  onMaxDepthChange,
  onWorksTextChange,
}: {
  enabled: boolean;
  maxDepth: number;
  worksText: string;
  disabled?: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onMaxDepthChange: (maxDepth: number) => void;
  onWorksTextChange: (worksText: string) => void;
}) {
  const levelId = useId();
  const worksId = useId();

  return (
    <section
      aria-label="Sefaria commentary options"
      className="mb-4 rounded-lg border border-sefaria/15 bg-white px-4 py-3"
    >
      <label className="flex cursor-pointer select-none items-center gap-2 text-sm font-medium text-zinc-800">
        <input
          type="checkbox"
          checked={enabled}
          disabled={disabled}
          onChange={(event) => onEnabledChange(event.target.checked)}
          className="h-4 w-4 accent-sefaria"
        />
        Include Sefaria commentaries
        <span className="font-normal text-zinc-500">
          (loaded alongside fragments, translated and saved in their own Version files)
        </span>
      </label>
      {enabled && (
        <div className="mt-3 grid gap-3 border-t border-zinc-100 pt-3 sm:grid-cols-2">
          <div>
            <label htmlFor={levelId} className="block text-xs font-medium text-zinc-600">
              Commentary levels
            </label>
            <select
              id={levelId}
              value={maxDepth}
              disabled={disabled}
              onChange={(event) => onMaxDepthChange(Number(event.target.value))}
              className="mt-1 w-full rounded border border-zinc-300 bg-white px-2.5 py-1.5 text-sm text-zinc-900 disabled:opacity-60"
            >
              {Array.from({ length: MAX_COMMENTARY_DEPTH }, (_, index) => index + 1).map((level) => (
                <option key={level} value={level}>
                  {level === 1
                    ? "Level 1 — direct commentaries"
                    : level === MAX_COMMENTARY_DEPTH
                      ? `All levels (up to ${MAX_COMMENTARY_DEPTH} — nested)`
                      : `Up to level ${level} — nested commentaries`}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-zinc-500">
              Level 1 links to loaded fragments; level 2 adds commentaries on commentaries, and so on.
            </p>
          </div>
          <div>
            <label htmlFor={worksId} className="block text-xs font-medium text-zinc-600">
              Commentary works (optional)
            </label>
            <input
              id={worksId}
              type="text"
              value={worksText}
              disabled={disabled}
              onChange={(event) => onWorksTextChange(event.target.value)}
              placeholder="All works — e.g. Rashi, Ramban"
              className="mt-1 w-full rounded border border-zinc-300 bg-white px-2.5 py-1.5 text-sm text-zinc-900 placeholder:text-zinc-400 disabled:opacity-60"
            />
            <p className="mt-1 text-xs text-zinc-500">
              Comma-separated names; leave empty to include every linked commentary work.
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
