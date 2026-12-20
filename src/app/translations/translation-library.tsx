"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { SefariaRefLink } from "@/components/sefaria-ref-link";
import { chapterRef, parseRef } from "@/lib/parse-ref";
import type { SavedVersionSummary, VersionFileData } from "@/lib/version-file-store";

type EntryValue = VersionFileData["segments"][string];
type TranslationEntry = [reference: string, value: EntryValue];
type DraftAction = { kind: "edit" | "delete"; reference: string; original: EntryValue };

const actionStyle = "inline-flex min-h-10 items-center rounded border border-sefaria/25 px-3 text-sm font-medium text-sefaria hover:bg-sefaria-wash focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sefaria disabled:opacity-50";
const inputStyle = "mt-1 block min-h-11 w-full rounded border border-zinc-400 bg-white px-3 py-2 text-base text-zinc-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-sefaria";
const languageNames = new Intl.DisplayNames(["en"], { type: "language" });
const refOrder = new Intl.Collator("en", { numeric: true });
const pageSize = 24;

function languageName(code: string) {
  try {
    return languageNames.of(code) || code;
  } catch {
    return code;
  }
}

function searchText(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

function referenceQuery(value: string) {
  try {
    return searchText(parseRef(value).ref);
  } catch {
    return searchText(value);
  }
}

function countLabel(count: number) {
  return `${count} ${count === 1 ? "reference" : "references"}`;
}

export function TranslationLibrary({
  versions, unreadable, selected, segments, missingSelection,
}: {
  versions: SavedVersionSummary[];
  unreadable: string[];
  selected: SavedVersionSummary | null;
  segments: VersionFileData["segments"] | null;
  missingSelection: boolean;
}) {
  const [query, setQuery] = useState("");
  const [language, setLanguage] = useState("");
  const languages = [...new Set(versions.map((version) => version.actualLanguage))]
    .sort((a, b) => languageName(a).localeCompare(languageName(b)));
  const matches = versions.filter((version) =>
    (!language || version.actualLanguage === language) &&
    searchText(`${version.indexTitle} ${version.versionTitle}`).includes(searchText(query)),
  );

  return (
    <>
      {unreadable.length > 0 && (
        <details className="mb-4 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <summary className="cursor-pointer font-medium">{unreadable.length} JSON {unreadable.length === 1 ? "file couldn't" : "files couldn't"} be read</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">{unreadable.map((file) => <li key={file} className="break-all">{file}</li>)}</ul>
        </details>
      )}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(16rem,20rem)_minmax(0,1fr)]">
        <section aria-labelledby="version-list-heading" className={`overflow-hidden rounded-lg border border-sefaria/20 bg-white ${selected ? "hidden lg:block" : ""}`}>
          <div className="p-4">
            <h2 id="version-list-heading" className="font-semibold text-sefaria">Local versions</h2>
            <search aria-label="Filter versions" className="mt-3 grid gap-3">
              <div>
                <label htmlFor="version-search" className="text-sm font-medium">Search versions</label>
                <input id="version-search" type="search" name="version-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Book or version title" className={inputStyle} />
              </div>
              <div>
                <label htmlFor="version-language" className="text-sm font-medium">Language</label>
                <select id="version-language" name="language" value={language} onChange={(event) => setLanguage(event.target.value)} className={inputStyle}>
                  <option value="">All languages</option>
                  {languages.map((code) => <option key={code} value={code}>{languageName(code)}</option>)}
                </select>
              </div>
            </search>
          </div>
          <p role="status" className="border-t border-sefaria/10 bg-sefaria-wash px-4 py-2 text-sm text-zinc-700">
            {matches.length} {matches.length === 1 ? "version" : "versions"}
          </p>
          {matches.length ? (
            <ul className="divide-y divide-sefaria/10">
              {matches.map((version) => {
                const active = selected?.indexTitle === version.indexTitle && selected.actualLanguage === version.actualLanguage;
                const params = new URLSearchParams({ index: version.indexTitle, lang: version.actualLanguage });
                return (
                  <li key={params.toString()}>
                    <Link
                      href={`/translations?${params}`}
                      aria-current={active ? "page" : undefined}
                      prefetch={false}
                      className={`block border-l-4 px-4 py-3 hover:bg-sefaria-wash focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sefaria ${active ? "border-sefaria bg-sefaria-wash" : "border-transparent"}`}
                    >
                      <span className="block font-semibold text-sefaria [overflow-wrap:anywhere]">{version.indexTitle}</span>
                      <span className="mt-1 flex flex-wrap justify-between gap-x-2 text-sm text-zinc-700">
                        <span>{languageName(version.actualLanguage)}</span>
                        <span>{countLabel(version.refCount)}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="px-4 py-5 text-sm text-zinc-700">
              {versions.length ? "No versions match these filters." : "Nothing saved yet. Save a draft in the workspace to see it here."}
            </p>
          )}
        </section>
        {selected ? (
          <VersionDetails key={JSON.stringify([selected.indexTitle, selected.actualLanguage])} version={selected} segments={segments} />
        ) : (
          <p className="rounded-lg border border-sefaria/20 bg-white p-6 text-sm text-zinc-700">
            {missingSelection ? "This version is no longer available. Choose another from the list." :
              versions.length ? "Choose a version to view its translations." : "Only translations saved in Studio appear in this library."}
          </p>
        )}
      </div>
    </>
  );
}

function VersionDetails({ version, segments }: { version: SavedVersionSummary; segments: VersionFileData["segments"] | null }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const [groupByChapter, setGroupByChapter] = useState(false);
  const [action, setAction] = useState<DraftAction | null>(null);
  const [parts, setParts] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const versionHeading = useRef<HTMLHeadingElement>(null);
  const queryText = referenceQuery(query);
  const entries = Object.entries(segments ?? {})
    .filter(([reference]) => referenceQuery(reference).includes(queryText))
    .sort(([a], [b]) => refOrder.compare(a, b));
  const chapters = new Map<string | null, TranslationEntry[]>();
  if (groupByChapter) {
    for (const entry of entries) {
      const chapter = chapterRef(entry[0]);
      const chapterEntries = chapters.get(chapter);
      if (chapterEntries) chapterEntries.push(entry);
      else chapters.set(chapter, [entry]);
    }
  }
  const groups = [...chapters].sort(([a], [b]) => {
    if (a === null) return 1;
    if (b === null) return -1;
    return refOrder.compare(a, b);
  });
  const visibleItemCount = groupByChapter ? groups.length : entries.length;
  const exportParams = new URLSearchParams({ indexTitle: version.indexTitle, actualLanguage: version.actualLanguage, format: "csv" });

  useEffect(() => {
    const modal = dialog.current;
    if (!action || !modal) return;
    if (!modal.open) modal.showModal();
    modal.querySelector<HTMLElement>(action.kind === "delete" ? "[data-keep]" : "textarea")?.focus();
  }, [action]);

  function openAction(kind: DraftAction["kind"], reference: string, original: EntryValue) {
    setError("");
    setNotice("");
    setParts(Array.isArray(original) ? [...original] : [original]);
    setAction({ kind, reference, original });
  }

  async function update(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || busy) return;
    const deleting = action.kind === "delete";
    if (!deleting && !parts.some((part) => part.trim())) {
      setError("Enter a translation or use Delete to remove it.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const replacement = deleting ? null : Array.isArray(action.original) ? parts : parts[0];
      const response = await fetch("/api/version-file", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          indexTitle: version.indexTitle,
          actualLanguage: version.actualLanguage,
          ref: action.reference,
          expected: action.original,
          replacement,
        }),
      });
      if (!response.ok) {
        const failure = await response.json().catch(() => null);
        throw new Error(failure?.error ?? "Studio couldn’t save the change.");
      }
      dialog.current?.close();
      if (deleting) versionHeading.current?.focus();
      setNotice(deleting ? `Deleted ${action.reference}.` : `Saved ${action.reference}.`);
      startRefresh(() => router.refresh());
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Studio couldn’t save the change.");
    } finally {
      setBusy(false);
    }
  }

  function renderReferences(references: TranslationEntry[]) {
    return (
      <ul className="divide-y divide-sefaria/10" aria-busy={refreshing}>
        {references.map(([reference, value]) => {
          const preview = (Array.isArray(value) ? value.join(" ") : value).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
          return (
            <li key={reference} className="p-4 sm:p-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <h3 className="font-semibold text-sefaria [overflow-wrap:anywhere]">{reference}</h3>
                  <p dir="auto" className="mt-1 line-clamp-3 text-sm leading-relaxed text-zinc-700 [overflow-wrap:anywhere]">{preview.slice(0, 500) || "No text"}{preview.length > 500 && "…"}</p>
                  {Array.isArray(value) && value.length > 1 && <p className="mt-1 text-xs text-zinc-600">{value.length} parts</p>}
                </div>
                <button type="button" aria-label={`Edit ${reference}`} className={actionStyle} disabled={refreshing} onClick={() => openAction("edit", reference, value)}>Edit</button>
              </div>
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <section aria-labelledby="version-heading" className="min-w-0 overflow-hidden rounded-lg border border-sefaria/20 bg-white">
      <div className="border-b border-sefaria/15 p-4 sm:p-6">
        <Link href="/translations" className="mb-3 inline-block text-sm font-semibold text-sefaria underline lg:hidden">All versions</Link>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 ref={versionHeading} tabIndex={-1} id="version-heading" className="font-serif text-3xl text-sefaria [overflow-wrap:anywhere]">{version.indexTitle}</h2>
            <p className="mt-1 text-sm text-zinc-700">{languageName(version.actualLanguage)} · {version.versionTitle}</p>
          </div>
          {segments && version.refCount > 0 && <a href={`/api/version-file?${exportParams}`} className={actionStyle}>Download CSV</a>}
        </div>
        {segments && (
          <div className="mt-4 flex flex-wrap items-end gap-x-5 gap-y-1">
            <search aria-label="Find a reference" className="w-full max-w-md">
              <label className="text-sm font-medium">
                Find a reference
                <input type="search" name="reference-search" value={query} onChange={(event) => { setQuery(event.target.value); setLimit(pageSize); }} placeholder="e.g. Bava Metzia 79a:2" className={inputStyle} />
              </label>
            </search>
            <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
              <input type="checkbox" checked={groupByChapter} onChange={(event) => {
                setGroupByChapter(event.target.checked);
                setLimit(pageSize);
              }} />
              Group by chapter
            </label>
          </div>
        )}
        <p role="status" className={notice ? "mt-3 text-sm font-medium text-sefaria" : "sr-only"}>{notice}</p>
      </div>
      {!segments ? (
        <p role="alert" className="p-6 text-sm text-red-800">This version couldn’t be opened. Refresh the page to try again.</p>
      ) : (
        <>
          <p role="status" className="bg-sefaria-wash px-4 py-2 text-sm text-zinc-700 sm:px-6">
            {countLabel(entries.length)}{query && ` out of ${version.refCount}`}
          </p>
          {entries.length === 0 ? (
            <p className="p-6 text-sm text-zinc-700">{query ? "No references match this search." : "This version doesn’t have any saved translations."}</p>
          ) : groupByChapter ? (
            <div className="divide-y divide-sefaria/15" role="group" aria-label="References by chapter">
              {groups.slice(0, limit).map(([chapter, references]) => (
                <details key={chapter ?? ""} open={Boolean(queryText)}>
                  <summary className="cursor-pointer px-4 py-3 font-semibold text-sefaria hover:bg-sefaria-wash focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sefaria sm:px-6">
                    <span className="ml-1 [overflow-wrap:anywhere]">{chapter ?? "Other references"}</span>
                    <span className="ml-3 text-sm font-normal text-zinc-600">{countLabel(references.length)}</span>
                  </summary>
                  <div className="border-t border-sefaria/10">{renderReferences(references)}</div>
                </details>
              ))}
            </div>
          ) : renderReferences(entries.slice(0, limit))}
          {visibleItemCount > limit && (
            <div className="border-t border-sefaria/15 p-4 sm:px-6">
              <button type="button" className={actionStyle} onClick={() => setLimit(limit + pageSize)}>{groupByChapter ? "Show more chapters" : "Show more references"}</button>
            </div>
          )}
        </>
      )}
      <dialog
        ref={dialog}
        aria-labelledby="translation-dialog-title"
        className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-2xl overflow-y-auto overscroll-contain rounded-lg border border-sefaria/25 bg-white p-5 text-zinc-900 shadow-xl backdrop:overflow-hidden backdrop:overscroll-contain backdrop:bg-sefaria/55 sm:p-6"
        onClose={() => setAction(null)}
        onCancel={(event) => { if (busy) event.preventDefault(); }}
      >
        {action && (
          <form method="post" action="/api/version-file" aria-labelledby="translation-dialog-title" onSubmit={update}>
            <h1 id="translation-dialog-title" className="font-serif text-2xl text-sefaria">{action.kind === "edit" ? "Edit translation" : "Delete translation?"}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 text-sm">
              <p className="font-semibold [overflow-wrap:anywhere]">{action.reference}</p>
              <span className="text-zinc-600">{languageName(version.actualLanguage)}</span>
              <SefariaRefLink reference={action.reference} />
            </div>
            {action.kind === "edit" ? (
              <div className="mt-4 space-y-3">
                <p className="text-sm text-zinc-700">Edit the text below. Existing inline markup is shown as text.</p>
                {parts.map((part, index) => (
                  <label key={index} className="block text-sm font-medium">
                    {parts.length === 1 ? "Translation" : `Part ${index + 1}`}
                    <textarea name={`translation-${index}`} rows={4} dir="auto" value={part} readOnly={busy}
                      className={`${inputStyle} resize-y`}
                      onChange={(event) => setParts(parts.map((text, i) => i === index ? event.target.value : text))}
                    />
                  </label>
                ))}
              </div>
            ) : (
              <p className="mt-4 text-sm leading-relaxed text-zinc-700">This removes the saved text for this reference from this local version, including all its parts. It cannot be undone.</p>
            )}
            {error && <p role="alert" className="mt-4 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
            <div className="mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-sefaria/15 pt-4">
              {action.kind === "edit" && (
                <button type="button" disabled={busy} className="mr-auto min-h-10 px-2 text-sm font-medium text-red-800 hover:underline" onClick={() => {
                  setError("");
                  setAction({ ...action, kind: "delete" });
                }}>Delete…</button>
              )}
              <button type="button" data-keep className={actionStyle} disabled={busy} onClick={() => {
                if (action.kind === "delete") {
                  setError("");
                  setAction({ ...action, kind: "edit" });
                } else {
                  dialog.current?.close();
                }
              }}>{action.kind === "delete" ? "Keep translation" : "Cancel"}</button>
              <button type="submit" disabled={busy} className={`min-h-10 rounded px-3 text-sm font-semibold text-white disabled:opacity-60 ${action.kind === "delete" ? "bg-red-800 hover:bg-red-900" : "bg-sefaria hover:bg-sefaria-hover"}`}>
                {action.kind === "delete" ? (busy ? "Deleting…" : "Delete translation") : (busy ? "Saving…" : "Save changes")}
              </button>
            </div>
          </form>
        )}
      </dialog>
    </section>
  );
}
