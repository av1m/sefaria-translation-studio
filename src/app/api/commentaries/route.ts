import {
  collectCommentaries,
  JsonSizeError,
  MAX_ROOTS,
  normalizeCommentaryRef,
  readBoundedJson,
} from "@/lib/sefaria-commentaries";
import {
  MAX_COMMENTARY_DEPTH,
  MAX_COMMENTARY_WORKS,
} from "@/lib/commentary-types";

const MAX_ACTIVE_EXPORTS = 3;
let activeExports = 0;

export async function POST(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return Response.json({ error: "Expected a JSON request." }, { status: 415 });
  }
  let body: {
    refs?: unknown;
    includeNested?: unknown;
    maxDepth?: unknown;
    works?: unknown;
  } | null;
  try {
    body = (await readBoundedJson(request.body, 2 * 1024 * 1024)) as typeof body;
  } catch (error) {
    return error instanceof JsonSizeError
      ? Response.json({ error: "Commentary request is too large." }, { status: 413 })
      : Response.json({ error: "Invalid JSON request." }, { status: 400 });
  }
  const validWorks = body?.works === undefined || (
    Array.isArray(body.works) &&
    body.works.length >= 1 &&
    body.works.length <= MAX_COMMENTARY_WORKS &&
    body.works.every((work) =>
      typeof work === "string" &&
      work.trim().length >= 1 &&
      work.trim().length <= 120 &&
      !/[\p{Cc}\p{Cs}]/u.test(work)
    )
  );
  const maxDepth = body?.maxDepth === undefined
    ? (body?.includeNested === false ? 1 : MAX_COMMENTARY_DEPTH)
    : body.maxDepth;
  if (
    !Array.isArray(body?.refs) || body.refs.length < 1 || body.refs.length > MAX_ROOTS ||
    (body.includeNested !== undefined && typeof body.includeNested !== "boolean") ||
    !Number.isInteger(maxDepth) || (maxDepth as number) < 1 || (maxDepth as number) > MAX_COMMENTARY_DEPTH ||
    !validWorks
  ) {
    return Response.json({
      error: `Provide 1–${MAX_ROOTS} Sefaria refs, optional includeNested/maxDepth (1–${MAX_COMMENTARY_DEPTH}) and up to ${MAX_COMMENTARY_WORKS} commentary work names.`,
    }, { status: 400 });
  }
  const refs = new Map<string, string>();
  for (const value of body.refs) {
    const ref = normalizeCommentaryRef(value);
    if (!ref) return Response.json({ error: "Invalid Sefaria ref." }, { status: 400 });
    refs.set(ref.toLowerCase(), ref);
  }
  const works = body.works === undefined
    ? undefined
    : [...new Set((body.works as string[]).map((work) => work.trim()))];
  if (activeExports >= MAX_ACTIVE_EXPORTS) {
    return Response.json({ error: "Commentary exports are busy. Try again shortly." }, {
      status: 429,
      headers: { "Retry-After": "5" },
    });
  }

  activeExports++;
  const abort = new AbortController();
  const events = collectCommentaries(
    [...refs.values()],
    { maxDepth: maxDepth as number, ...(works ? { works } : {}) },
    abort.signal,
  );
  const encoder = new TextEncoder();
  let released = false;
  let cancelled = false;

  function release() {
    if (released) return;
    released = true;
    activeExports--;
    request.signal.removeEventListener("abort", onAbort);
  }
  function onAbort() {
    abort.abort();
    void events.return(undefined).finally(release).catch(() => {});
  }
  request.signal.addEventListener("abort", onAbort, { once: true });
  if (request.signal.aborted) onAbort();

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await events.next();
        if (cancelled) return;
        if (next.done || abort.signal.aborted) {
          release();
          controller.close();
        } else {
          controller.enqueue(encoder.encode(`${JSON.stringify(next.value)}\n`));
        }
      } catch (error) {
        release();
        if (cancelled) return;
        if (abort.signal.aborted) controller.close();
        else controller.error(error);
      }
    },
    async cancel() {
      cancelled = true;
      abort.abort();
      try {
        await events.return(undefined);
      } finally {
        release();
      }
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
