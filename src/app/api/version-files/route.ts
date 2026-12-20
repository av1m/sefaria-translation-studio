import { createHash } from "node:crypto";
import { VersionFileStore } from "@/lib/version-file-store";

export const dynamic = "force-dynamic";

/**
 * Lists the local Studio Version folder (data/versions, or STUDIO_VERSIONS_DIR)
 * with file contents so the Chrome extension can mirror it without manual upload.
 */
export async function GET(request: Request) {
  try {
    const listing = await new VersionFileStore().list();
    const body = JSON.stringify(listing);
    const etag = `"${createHash("sha256").update(body).digest("base64url")}"`;
    const headers = {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-cache",
      ETag: etag,
    };
    const validators = request.headers.get("if-none-match")?.split(",") ?? [];
    if (validators.some((tag) => tag.trim() === "*" || tag.trim().replace(/^W\//, "") === etag)) {
      return new Response(null, { status: 304, headers });
    }
    return new Response(body, { headers });
  } catch (err: unknown) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
