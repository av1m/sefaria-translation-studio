import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { generateDraft, type ContextPack } from "@/lib/draft-engine";
import { resolveLlmConfig } from "@/lib/llm-config";
import { parseRef } from "@/lib/parse-ref";
import {
  SefariaClient,
  type SefariaTextsResponse,
  type SefariaVersion,
} from "@/lib/sefaria-client";
import { normalizeTargetLanguage } from "@/lib/target-languages";
import { findVersionSegment, VersionFileStore } from "@/lib/version-file-store";

export const dynamic = "force-dynamic";

type Glossary = Record<string, string>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isSourceLang(lang: string): boolean {
  return ["he", "arc", "yi"].includes(lang);
}

function hasContent(text: string | string[]): boolean {
  if (Array.isArray(text)) return text.some((part) => part.length > 0);
  return typeof text === "string" && text.length > 0;
}

function getComments(version: SefariaVersion): string[] {
  return Array.isArray(version.text) ? [...version.text] : [version.text];
}

function draftsFromValue(value: string | string[]): string[] {
  return Array.isArray(value) ? [...value] : [value];
}

function extractPreviousRef(prev: unknown): string | null {
  if (typeof prev === "string") return prev.trim() || null;
  const rec = asRecord(prev);
  if (rec && typeof rec.ref === "string" && rec.ref.trim()) {
    return rec.ref.trim();
  }
  return null;
}

async function loadGlossary(): Promise<Glossary> {
  try {
    const raw = await readFile(
      join(process.cwd(), "src", "data", "glossary.json"),
      "utf-8",
    );
    const parsed = asRecord(JSON.parse(raw));
    if (!parsed) return {};
    const glossary: Glossary = {};
    for (const [source, french] of Object.entries(parsed)) {
      if (typeof french === "string") glossary[source] = french;
    }
    return glossary;
  } catch {
    return {};
  }
}

async function buildPreviousSegments(
  client: SefariaClient,
  texts: SefariaTextsResponse,
  targetLanguage: string,
): Promise<string[] | undefined> {
  const prevRef = extractPreviousRef(texts.prev);
  if (!prevRef) return undefined;
  try {
    const prev = await client.getTexts(prevRef, targetLanguage);
    const sourceVersions = prev.versions.filter(
      (version) =>
        isSourceLang(version.actualLanguage) && hasContent(version.text),
    );
    const primary =
      sourceVersions.find((version) => version.isPrimary || version.isSource) ??
      sourceVersions[0];
    if (!primary) return undefined;
    return getComments(primary);
  } catch {
    return undefined;
  }
}

function routeError(message: string, status: number): Response {
  return Response.json({ error: message }, { status });
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return routeError("Invalid JSON body", 400);
  }
  const input = asRecord(body);
  if (!input) return routeError("Invalid JSON body", 400);

  const rawRef = typeof input.ref === "string" ? input.ref.trim() : "";
  if (!rawRef) return routeError("Missing ref", 400);
  const targetLanguage = normalizeTargetLanguage(input.targetLanguage);
  let parsed: ReturnType<typeof parseRef>;
  try {
    parsed = parseRef(rawRef);
  } catch {
    return routeError("Invalid ref", 400);
  }
  if (!parsed.ref) return routeError("Missing ref", 400);

  try {
    return await translateRequest(input, parsed, targetLanguage);
  } catch (err: unknown) {
    return routeError(err instanceof Error ? err.message : String(err), 500);
  }
}

async function translateRequest(
  input: Record<string, unknown>,
  parsed: ReturnType<typeof parseRef>,
  targetLanguage: string,
) {
  const store = new VersionFileStore();
  const existingData = await store.load(parsed.indexTitle, targetLanguage);
  const existingLocal = findVersionSegment(existingData?.segments, parsed.ref);
  if (existingLocal !== undefined) {
    return Response.json({
      success: true,
      alreadyExists: true,
      ref: parsed.ref,
      indexTitle: existingData?.indexTitle || parsed.indexTitle,
      targetLanguage,
      drafts: draftsFromValue(existingLocal),
    });
  }

  const resolved = resolveLlmConfig(input.llmConfig);
  if (!resolved.config) {
    return routeError(
      resolved.error || "Invalid LLM configuration",
      resolved.status ?? 500,
    );
  }
  const config = resolved.config;

  const client = new SefariaClient();
  let texts: SefariaTextsResponse;
  try {
    texts = await client.getTexts(parsed.ref, targetLanguage);
  } catch (err: unknown) {
    return routeError(err instanceof Error ? err.message : String(err), 502);
  }

  const canonicalRef = texts.ref ? parseRef(texts.ref).ref : parsed.ref;
  const indexTitle = texts.indexTitle || existingData?.indexTitle || parsed.indexTitle;
  const canonicalData = indexTitle === parsed.indexTitle
    ? existingData
    : await store.load(indexTitle, targetLanguage);
  const canonicalExisting = findVersionSegment(canonicalData?.segments, canonicalRef);
  // Earlier Studio saves may have grouped this Ref under the guessed Index.
  const legacyExisting = canonicalExisting === undefined && canonicalData !== existingData
    ? findVersionSegment(existingData?.segments, canonicalRef)
    : undefined;
  const savedDraft = canonicalExisting ?? legacyExisting;
  if (savedDraft !== undefined) {
    return Response.json({
      success: true,
      alreadyExists: true,
      ref: canonicalRef,
      indexTitle: canonicalExisting !== undefined
        ? canonicalData?.indexTitle || indexTitle
        : existingData?.indexTitle || parsed.indexTitle,
      targetLanguage,
      drafts: draftsFromValue(savedDraft),
    });
  }

  const sourceVersions = texts.versions.filter(
    (version) =>
      isSourceLang(version.actualLanguage) && hasContent(version.text),
  );
  const primary =
    sourceVersions.find((version) => version.isPrimary || version.isSource) ??
    sourceVersions[0];
  if (!primary) {
    return routeError(
      "No source version (Hebrew/Aramaic/Yiddish) found for this Ref.",
      422,
    );
  }

  const helper =
    texts.versions.find(
      (version) =>
        version.actualLanguage === "en" && hasContent(version.text),
    ) ?? null;
  const primaryTexts = getComments(primary);
  const helperTexts = helper ? getComments(helper) : [];
  const useEnglishAsSource =
    !!helper && helperTexts.some((part) => part.trim() !== "");
  const source = useEnglishAsSource ? helperTexts : primaryTexts;
  const original = useEnglishAsSource ? primaryTexts : undefined;

  const contextPack: ContextPack = {};
  const previousSegments = await buildPreviousSegments(
    client,
    texts,
    targetLanguage,
  );
  if (previousSegments && previousSegments.length > 0) {
    contextPack.previousSegments = previousSegments;
  }

  if (targetLanguage === "fr") {
    const glossary = await loadGlossary();
    const sourceText = primaryTexts.join(" ");
    const matched = Object.entries(glossary)
      .filter(([term]) => term && sourceText.includes(term))
      .map(([term, french]) => ({ source: term, french }));
    if (matched.length > 0) contextPack.glossary = matched;
  }

  let drafts: string[];
  try {
    const result = await generateDraft({
      ref: canonicalRef,
      source,
      ...(original ? { original } : {}),
      contextPack,
      targetLanguage,
      llmConfig: config,
    });
    drafts = result.drafts;
  } catch (err: unknown) {
    return routeError(err instanceof Error ? err.message : String(err), 502);
  }

  const value = typeof primary.text === "string" && drafts.length === 1 ? drafts[0] : drafts;
  const saved = await store.save(indexTitle, canonicalRef, value, targetLanguage);

  return Response.json({
    success: true,
    alreadyExists: !saved.inserted,
    ref: canonicalRef,
    indexTitle,
    targetLanguage,
    drafts: draftsFromValue(saved.value),
    ...(saved.inserted ? { saved: true } : {}),
  });
}
