export interface ContextPack {
  previousSegments?: string[];
  helpers?: { lang: string; text: string | string[] }[];
  glossary?: { source: string; french: string }[];
  notes?: string;
}

export interface DraftRequest {
  ref: string;
  source: string | string[];
  original?: string | string[];
  contextPack: ContextPack;
  targetLanguage: string; // actualLanguage (e.g. "fr", "es", ...)
  llmConfig: {
    provider: string;
    model: string;
    apiKey: string;
  };
}

export interface DraftResult {
  ref: string;
  drafts: string[];
}

export interface LlmMessage {
  system: string;
  user: string;
}

export type LlmCaller = (
  messages: LlmMessage,
  config: DraftRequest["llmConfig"],
) => Promise<string>;

const TARGET_LANGUAGE_NAMES: Record<string, string> = {
  fr: "French",
  es: "Spanish",
  de: "German",
  it: "Italian",
  pt: "Portuguese",
};

function getTargetLanguageName(actualLanguage: string): string {
  return TARGET_LANGUAGE_NAMES[actualLanguage] ?? actualLanguage;
}

function buildSystemPrompt(opts: {
  targetLanguageName: string;
  includeGlossaryRule: boolean;
}): string {
  const { targetLanguageName, includeGlossaryRule } = opts;
  return `You are translating a single segment of a Jewish source text into ${targetLanguageName}.
Translate ONLY the contents of <source>. Output only the ${targetLanguageName} translation,
with no preamble, no quotation of the source, and no other languages.

Rules:
- <source> is the text to translate. It may be English (a scholarly rendering)
  or Hebrew/Aramaic (the original).
- When <source> is English, translate it faithfully into ${targetLanguageName}. Use <original>
  (the Hebrew/Aramaic) to verify transliterations, proper nouns, and technical
  terms, but follow the English structure and meaning.
- When <source> is Hebrew/Aramaic, use <reference> (English) to resolve
  ambiguity. If <reference> interprets or expands beyond <source>, follow <source>.
- <context> and <upcoming> are neighboring segments. Use them only for
  pronouns, gender, deixis, and lexical consistency. Do not translate them
  and do not leak their content into the output.
${includeGlossaryRule ? `- <glossary> terms that appear in <source> must be used in the ${targetLanguageName}.` : ""}
- <notes> are translator constraints (style, names, register). Obey them.
- Do not add midrash, explanation, or missing words that are not implied by <source>.
- Reproduce HTML markup (bold, italic) from the source. NEVER invent new HTML tags.`;
}

export function assemblePrompt(
  source: string,
  contextPack: ContextPack,
  ref: string,
  original?: string,
  targetLanguage: string = "fr",
): LlmMessage {
  const parts: string[] = [];
  const sourceLang = original ? "en" : "he";
  const targetLanguageName = getTargetLanguageName(targetLanguage);
  const includeGlossaryRule =
    !!contextPack.glossary && contextPack.glossary.length > 0;

  parts.push(
    `<task>Translate <source> into ${targetLanguageName}.</task>`,
  );

  if (contextPack.notes) {
    parts.push(`\n<notes>\n${contextPack.notes}\n</notes>`);
  }

  if (contextPack.glossary && contextPack.glossary.length > 0) {
    const lines = contextPack.glossary
      .map((g) => `${g.source} → ${g.french}`)
      .join("\n");
    parts.push(`\n<glossary>\n${lines}\n</glossary>`);
  }

  if (contextPack.previousSegments && contextPack.previousSegments.length > 0) {
    const prev = contextPack.previousSegments.join("\n");
    parts.push(
      `\n<context xml:lang="he" role="previous" do_not_translate="true">\n${prev}\n</context>`,
    );
  }

  parts.push(
    `\n<source xml:lang="${sourceLang}" ref="${ref}">\n${source}\n</source>`,
  );

  if (original) {
    parts.push(
      `\n<original xml:lang="he" role="verify" do_not_translate="true">\n${original}\n</original>`,
    );
  }

  if (contextPack.helpers && contextPack.helpers.length > 0) {
    for (const helper of contextPack.helpers) {
      if (original && helper.lang === "en") continue;
      const text = Array.isArray(helper.text)
        ? helper.text.join("\n")
        : helper.text;
      parts.push(
        `\n<reference xml:lang="${helper.lang}" role="helper" do_not_translate="true">\n${text}\n</reference>`,
      );
    }
  }

  const system = buildSystemPrompt({
    targetLanguageName,
    includeGlossaryRule,
  });

  return { system, user: parts.join("\n") };
}

function errorDetail(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  const error = record.error;
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const message = (error as Record<string, unknown>).message;
    if (typeof message === "string") return message;
  }
  if (typeof record.message === "string") return record.message;
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;
}

async function parseResponse(res: Response, provider: string): Promise<unknown> {
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const detail = errorDetail(data) || `HTTP ${res.status}`;
    throw new Error(`${provider} API error: ${detail}`);
  }
  if (!data) throw new Error(`${provider} API returned an empty response`);
  return data;
}

function joinText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .map((part) => {
      if (typeof part === "string") return part;
      const record = asRecord(part);
      if (record?.thought === true) return "";
      const text = record?.text;
      return typeof text === "string" ? text : "";
    })
    .join("");
}

function requireText(text: string, provider: string): string {
  const trimmed = text.trim();
  if (!trimmed) throw new Error(`${provider} API returned no text`);
  return trimmed;
}

function chatCompletionText(data: unknown, provider: string): string {
  const choices = asRecord(data)?.choices;
  const first = Array.isArray(choices) ? asRecord(choices[0]) : null;
  const message = asRecord(first?.message);
  return requireText(joinText(message?.content), provider);
}

export const defaultLlmCaller: LlmCaller = async (messages, config) => {
  if (config.provider === "openai") {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages: [
          { role: "system", content: messages.system },
          { role: "user", content: messages.user },
        ],
      }),
    });
    return chatCompletionText(await parseResponse(res, "OpenAI"), "OpenAI");
  }

  if (config.provider === "anthropic") {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": config.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: config.model,
        max_tokens: 4096,
        system: messages.system,
        messages: [{ role: "user", content: messages.user }],
      }),
    });
    const data = await parseResponse(res, "Anthropic");
    return requireText(joinText(asRecord(data)?.content), "Anthropic");
  }

  if (config.provider === "gemini") {
    const model = config.model.replace(/^models\//, "");
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": config.apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: messages.system }] },
          contents: [{ role: "user", parts: [{ text: messages.user }] }],
          generationConfig: { maxOutputTokens: 8192 },
        }),
      },
    );
    const data = asRecord(await parseResponse(res, "Gemini"));
    const candidates = data?.candidates;
    const first = Array.isArray(candidates) ? asRecord(candidates[0]) : null;
    const content = asRecord(first?.content);
    return requireText(joinText(content?.parts), "Gemini");
  }

  if (config.provider === "openrouter") {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
        "X-Title": "Sefaria Translation Studio",
      },
      body: JSON.stringify({
        model: config.model,
        messages: [
          { role: "system", content: messages.system },
          { role: "user", content: messages.user },
        ],
      }),
    });
    return chatCompletionText(
      await parseResponse(res, "OpenRouter"),
      "OpenRouter",
    );
  }

  throw new Error(`Unsupported provider: ${config.provider}`);
};

export async function generateDraft(
  request: DraftRequest,
  llmCaller: LlmCaller = defaultLlmCaller,
): Promise<DraftResult> {
  const sources = Array.isArray(request.source)
    ? request.source
    : [request.source];
  const originals = request.original
    ? Array.isArray(request.original)
      ? request.original
      : [request.original]
    : undefined;

  const drafts: string[] = [];
  for (let i = 0; i < sources.length; i++) {
    const prompt = assemblePrompt(
      sources[i],
      request.contextPack,
      request.ref,
      originals?.[i],
      request.targetLanguage,
    );
    const result = await llmCaller(prompt, request.llmConfig);
    drafts.push(result);
  }

  return { ref: request.ref, drafts };
}
