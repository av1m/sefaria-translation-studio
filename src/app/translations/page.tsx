import type { Metadata } from "next";
import Link from "next/link";
import { VersionFileStore } from "@/lib/version-file-store";
import { TranslationLibrary } from "./translation-library";

export const metadata: Metadata = { title: "Saved translations | Sefaria Translation Studio" };
export const dynamic = "force-dynamic";

export default async function TranslationsPage({
  searchParams,
}: {
  searchParams: Promise<{ index?: string; lang?: string }>;
}) {
  const { index, lang } = await searchParams;
  const store = new VersionFileStore();
  const catalog = await store.listSavedVersions().catch(() => null);
  const selected = catalog?.versions.find(
    (version) => version.indexTitle === index && version.actualLanguage === lang,
  );
  const version = selected
    ? await store.load(selected.indexTitle, selected.actualLanguage).catch(() => null)
    : null;

  return (
    <div className="min-h-screen bg-sefaria-wash">
      <header className="bg-sefaria text-white">
        <nav aria-label="Studio" className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-4 sm:px-8">
          <Link href="/" className="font-semibold hover:underline">Sefaria Translation Studio</Link>
          <Link href="/" className="rounded border border-white/40 px-3 py-2 text-sm hover:bg-white/10">Back to workspace</Link>
        </nav>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-8 sm:py-12">
        <div className="mb-7 border-b border-sefaria/20 pb-6">
          <h1 className="font-serif text-4xl text-sefaria sm:text-5xl">Saved translations</h1>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-zinc-700">
            Review and edit local drafts by reference, or export a version for handoff to Sefaria.
          </p>
        </div>
        {catalog ? (
          <TranslationLibrary
            versions={catalog.versions}
            unreadable={catalog.unreadable}
            selected={selected ?? null}
            segments={version?.segments ?? null}
            missingSelection={Boolean(index && lang && !selected)}
          />
        ) : (
          <p role="alert" className="rounded border border-red-200 bg-white p-4 text-red-800">
            The local translation folder couldn’t be opened. Check that Studio can read it, then refresh this page.
          </p>
        )}
      </main>
    </div>
  );
}
