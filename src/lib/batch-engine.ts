import {
  assemblePrompt,
  type ContextPack,
  type LlmMessage,
} from "./draft-engine";
import type { LlmProvider } from "./llm-providers";
import type {
  BatchCounts,
  BatchItemInput,
  BatchItemResult,
  BatchJob,
  BatchJobItem,
  BatchJobStatus,
  BatchJobSummary,
  BatchRequestMapping,
  BatchResultEntry,
} from "./batch-types";

export class BatchUnavailableError extends Error {
  readonly code = "BATCH_UNAVAILABLE";

  constructor(message: string) {
    super(message);
    this.name = "BatchUnavailableError";
  }
}

export class BatchProviderError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "BatchProviderError";
    this.status = status;
  }
}

export interface BatchRequestPlan {
  customId: string;
  itemIndex: number;
  partIndex: number;
  messages: LlmMessage;
}

export interface PreparedBatch {
  items: BatchJobItem[];
  requests: BatchRequestPlan[];
  mapping: BatchRequestMapping[];
}

export interface ProviderBatchState {
  providerBatchId: string;
  status: BatchJobStatus;
  counts: BatchCounts;
  error?: string;
}

export interface ProviderBatchResult {
  customId: string;
  text?: string;
  error?: string;
}

export interface SubmitBatchOptions {
  provider: LlmProvider;
  model: string;
  apiKey: string;
  requests: BatchRequestPlan[];
  displayName?: string;
  fetchImpl?: typeof fetch;
}

export interface PollBatchOptions {
  provider: LlmProvider;
  apiKey: string;
  providerBatchId: string;
  cancelRequested?: boolean;
  fetchImpl?: typeof fetch;
}

export interface FetchResultsOptions {
  provider: LlmProvider;
  apiKey: string;
  providerBatchId: string;
  customIds?: string[];
  fetchImpl?: typeof fetch;
}

export interface CancelBatchOptions {
  provider: LlmProvider;
  apiKey: string;
  providerBatchId: string;
  fetchImpl?: typeof fetch;
}

const FIRST_BATCH_STATUSES: BatchJobStatus[] = [
  "submitted",
  "processing",
  "cancelling",
  "completed",
  "failed",
  "cancelled",
  "expired",
];

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function numberOr(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function errorDetail(data: unknown, fallback: string): string {
  if (data == null) return fallback;
  if (typeof data === "string") {
    const trimmed = data.trim();
    return trimmed ? trimmed.slice(0, 500) : fallback;
  }
  const rec = asRecord(data);
  if (!rec) return fallback;

  const error = rec.error;
  if (typeof error === "string" && error.trim()) return error.trim();
  const errorRec = asRecord(error);
  if (errorRec) {
    const message = asString(errorRec.message);
    if (message) return message;
    const type = asString(errorRec.type);
    if (type) return type;
  }

  if (typeof rec.message === "string" && rec.message.trim()) {
    return rec.message.trim();
  }
  if (typeof rec.detail === "string" && rec.detail.trim()) {
    return rec.detail.trim();
  }

  // OpenAI batch validation errors: { errors: { data: [{ message }] } }
  const errors = asRecord(rec.errors);
  const errorList = Array.isArray(rec.errors)
    ? rec.errors
    : errors && Array.isArray(errors.data)
      ? errors.data
      : null;
  if (errorList) {
    for (const item of errorList) {
      const itemRec = asRecord(item);
      const message =
        (itemRec && asString(itemRec.message)) ||
        (typeof item === "string" ? item : null);
      if (message) return message;
    }
  }

  return fallback;
}

async function readResponseBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

const UNAVAILABLE_STATUSES = new Set([400, 404, 405, 501]);

async function providerFetch(
  fetchImpl: typeof fetch,
  provider: string,
  url: string,
  init: RequestInit,
  options: { allowUnavailable?: boolean } = {},
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchImpl(url, init);
  } catch (err) {
    throw new BatchProviderError(
      `${provider} batch API network error: ${errorMessage(err)}`,
    );
  }
  const data = await readResponseBody(res);
  if (!res.ok) {
    const detail = errorDetail(data, `HTTP ${res.status}`);
    const message = `${provider} batch API error: ${detail}`;
    if (options.allowUnavailable && UNAVAILABLE_STATUSES.has(res.status)) {
      throw new BatchUnavailableError(message);
    }
    throw new BatchProviderError(message, res.status);
  }
  if (data == null) {
    throw new BatchProviderError(`${provider} API returned an empty response`);
  }
  return data;
}

async function providerFetchText(
  fetchImpl: typeof fetch,
  provider: string,
  url: string,
  init: RequestInit,
): Promise<string> {
  let res: Response;
  try {
    res = await fetchImpl(url, init);
  } catch (err) {
    throw new BatchProviderError(
      `${provider} batch API network error: ${errorMessage(err)}`,
    );
  }
  const text = await res.text();
  if (!res.ok) {
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    throw new BatchProviderError(
      `${provider} batch API error: ${errorDetail(data, `HTTP ${res.status}`)}`,
      res.status,
    );
  }
  return text;
}

function parseJsonl(text: string): unknown[] {
  const values: unknown[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      values.push(JSON.parse(trimmed) as unknown);
    } catch {
      // Ignore malformed lines; providers should emit valid JSONL.
    }
  }
  return values;
}

function contentText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .map((part) => {
      if (typeof part === "string") return part;
      const rec = asRecord(part);
      if (!rec) return "";
      if (rec.thought === true || rec.type === "thinking") return "";
      return typeof rec.text === "string" ? rec.text : "";
    })
    .join("");
}

/** Extract text from an OpenAI/OpenRouter chat-completions or Responses body. */
function chatTextFromBody(body: unknown): string | null {
  const rec = asRecord(body);
  if (!rec) return null;

  const choices = rec.choices;
  if (Array.isArray(choices) && choices.length > 0) {
    const first = asRecord(choices[0]);
    const message = asRecord(first?.message);
    const text = contentText(message?.content).trim();
    if (text) return text;
  }

  const output = rec.output;
  if (Array.isArray(output)) {
    const bits: string[] = [];
    for (const item of output) {
      const itemRec = asRecord(item);
      if (!itemRec) continue;
      if (itemRec.type && itemRec.type !== "message") continue;
      const content = itemRec.content;
      if (Array.isArray(content)) {
        for (const part of content) {
          const partRec = asRecord(part);
          if (partRec && typeof partRec.text === "string") {
            bits.push(partRec.text);
          }
        }
      } else if (typeof content === "string") {
        bits.push(content);
      }
    }
    const text = bits.join("").trim();
    if (text) return text;
  }

  return null;
}

export function normalizeBatchCounts(
  counts: BatchCounts,
  total: number,
): BatchCounts {
  return {
    total: counts.total > 0 ? counts.total : total,
    completed: counts.completed,
    failed: counts.failed,
    ...(counts.processing != null ? { processing: counts.processing } : {}),
    ...(counts.canceled != null ? { canceled: counts.canceled } : {}),
    ...(counts.expired != null ? { expired: counts.expired } : {}),
  };
}

function normalizeParts(value: string | string[]): string[] {
  return Array.isArray(value) ? value.slice() : [value];
}

/**
 * Turn chapter/book items into one LLM request per source part, using the same
 * prompt assembly as synchronous drafting.
 */
export function prepareBatch(items: BatchItemInput[]): PreparedBatch {
  const normalizedItems: BatchJobItem[] = [];
  const requests: BatchRequestPlan[] = [];
  const mapping: BatchRequestMapping[] = [];

  items.forEach((item, itemIndex) => {
    const source = normalizeParts(item.source);
    const original = item.original
      ? normalizeParts(item.original)
      : undefined;
    const contextPack: ContextPack = item.contextPack ?? {};
    normalizedItems.push({
      ref: item.ref,
      ...(item.indexTitle ? { indexTitle: item.indexTitle } : {}),
      source,
      ...(original ? { original } : {}),
      contextPack,
      targetLanguage: item.targetLanguage,
    });

    source.forEach((part, partIndex) => {
      const customId = `r${itemIndex}_${partIndex}`;
      const messages = assemblePrompt(
        part,
        contextPack,
        item.ref,
        original?.[partIndex],
        item.targetLanguage,
      );
      requests.push({ customId, itemIndex, partIndex, messages });
      mapping.push({ customId, itemIndex, partIndex });
    });
  });

  return { items: normalizedItems, requests, mapping };
}

/* ------------------------------------------------------------------ */
/* OpenAI Batch API                                                    */
/* ------------------------------------------------------------------ */

function openAiHeaders(apiKey: string, json = false): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    ...(json ? { "Content-Type": "application/json" } : {}),
  };
}

function openAiBatchJsonl(
  requests: BatchRequestPlan[],
  model: string,
): string {
  return (
    requests
      .map((request) =>
        JSON.stringify({
          custom_id: request.customId,
          method: "POST",
          url: "/v1/chat/completions",
          body: {
            model,
            messages: [
              { role: "system", content: request.messages.system },
              { role: "user", content: request.messages.user },
            ],
          },
        }),
      )
      .join("\n") + "\n"
  );
}

function normalizeOpenAiBatch(data: unknown): ProviderBatchState {
  const rec = asRecord(data) ?? {};
  const raw = String(rec.status ?? "").toLowerCase();
  let status: BatchJobStatus = "processing";
  if (raw === "completed") status = "completed";
  else if (raw === "failed") status = "failed";
  else if (raw === "expired") status = "expired";
  else if (raw === "cancelled") status = "cancelled";
  else if (raw === "cancelling") status = "cancelling";
  else if (raw === "validating") status = "submitted";
  else if (raw === "in_progress" || raw === "finalizing") status = "processing";

  const countsRec = asRecord(rec.request_counts) ?? {};
  const counts: BatchCounts = {
    total: numberOr(countsRec.total, 0),
    completed: numberOr(countsRec.completed, 0),
    failed: numberOr(countsRec.failed, 0),
  };
  const error =
    status === "failed" || status === "expired"
      ? errorDetail(rec, status === "failed" ? "OpenAI batch failed" : "OpenAI batch expired")
      : undefined;

  return {
    providerBatchId: asString(rec.id) ?? "",
    status,
    counts,
    ...(error ? { error } : {}),
  };
}

async function submitOpenAiBatch(
  options: SubmitBatchOptions,
  fetchImpl: typeof fetch,
): Promise<ProviderBatchState> {
  const jsonl = openAiBatchJsonl(options.requests, options.model);
  const form = new FormData();
  form.append("purpose", "batch");
  form.append(
    "file",
    new Blob([jsonl], { type: "application/jsonl" }),
    "sefaria-translation-studio.jsonl",
  );
  const fileData = await providerFetch(
    fetchImpl,
    "OpenAI",
    "https://api.openai.com/v1/files",
    {
      method: "POST",
      headers: openAiHeaders(options.apiKey),
      body: form,
    },
    { allowUnavailable: true },
  );
  const inputFileId = asString(asRecord(fileData)?.id);
  if (!inputFileId) {
    throw new BatchProviderError("OpenAI file upload returned no file id");
  }

  const batchData = await providerFetch(
    fetchImpl,
    "OpenAI",
    "https://api.openai.com/v1/batches",
    {
      method: "POST",
      headers: openAiHeaders(options.apiKey, true),
      body: JSON.stringify({
        input_file_id: inputFileId,
        endpoint: "/v1/chat/completions",
        completion_window: "24h",
        metadata: { source: "sefaria-translation-studio" },
      }),
    },
    { allowUnavailable: true },
  );
  return normalizeOpenAiBatch(batchData);
}

async function pollOpenAiBatch(
  options: PollBatchOptions,
  fetchImpl: typeof fetch,
): Promise<ProviderBatchState> {
  const data = await providerFetch(
    fetchImpl,
    "OpenAI",
    `https://api.openai.com/v1/batches/${encodeURIComponent(options.providerBatchId)}`,
    { method: "GET", headers: openAiHeaders(options.apiKey) },
  );
  return normalizeOpenAiBatch(data);
}

function parseOpenAiResultLines(text: string): ProviderBatchResult[] {
  const results: ProviderBatchResult[] = [];
  for (const line of parseJsonl(text)) {
    const rec = asRecord(line);
    if (!rec) continue;
    const customId = asString(rec.custom_id);
    if (!customId) continue;

    if (rec.error) {
      results.push({
        customId,
        error: errorDetail(rec, "OpenAI request failed"),
      });
      continue;
    }
    const response = asRecord(rec.response);
    const statusCode = numberOr(response?.status_code, 200);
    const body = response?.body;
    if (statusCode >= 400) {
      results.push({
        customId,
        error: errorDetail(body, `HTTP ${statusCode}`),
      });
      continue;
    }
    const extracted = chatTextFromBody(body);
    if (!extracted) {
      results.push({ customId, error: "OpenAI API returned no text" });
      continue;
    }
    results.push({ customId, text: extracted });
  }
  return results;
}

async function fetchOpenAiResults(
  options: FetchResultsOptions,
  fetchImpl: typeof fetch,
): Promise<ProviderBatchResult[]> {
  const batch = await providerFetch(
    fetchImpl,
    "OpenAI",
    `https://api.openai.com/v1/batches/${encodeURIComponent(options.providerBatchId)}`,
    { method: "GET", headers: openAiHeaders(options.apiKey) },
  );
  const rec = asRecord(batch) ?? {};
  const fileIds: string[] = [];
  const outputFileId = asString(rec.output_file_id);
  const errorFileId = asString(rec.error_file_id);
  if (outputFileId) fileIds.push(outputFileId);
  if (errorFileId && errorFileId !== outputFileId) fileIds.push(errorFileId);

  const results: ProviderBatchResult[] = [];
  for (const fileId of fileIds) {
    const text = await providerFetchText(
      fetchImpl,
      "OpenAI",
      `https://api.openai.com/v1/files/${encodeURIComponent(fileId)}/content`,
      { method: "GET", headers: openAiHeaders(options.apiKey) },
    );
    results.push(...parseOpenAiResultLines(text));
  }
  return results;
}

async function cancelOpenAiBatch(
  options: CancelBatchOptions,
  fetchImpl: typeof fetch,
): Promise<ProviderBatchState> {
  const data = await providerFetch(
    fetchImpl,
    "OpenAI",
    `https://api.openai.com/v1/batches/${encodeURIComponent(options.providerBatchId)}/cancel`,
    { method: "POST", headers: openAiHeaders(options.apiKey) },
  );
  return normalizeOpenAiBatch(data);
}

/* ------------------------------------------------------------------ */
/* Anthropic Message Batches API                                      */
/* ------------------------------------------------------------------ */

function anthropicHeaders(
  apiKey: string,
  json = false,
): Record<string, string> {
  return {
    "x-api-key": apiKey,
    "anthropic-version": "2023-06-01",
    ...(json ? { "Content-Type": "application/json" } : {}),
  };
}

function normalizeAnthropicBatch(
  data: unknown,
  cancelRequested = false,
): ProviderBatchState {
  const rec = asRecord(data) ?? {};
  const raw = String(rec.processing_status ?? "").toLowerCase();
  const countsRec = asRecord(rec.request_counts) ?? {};
  const processing = numberOr(countsRec.processing, 0);
  const succeeded = numberOr(countsRec.succeeded, 0);
  const errored = numberOr(countsRec.errored, 0);
  const canceled = numberOr(countsRec.canceled, 0);
  const expired = numberOr(countsRec.expired, 0);
  const total = processing + succeeded + errored + canceled + expired;

  let status: BatchJobStatus = "processing";
  if (raw === "ended") {
    status = cancelRequested ? "cancelled" : "completed";
  } else if (raw === "canceling" || raw === "cancelling") {
    status = "cancelling";
  } else if (raw === "expired") {
    status = "expired";
  }

  const error =
    status === "expired"
      ? "Anthropic batch ended without completing"
      : undefined;

  return {
    providerBatchId: asString(rec.id) ?? "",
    status,
    counts: {
      total,
      completed: succeeded,
      failed: errored,
      processing,
      canceled,
      expired,
    },
    ...(error ? { error } : {}),
  };
}

async function submitAnthropicBatch(
  options: SubmitBatchOptions,
  fetchImpl: typeof fetch,
): Promise<ProviderBatchState> {
  const data = await providerFetch(
    fetchImpl,
    "Anthropic",
    "https://api.anthropic.com/v1/messages/batches",
    {
      method: "POST",
      headers: anthropicHeaders(options.apiKey, true),
      body: JSON.stringify({
        requests: options.requests.map((request) => ({
          custom_id: request.customId,
          params: {
            model: options.model,
            max_tokens: 4096,
            system: request.messages.system,
            messages: [{ role: "user", content: request.messages.user }],
          },
        })),
      }),
    },
    { allowUnavailable: true },
  );
  return normalizeAnthropicBatch(data);
}

async function pollAnthropicBatch(
  options: PollBatchOptions,
  fetchImpl: typeof fetch,
): Promise<ProviderBatchState> {
  const data = await providerFetch(
    fetchImpl,
    "Anthropic",
    `https://api.anthropic.com/v1/messages/batches/${encodeURIComponent(options.providerBatchId)}`,
    { method: "GET", headers: anthropicHeaders(options.apiKey) },
  );
  return normalizeAnthropicBatch(data, options.cancelRequested === true);
}

async function fetchAnthropicResults(
  options: FetchResultsOptions,
  fetchImpl: typeof fetch,
): Promise<ProviderBatchResult[]> {
  const batch = await providerFetch(
    fetchImpl,
    "Anthropic",
    `https://api.anthropic.com/v1/messages/batches/${encodeURIComponent(options.providerBatchId)}`,
    { method: "GET", headers: anthropicHeaders(options.apiKey) },
  );
  const resultsUrl = asString(asRecord(batch)?.results_url);
  if (!resultsUrl) return [];
  const url = /^https?:\/\//i.test(resultsUrl)
    ? resultsUrl
    : `https://api.anthropic.com${resultsUrl.startsWith("/") ? "" : "/"}${resultsUrl}`;

  const text = await providerFetchText(
    fetchImpl,
    "Anthropic",
    url,
    { method: "GET", headers: anthropicHeaders(options.apiKey) },
  );

  const results: ProviderBatchResult[] = [];
  for (const line of parseJsonl(text)) {
    const rec = asRecord(line);
    if (!rec) continue;
    const customId = asString(rec.custom_id);
    if (!customId) continue;
    const result = asRecord(rec.result) ?? rec;
    const type = String(result.type ?? "").toLowerCase();
    if (type === "succeeded") {
      const message = asRecord(result.message);
      const extracted = contentText(message?.content).trim();
      if (extracted) {
        results.push({ customId, text: extracted });
      } else {
        results.push({
          customId,
          error: "Anthropic API returned no text",
        });
      }
      continue;
    }
    if (type === "errored") {
      results.push({
        customId,
        error: errorDetail(
          { error: result.error },
          "Anthropic request failed",
        ),
      });
      continue;
    }
    results.push({
      customId,
      error: `Anthropic request ${type || "failed"}`,
    });
  }
  return results;
}

async function cancelAnthropicBatch(
  options: CancelBatchOptions,
  fetchImpl: typeof fetch,
): Promise<ProviderBatchState> {
  const data = await providerFetch(
    fetchImpl,
    "Anthropic",
    `https://api.anthropic.com/v1/messages/batches/${encodeURIComponent(options.providerBatchId)}/cancel`,
    { method: "POST", headers: anthropicHeaders(options.apiKey) },
  );
  return normalizeAnthropicBatch(data, true);
}

/* ------------------------------------------------------------------ */
/* Gemini Batch API                                                    */
/* ------------------------------------------------------------------ */

function geminiHeaders(apiKey: string, json = false): Record<string, string> {
  return {
    "x-goog-api-key": apiKey,
    ...(json ? { "Content-Type": "application/json" } : {}),
  };
}

function geminiNamePath(name: string): string {
  return name.split("/").map(encodeURIComponent).join("/");
}

function geminiBatchUrl(name: string, suffix = ""): string {
  return `https://generativelanguage.googleapis.com/v1beta/${geminiNamePath(name)}${suffix}`;
}

function normalizeGeminiBatch(
  data: unknown,
  fallbackStatus: BatchJobStatus = "processing",
): ProviderBatchState {
  const rec = asRecord(data) ?? {};
  const metadata = asRecord(rec.metadata) ?? {};
  const rawState = String(metadata.state ?? rec.state ?? "").toUpperCase();

  let status: BatchJobStatus;
  if (rawState.includes("SUCCEEDED")) status = "completed";
  else if (rawState.includes("FAILED")) status = "failed";
  else if (rawState.includes("CANCELLING")) status = "cancelling";
  else if (rawState.includes("CANCELLED") || rawState.includes("CANCELED")) {
    status = "cancelled";
  } else if (rawState.includes("EXPIRED")) status = "expired";
  else if (rawState.includes("PENDING") || rawState.includes("QUEUED")) {
    status = "submitted";
  } else if (rawState.includes("RUNNING")) status = "processing";
  else if (rec.done === true) status = "completed";
  else status = fallbackStatus;

  const countsSource =
    asRecord(metadata.requestCounts) ??
    asRecord(metadata.request_counts) ??
    asRecord(rec.requestCounts) ??
    {};
  const total = numberOr(
    countsSource.total ?? countsSource.totalCount,
    0,
  );
  const completed = numberOr(
    countsSource.completed ?? countsSource.succeeded,
    0,
  );
  const failed = numberOr(countsSource.failed ?? countsSource.errored, 0);
  const processing = numberOr(
    countsSource.processing ?? countsSource.running,
    0,
  );

  const error =
    status === "failed" || status === "expired"
      ? errorDetail(
          rec.error ? { error: rec.error } : rec,
          status === "failed" ? "Gemini batch failed" : "Gemini batch expired",
        )
      : undefined;

  return {
    providerBatchId:
      asString(rec.name) ?? asString(rec.id) ?? asString(metadata.name) ?? "",
    status,
    counts: { total, completed, failed, processing },
    ...(error ? { error } : {}),
  };
}

async function submitGeminiBatch(
  options: SubmitBatchOptions,
  fetchImpl: typeof fetch,
): Promise<ProviderBatchState> {
  const model = options.model.replace(/^models\//, "");
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:batchGenerateContent`;
  const data = await providerFetch(
    fetchImpl,
    "Gemini",
    url,
    {
      method: "POST",
      headers: geminiHeaders(options.apiKey, true),
      body: JSON.stringify({
        batch: {
          display_name:
            options.displayName || "sefaria-translation-studio",
          input_config: {
            requests: {
              requests: options.requests.map((request) => ({
                request: {
                  systemInstruction: {
                    parts: [{ text: request.messages.system }],
                  },
                  contents: [
                    {
                      role: "user",
                      parts: [{ text: request.messages.user }],
                    },
                  ],
                  generationConfig: { maxOutputTokens: 8192 },
                },
                metadata: { key: request.customId },
              })),
            },
          },
        },
      }),
    },
    { allowUnavailable: true },
  );
  return normalizeGeminiBatch(data, "submitted");
}

async function pollGeminiBatch(
  options: PollBatchOptions,
  fetchImpl: typeof fetch,
): Promise<ProviderBatchState> {
  const data = await providerFetch(
    fetchImpl,
    "Gemini",
    geminiBatchUrl(options.providerBatchId),
    { method: "GET", headers: geminiHeaders(options.apiKey) },
  );
  return normalizeGeminiBatch(data);
}

function geminiInlineEntries(data: unknown): unknown[] {
  const root = asRecord(data);
  if (!root) return [];
  const response = asRecord(root.response);
  const dest = asRecord(root.dest);
  const candidates: unknown[] = [
    response?.inlinedResponses,
    response?.inlined_responses,
    response,
    dest?.inlinedResponses,
    dest?.inlined_responses,
    root.inlinedResponses,
    root.inlined_responses,
  ];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate;
    const rec = asRecord(candidate);
    if (!rec) continue;
    const inner = rec.inlinedResponses ?? rec.inlined_responses;
    if (Array.isArray(inner)) return inner;
  }
  return [];
}

function geminiResponsesFile(data: unknown): string | null {
  const root = asRecord(data);
  const response = asRecord(root?.response);
  const dest = asRecord(root?.dest);
  return (
    asString(response?.responsesFile) ??
    asString(response?.responses_file) ??
    asString(dest?.responsesFile) ??
    asString(dest?.responses_file)
  );
}

function parseGeminiEntry(
  entryValue: unknown,
  fallbackCustomId: string,
): ProviderBatchResult {
  const entry = asRecord(entryValue) ?? {};
  const metadata = asRecord(entry.metadata);
  const customId =
    asString(metadata?.key) ??
    asString(entry.key) ??
    fallbackCustomId;
  if (entry.error) {
    return {
      customId,
      error: errorDetail({ error: entry.error }, "Gemini request failed"),
    };
  }
  const response = asRecord(entry.response) ?? entry;
  const candidates = response.candidates;
  const first = Array.isArray(candidates) ? asRecord(candidates[0]) : null;
  const content = asRecord(first?.content);
  const extracted = contentText(content?.parts).trim();
  if (!extracted) {
    return { customId, error: "Gemini API returned no text" };
  }
  return { customId, text: extracted };
}

async function fetchGeminiResults(
  options: FetchResultsOptions,
  fetchImpl: typeof fetch,
): Promise<ProviderBatchResult[]> {
  const data = await providerFetch(
    fetchImpl,
    "Gemini",
    geminiBatchUrl(options.providerBatchId),
    { method: "GET", headers: geminiHeaders(options.apiKey) },
  );
  const entries = geminiInlineEntries(data);
  const customIds = options.customIds ?? [];

  if (entries.length === 0) {
    const responseFile = geminiResponsesFile(data);
    if (!responseFile) return [];
    const fileUrl = `https://generativelanguage.googleapis.com/download/v1beta/${geminiNamePath(responseFile)}:download?alt=media`;
    const text = await providerFetchText(
      fetchImpl,
      "Gemini",
      fileUrl,
      { method: "GET", headers: geminiHeaders(options.apiKey) },
    );
    return parseJsonl(text).map((line, index) => {
      const rec = asRecord(line) ?? {};
      const key = asString(rec.key) ?? asString(asRecord(rec.metadata)?.key);
      const result = parseGeminiEntry(
        rec.request ? { response: rec.response, error: rec.error, metadata: rec.metadata } : rec,
        key || customIds[index] || `gemini_${index}`,
      );
      return key ? { ...result, customId: key } : { ...result, customId: customIds[index] ?? result.customId };
    });
  }

  return entries.map((entry, index) =>
    parseGeminiEntry(
      entry,
      customIds[index] ?? `gemini_${index}`,
    ),
  );
}

async function cancelGeminiBatch(
  options: CancelBatchOptions,
  fetchImpl: typeof fetch,
): Promise<ProviderBatchState> {
  const data = await providerFetch(
    fetchImpl,
    "Gemini",
    geminiBatchUrl(options.providerBatchId, ":cancel"),
    {
      method: "POST",
      headers: geminiHeaders(options.apiKey, true),
      body: "{}",
    },
  );
  const state = normalizeGeminiBatch(data, "cancelling");
  if (FIRST_BATCH_STATUSES.includes(state.status)) {
    if (
      state.status === "submitted" ||
      state.status === "processing"
    ) {
      return { ...state, status: "cancelling" };
    }
  }
  return state;
}

/* ------------------------------------------------------------------ */
/* OpenRouter Batch API                                                */
/* ------------------------------------------------------------------ */

function openRouterHeaders(
  apiKey: string,
  json = false,
): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    "X-Title": "Sefaria Translation Studio",
    ...(json ? { "Content-Type": "application/json" } : {}),
  };
}

function normalizeOpenRouterBatch(
  data: unknown,
  cancelRequested = false,
): ProviderBatchState {
  const rec = asRecord(data) ?? {};
  const raw = String(rec.status ?? "").toLowerCase();
  let status: BatchJobStatus = "processing";
  if (raw === "completed") status = "completed";
  else if (raw === "failed") status = "failed";
  else if (raw === "expired") status = "expired";
  else if (raw === "cancelled" || raw === "canceled") status = "cancelled";
  else if (raw === "validating") status = "submitted";
  else if (raw === "in_progress" || raw === "finalizing") status = "processing";
  if (
    cancelRequested &&
    (status === "submitted" || status === "processing")
  ) {
    status = "cancelling";
  }

  const countsRec = asRecord(rec.request_counts) ?? {};
  const counts: BatchCounts = {
    total: numberOr(countsRec.total, 0),
    completed: numberOr(countsRec.completed, 0),
    failed: numberOr(countsRec.failed, 0),
  };
  const detail = errorDetail(rec, "");
  const error =
    status === "failed" || status === "expired"
      ? detail ||
        (status === "failed"
          ? "OpenRouter batch failed"
          : "OpenRouter batch expired")
      : undefined;

  return {
    providerBatchId: asString(rec.id) ?? "",
    status,
    counts,
    ...(error ? { error } : {}),
  };
}

async function submitOpenRouterBatch(
  options: SubmitBatchOptions,
  fetchImpl: typeof fetch,
): Promise<ProviderBatchState> {
  // Property order matters to OpenRouter's streaming parser: endpoint, model,
  // completion_window, and only then requests.
  const payload = {
    endpoint: "/v1/chat/completions",
    model: options.model,
    completion_window: "24h",
    requests: options.requests.map((request) => ({
      custom_id: request.customId,
      body: {
        messages: [
          { role: "system", content: request.messages.system },
          { role: "user", content: request.messages.user },
        ],
      },
    })),
  };
  const data = await providerFetch(
    fetchImpl,
    "OpenRouter",
    "https://openrouter.ai/api/v1/batches",
    {
      method: "POST",
      headers: openRouterHeaders(options.apiKey, true),
      body: JSON.stringify(payload),
    },
    { allowUnavailable: true },
  );
  return normalizeOpenRouterBatch(data);
}

async function pollOpenRouterBatch(
  options: PollBatchOptions,
  fetchImpl: typeof fetch,
): Promise<ProviderBatchState> {
  const data = await providerFetch(
    fetchImpl,
    "OpenRouter",
    `https://openrouter.ai/api/v1/batches/${encodeURIComponent(options.providerBatchId)}`,
    { method: "GET", headers: openRouterHeaders(options.apiKey) },
  );
  return normalizeOpenRouterBatch(data, options.cancelRequested === true);
}

function parseOpenRouterResultEntries(
  entries: unknown[],
): ProviderBatchResult[] {
  const results: ProviderBatchResult[] = [];
  for (const entry of entries) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const customId = asString(rec.custom_id);
    if (!customId) continue;

    if (rec.error) {
      results.push({
        customId,
        error: errorDetail(rec, "OpenRouter request failed"),
      });
      continue;
    }
    const response = asRecord(rec.response);
    if (!response) {
      results.push({ customId, error: "OpenRouter returned no response" });
      continue;
    }
    const statusCode = numberOr(response.status_code, 200);
    const body = response.body;
    if (statusCode >= 400) {
      results.push({
        customId,
        error: errorDetail(body, `HTTP ${statusCode}`),
      });
      continue;
    }
    const extracted = chatTextFromBody(body);
    if (!extracted) {
      results.push({ customId, error: "OpenRouter API returned no text" });
      continue;
    }
    results.push({ customId, text: extracted });
  }
  return results;
}

async function fetchOpenRouterResults(
  options: FetchResultsOptions,
  fetchImpl: typeof fetch,
): Promise<ProviderBatchResult[]> {
  const base = `https://openrouter.ai/api/v1/batches/${encodeURIComponent(options.providerBatchId)}`;
  const detail = await providerFetch(fetchImpl, "OpenRouter", base, {
    method: "GET",
    headers: openRouterHeaders(options.apiKey),
  });
  const detailRec = asRecord(detail) ?? {};
  if (Array.isArray(detailRec.results)) {
    return parseOpenRouterResultEntries(detailRec.results);
  }

  const entries: unknown[] = [];
  let cursor: string | null = null;
  for (let pageNo = 0; pageNo < 100; pageNo++) {
    const url = new URL(`${base}/results`);
    url.searchParams.set("limit", "500");
    if (cursor) url.searchParams.set("cursor", cursor);
    const pageData = await providerFetch(
      fetchImpl,
      "OpenRouter",
      url.toString(),
      { method: "GET", headers: openRouterHeaders(options.apiKey) },
    );
    const page = asRecord(pageData) ?? {};
    if (Array.isArray(page.data)) entries.push(...page.data);
    const nextCursor = asString(page.next_cursor);
    if (page.has_more !== true || !nextCursor) break;
    cursor = nextCursor;
  }
  return parseOpenRouterResultEntries(entries);
}

async function cancelOpenRouterBatch(
  options: CancelBatchOptions,
  fetchImpl: typeof fetch,
): Promise<ProviderBatchState> {
  const data = await providerFetch(
    fetchImpl,
    "OpenRouter",
    `https://openrouter.ai/api/v1/batches/${encodeURIComponent(options.providerBatchId)}/cancel`,
    { method: "POST", headers: openRouterHeaders(options.apiKey) },
  );
  return normalizeOpenRouterBatch(data, true);
}

/* ------------------------------------------------------------------ */
/* Dispatcher                                                          */
/* ------------------------------------------------------------------ */

export async function submitBatch(
  options: SubmitBatchOptions,
): Promise<ProviderBatchState> {
  const disabled = (process.env.STUDIO_DISABLE_BATCH || "").toLowerCase();
  if (disabled === "1" || disabled === "true" || disabled === "yes") {
    throw new BatchUnavailableError(
      "Batch API is disabled by STUDIO_DISABLE_BATCH",
    );
  }
  if (options.requests.length === 0) {
    throw new Error("No batch requests to submit");
  }
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  switch (options.provider) {
    case "openai":
      return submitOpenAiBatch(options, fetchImpl);
    case "anthropic":
      return submitAnthropicBatch(options, fetchImpl);
    case "gemini":
      return submitGeminiBatch(options, fetchImpl);
    case "openrouter":
      return submitOpenRouterBatch(options, fetchImpl);
    default:
      throw new BatchUnavailableError(
        `Batch API is not supported for provider: ${String(options.provider)}`,
      );
  }
}

export async function pollBatch(
  options: PollBatchOptions,
): Promise<ProviderBatchState> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  let state: ProviderBatchState;
  switch (options.provider) {
    case "openai":
      state = await pollOpenAiBatch(options, fetchImpl);
      break;
    case "anthropic":
      state = await pollAnthropicBatch(options, fetchImpl);
      break;
    case "gemini":
      state = await pollGeminiBatch(options, fetchImpl);
      break;
    case "openrouter":
      state = await pollOpenRouterBatch(options, fetchImpl);
      break;
    default:
      throw new BatchProviderError(
        `Unsupported batch provider: ${String(options.provider)}`,
      );
  }
  if (
    options.cancelRequested &&
    (state.status === "submitted" || state.status === "processing")
  ) {
    return { ...state, status: "cancelling" };
  }
  return state;
}

export async function fetchBatchResults(
  options: FetchResultsOptions,
): Promise<ProviderBatchResult[]> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  let raw: ProviderBatchResult[];
  switch (options.provider) {
    case "openai":
      raw = await fetchOpenAiResults(options, fetchImpl);
      break;
    case "anthropic":
      raw = await fetchAnthropicResults(options, fetchImpl);
      break;
    case "gemini":
      raw = await fetchGeminiResults(options, fetchImpl);
      break;
    case "openrouter":
      raw = await fetchOpenRouterResults(options, fetchImpl);
      break;
    default:
      throw new BatchProviderError(
        `Unsupported batch provider: ${String(options.provider)}`,
      );
  }

  // If both an output and error file mention the same request, prefer text.
  const byId = new Map<string, ProviderBatchResult>();
  for (const item of raw) {
    const previous = byId.get(item.customId);
    if (!previous || (!previous.text && item.text)) {
      byId.set(item.customId, item);
    }
  }
  return Array.from(byId.values());
}

export async function cancelBatch(
  options: CancelBatchOptions,
): Promise<ProviderBatchState> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  let state: ProviderBatchState;
  switch (options.provider) {
    case "openai":
      state = await cancelOpenAiBatch(options, fetchImpl);
      break;
    case "anthropic":
      state = await cancelAnthropicBatch(options, fetchImpl);
      break;
    case "gemini":
      state = await cancelGeminiBatch(options, fetchImpl);
      break;
    case "openrouter":
      state = await cancelOpenRouterBatch(options, fetchImpl);
      break;
    default:
      throw new BatchProviderError(
        `Unsupported batch provider: ${String(options.provider)}`,
      );
  }
  if (
    state.status === "submitted" ||
    state.status === "processing"
  ) {
    return { ...state, status: "cancelling" };
  }
  return state;
}

/** Map provider results onto the persisted custom_id → item/part mapping. */
export function mapProviderResults(
  job: Pick<BatchJob, "requests">,
  providerResults: ProviderBatchResult[],
): BatchResultEntry[] {
  const byId = new Map<string, ProviderBatchResult>();
  for (const item of providerResults) {
    byId.set(item.customId, item);
  }
  return job.requests.map((request) => {
    const result = byId.get(request.customId);
    if (result && typeof result.text === "string" && result.text.trim()) {
      return {
        customId: request.customId,
        itemIndex: request.itemIndex,
        partIndex: request.partIndex,
        text: result.text.trim(),
      };
    }
    return {
      customId: request.customId,
      itemIndex: request.itemIndex,
      partIndex: request.partIndex,
      error:
        result?.error ||
        (result ? "Provider returned an empty translation" : "No result returned by provider"),
    };
  });
}

export function countsFromResults(
  results: BatchResultEntry[],
  total: number,
): BatchCounts {
  const completed = results.filter(
    (result) => typeof result.text === "string" && result.text.trim() !== "",
  ).length;
  const failed = results.filter((result) => !!result.error).length;
  return {
    total: Math.max(total, results.length),
    completed,
    failed,
  };
}

export function summarizeBatchJob(job: BatchJob): BatchJobSummary {
  const counts = normalizeBatchCounts(job.counts, job.requests.length);
  const itemResults: BatchItemResult[] = job.items.map((item, index) => {
    const requests = job.requests
      .filter((request) => request.itemIndex === index)
      .sort((a, b) => a.partIndex - b.partIndex);
    const drafts = requests.map(() => "");
    const errors: string[] = [];
    let complete = requests.length > 0 && !!job.results;
    for (const request of requests) {
      if (!complete) break;
      const result = job.results?.find(
        (entry) => entry.customId === request.customId,
      );
      if (result && typeof result.text === "string") {
        drafts[request.partIndex] = result.text;
      } else {
        complete = false;
        errors.push(result?.error || `Missing result for ${item.ref}`);
      }
    }
    return {
      index,
      ref: item.ref,
      ...(item.indexTitle ? { indexTitle: item.indexTitle } : {}),
      drafts,
      complete,
      errors,
    };
  });

  return {
    id: job.id,
    provider: job.provider,
    model: job.model,
    status: job.status,
    counts,
    targetLanguage: job.targetLanguage,
    indexTitle: job.indexTitle,
    mode: job.mode,
    ...(job.error ? { error: job.error } : {}),
    ...(job.cancelRequested ? { cancelRequested: true } : {}),
    resultsReady: !!job.results,
    ...(job.importedAt ? { importedAt: job.importedAt } : {}),
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    itemResults,
  };
}
