import { generateDraft } from "@/lib/draft-engine";
import { resolveLlmConfig } from "@/lib/llm-config";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { ref, source, original, contextPack, llmConfig, targetLanguage } =
      body ?? {};

    if (!ref || !source) {
      return Response.json(
        { error: "Missing ref or source" },
        { status: 400 },
      );
    }

    const resolved = resolveLlmConfig(llmConfig);
    if (!resolved.config) {
      return Response.json(
        { error: resolved.error },
        { status: resolved.status ?? 500 },
      );
    }

    const result = await generateDraft({
      ref,
      source,
      original,
      contextPack: contextPack ?? {},
      targetLanguage: targetLanguage ?? "fr",
      llmConfig: resolved.config,
    });

    return Response.json({ drafts: result.drafts });
  } catch (err: unknown) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
