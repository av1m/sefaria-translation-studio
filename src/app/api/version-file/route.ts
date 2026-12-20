import { NextRequest } from "next/server";
import { isVersionSegment, VersionFileStore } from "@/lib/version-file-store";

export async function GET(request: NextRequest) {
  const indexTitle = request.nextUrl.searchParams.get("indexTitle");
  if (!indexTitle) {
    return Response.json({ error: "Missing indexTitle" }, { status: 400 });
  }

  const actualLanguage =
    request.nextUrl.searchParams.get("actualLanguage") ?? "fr";

  const format = request.nextUrl.searchParams.get("format");
  const store = new VersionFileStore();

  try {
    if (format === "csv") {
      const csv = await store.exportCSV(indexTitle, actualLanguage);
      if (!csv) {
        return Response.json({ error: "Not found" }, { status: 404 });
      }
      const filename = encodeURIComponent(`${indexTitle} [${actualLanguage}].csv`)
        .replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16)}`);
      return new Response(csv, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename*=UTF-8''${filename}`,
        },
      });
    }

    const data = await store.load(indexTitle, actualLanguage);
    if (!data) {
      return Response.json({ error: "Not found" }, { status: 404 });
    }
    return Response.json(data);
  } catch (err: unknown) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const { indexTitle, ref, drafts, actualLanguage } = await request.json();

    if (typeof indexTitle !== "string" || !indexTitle.trim() ||
      typeof ref !== "string" || !ref.trim() ||
      typeof actualLanguage !== "string" || !actualLanguage.trim() ||
      !drafts || !isVersionSegment(drafts)) {
      return Response.json(
        { error: "Missing or invalid indexTitle, ref, drafts, or actualLanguage" },
        { status: 400 },
      );
    }

    await new VersionFileStore().save(indexTitle, ref, drafts, actualLanguage);
    return Response.json({ success: true });
  } catch (err: unknown) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return Response.json({ error: "Expected a JSON request." }, { status: 415 });
  }
  const body = await request.json().catch(() => null);
  const { indexTitle, actualLanguage, ref, expected, replacement } = body ?? {};
  if (typeof indexTitle !== "string" || !indexTitle.trim() ||
    typeof actualLanguage !== "string" || !actualLanguage.trim() ||
    typeof ref !== "string" || !ref.trim() || !isVersionSegment(expected) ||
    (replacement !== null && (!isVersionSegment(replacement) ||
      !(Array.isArray(replacement) ? replacement.some((part) => part.trim()) : replacement.trim())))) {
    return Response.json({ error: "Enter a translation or use Delete to remove it." }, { status: 400 });
  }

  try {
    const result = await new VersionFileStore().updateSegment(indexTitle, actualLanguage, ref, expected, replacement);
    switch (result) {
      case "updated":
        return Response.json({ success: true });
      case "missing":
        return Response.json({ error: "This translation no longer exists. Refresh the page." }, { status: 404 });
      case "conflict":
        return Response.json({ error: "This translation changed since you opened it. Copy any edits you want to keep, then refresh." }, { status: 409 });
      case "invalid":
        return Response.json({ error: "The translation must keep its original number of parts." }, { status: 400 });
    }
  } catch (err: unknown) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
