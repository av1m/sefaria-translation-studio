"use client";

import { useState, type ReactNode } from "react";
import { SefariaRefLink } from "@/components/sefaria-ref-link";

export function TextPanel({
  title,
  segments,
  dir = "ltr",
  font = "font-sans",
  editable = false,
  onChange,
  badge,
  sefariaRef,
  sefariaLang,
}: {
  title: string;
  segments: string[];
  dir?: "ltr" | "rtl";
  font?: string;
  editable?: boolean;
  onChange?: (index: number, value: string) => void;
  badge?: ReactNode;
  sefariaRef?: string;
  sefariaLang?: string;
}) {
  const [raw, setRaw] = useState(false);

  return (
    <div className="rounded-lg border border-zinc-200 bg-white">
      <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-2">
        <h3 className="text-sm font-medium text-zinc-500">
          {title} {badge}
        </h3>
        <div className="flex items-center gap-3">
          {sefariaRef && (
            <SefariaRefLink reference={sefariaRef} lang={sefariaLang} />
          )}
          <button
            onClick={() => setRaw((v) => !v)}
            className="text-xs text-zinc-400 hover:text-zinc-600"
          >
            {raw ? "HTML" : "Raw"}
          </button>
        </div>
      </div>
      <div dir={dir} className={`p-4 space-y-3 ${font} text-base leading-relaxed text-zinc-900`}>
        {segments.map((s, i) => {
          if (raw) {
            return editable ? (
              <textarea
                key={i}
                value={s}
                onChange={(e) => onChange?.(i, e.target.value)}
                rows={Math.max(3, s.split("\n").length + 1)}
                className="w-full rounded border border-zinc-200 bg-zinc-50 p-3 text-zinc-900 focus:border-sefaria-mid focus:outline-none focus:ring-1 focus:ring-sefaria-mid resize-y"
              />
            ) : (
              <pre
                key={i}
                className="rounded bg-zinc-50 p-3 whitespace-pre-wrap text-xs font-mono break-all"
              >
                {s}
              </pre>
            );
          }

          // Default: HTML rendered view (including for editable drafts).
          return (
            <div
              key={i}
              className="rounded bg-zinc-50 p-3"
              dangerouslySetInnerHTML={{ __html: s }}
            />
          );
        })}
      </div>
    </div>
  );
}
