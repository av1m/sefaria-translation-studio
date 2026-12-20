import {
  BatchProviderError,
  BatchUnavailableError,
  cancelBatch,
  countsFromResults,
  fetchBatchResults,
  mapProviderResults,
  pollBatch,
  prepareBatch,
  submitBatch,
  summarizeBatchJob,
} from "@/lib/batch-engine";
import { BatchJobStore } from "@/lib/batch-job-store";
import {
  isBatchFinalStatus,
  type BatchCounts,
  type BatchItemInput,
  type BatchJob,
  type BatchResultEntry,
} from "@/lib/batch-types";
import {
  isTargetLanguage,
  normalizeTargetLanguage,
  type TargetLanguage,
} from "@/lib/target-languages";
import {
  resolveApiKeyForProvider,
  resolveLlmConfig,
} from "@/lib/llm-config";

export const dynamic = "force-dynamic";

class RouteError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly fallback?: boolean;

  constructor(
    message: string,
    status = 400,
    extra?: { code?: string; fallback?: boolean },
  ) {
    super(message);
    this.name = "RouteError";
    this.status = status;
    this.code = extra?.code;
    this.fallback = extra?.fallback;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function createStore(): BatchJobStore {
  return new BatchJobStore();
}

function parseParts(value: unknown): string | string[] | null {
  if (typeof value === "string") {
    return value.trim() ? value : null;
  }
  if (Array.isArray(value)) {
    if (
      value.length === 0 ||
      !value.every((part): part is string => typeof part === "string")
    ) {
      return null;
    }
    if (!value.some((part) => part.trim() !== "")) return null;
    return value.slice();
  }
  return null;
}

function parseItems(
  raw: unknown,
  fallbackLanguage: TargetLanguage,
): BatchItemInput[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const items: BatchItemInput[] = [];
  for (const entry of raw) {
    const rec = asRecord(entry);
    if (!rec) return null;
    const ref = typeof rec.ref === "string" ? rec.ref.trim() : "";
    if (!ref) return null;
    let indexTitle: string | undefined;
    if (rec.indexTitle !== undefined && rec.indexTitle !== null) {
      if (typeof rec.indexTitle !== "string") return null;
      const trimmed = rec.indexTitle.trim();
      if (!trimmed || trimmed.length > 300) return null;
      indexTitle = trimmed;
    }
    const source = parseParts(rec.source);
    if (!source) return null;

    let original: string | string[] | undefined;
    if (rec.original !== undefined && rec.original !== null) {
      const parsedOriginal = parseParts(rec.original);
      if (!parsedOriginal) return null;
      original = parsedOriginal;
    }

    const contextPack = asRecord(rec.contextPack) ?? {};
    const itemLanguageRaw = rec.targetLanguage ?? fallbackLanguage;
    const targetLanguage = isTargetLanguage(itemLanguageRaw)
      ? itemLanguageRaw
      : normalizeTargetLanguage(itemLanguageRaw, fallbackLanguage);

    items.push({
      ref,
      ...(indexTitle ? { indexTitle } : {}),
      source,
      ...(original !== undefined ? { original } : {}),
      contextPack: contextPack as BatchItemInput["contextPack"],
      targetLanguage,
    });
  }
  return items;
}

function requireJobId(body: Record<string, unknown>): string {
  const id = typeof body.id === "string" ? body.id.trim() : "";
  if (!id) throw new RouteError("Missing batch job id", 400);
  return id;
}

function countsWithResults(
  previous: BatchCounts,
  results: BatchResultEntry[],
  totalRequests: number,
): BatchCounts {
  const fromResults = countsFromResults(results, totalRequests);
  return {
    total: Math.max(previous.total || 0, fromResults.total, totalRequests),
    completed: fromResults.completed,
    failed: fromResults.failed,
    ...(previous.processing != null ? { processing: 0 } : {}),
    ...(previous.canceled != null ? { canceled: previous.canceled } : {}),
    ...(previous.expired != null ? { expired: previous.expired } : {}),
  };
}

async function fetchAndStoreResults(
  job: BatchJob,
  apiKey: string,
): Promise<void> {
  if (job.results) return;
  const raw = await fetchBatchResults({
    provider: job.provider,
    apiKey,
    providerBatchId: job.providerBatchId,
    customIds: job.requests.map((request) => request.customId),
  });
  const results = mapProviderResults(job, raw);
  job.results = results;
  job.resultsFetchedAt = new Date().toISOString();
  job.counts = countsWithResults(job.counts, results, job.requests.length);
}

/**
 * Poll the provider until the batch reaches a terminal status, then fetch
 * and persist its results so a later import does not need the results URL.
 */
async function refreshJob(
  store: BatchJobStore,
  job: BatchJob,
  llmConfigRaw: unknown,
): Promise<BatchJob> {
  if (isBatchFinalStatus(job.status) && job.results) return job;

  const apiKey = resolveApiKeyForProvider(llmConfigRaw, job.provider);
  if (!apiKey) {
    throw new RouteError(
      "No LLM API key configured. Paste it in Settings or set LLM_API_KEY in .env.local",
      500,
    );
  }

  if (isBatchFinalStatus(job.status)) {
    await fetchAndStoreResults(job, apiKey);
    job.updatedAt = new Date().toISOString();
    await store.save(job);
    return job;
  }

  const state = await pollBatch({
    provider: job.provider,
    apiKey,
    providerBatchId: job.providerBatchId,
    cancelRequested: job.cancelRequested,
  });

  job.status = state.status;
  job.counts = state.counts;
  if (state.error) job.error = state.error;
  else delete job.error;
  job.updatedAt = new Date().toISOString();

  if (isBatchFinalStatus(job.status)) {
    try {
      await fetchAndStoreResults(job, apiKey);
    } catch {
      // Leave results unset; the next status call retries result retrieval.
    }
  }

  await store.save(job);
  return job;
}

async function handleCreate(body: Record<string, unknown>): Promise<Response> {
  const mode = body.mode;
  if (mode !== "chapter" && mode !== "book") {
    throw new RouteError("Invalid batch mode", 400);
  }
  const indexTitle =
    typeof body.indexTitle === "string" ? body.indexTitle.trim() : "";
  if (!indexTitle) throw new RouteError("Missing indexTitle", 400);

  const targetLanguage = normalizeTargetLanguage(body.targetLanguage);
  const items = parseItems(body.items, targetLanguage);
  if (!items) throw new RouteError("Invalid or empty batch items", 400);

  const resolved = resolveLlmConfig(body.llmConfig);
  if (!resolved.config) {
    throw new RouteError(
      resolved.error || "Invalid LLM configuration",
      resolved.status ?? 500,
    );
  }
  const config = resolved.config;

  const prepared = prepareBatch(items);
  const state = await submitBatch({
    provider: config.provider,
    model: config.model,
    apiKey: config.apiKey,
    requests: prepared.requests,
    displayName: `${indexTitle} [${targetLanguage}]`,
  });
  if (!state.providerBatchId) {
    throw new BatchProviderError("Batch API returned no batch id");
  }

  const now = new Date().toISOString();
  const store = createStore();
  const job: BatchJob = {
    id: store.newId(),
    provider: config.provider,
    model: config.model,
    providerBatchId: state.providerBatchId,
    status: state.status,
    counts: state.counts,
    targetLanguage,
    indexTitle,
    mode,
    items: prepared.items,
    requests: prepared.mapping,
    ...(state.error ? { error: state.error } : {}),
    createdAt: now,
    updatedAt: now,
  };
  await store.save(job);
  return Response.json({ job: summarizeBatchJob(job) });
}

async function handleStatus(body: Record<string, unknown>): Promise<Response> {
  const store = createStore();
  const id = requireJobId(body);
  const job = await store.load(id);
  if (!job) throw new RouteError("Batch job not found", 404);
  await refreshJob(store, job, body.llmConfig);
  return Response.json({ job: summarizeBatchJob(job) });
}

async function handleImport(body: Record<string, unknown>): Promise<Response> {
  const store = createStore();
  const id = requireJobId(body);
  const job = await store.load(id);
  if (!job) throw new RouteError("Batch job not found", 404);

  if (!job.results && isBatchFinalStatus(job.status)) {
    const apiKey = resolveApiKeyForProvider(body.llmConfig, job.provider);
    if (apiKey) {
      try {
        await fetchAndStoreResults(job, apiKey);
      } catch {
        // Report "not available" below.
      }
    }
  }

  if (!job.results) {
    return Response.json(
      {
        error: isBatchFinalStatus(job.status)
          ? "Batch results are not available"
          : "Batch job is not complete yet",
        job: summarizeBatchJob(job),
      },
      { status: 409 },
    );
  }

  const summary = summarizeBatchJob(job);
  if (!summary.itemResults.every((item) => item.complete)) {
    return Response.json(
      { error: "Batch results are incomplete", job: summary },
      { status: 409 },
    );
  }

  const now = new Date().toISOString();
  if (!job.importedAt) job.importedAt = now;
  job.updatedAt = now;
  await store.save(job);
  const updated = summarizeBatchJob(job);
  return Response.json({ items: updated.itemResults, job: updated });
}

async function handleCancel(body: Record<string, unknown>): Promise<Response> {
  const store = createStore();
  const id = requireJobId(body);
  const job = await store.load(id);
  if (!job) throw new RouteError("Batch job not found", 404);
  if (isBatchFinalStatus(job.status)) {
    return Response.json({ job: summarizeBatchJob(job) });
  }

  const apiKey = resolveApiKeyForProvider(body.llmConfig, job.provider);
  if (!apiKey) {
    throw new RouteError(
      "No LLM API key configured. Paste it in Settings or set LLM_API_KEY in .env.local",
      500,
    );
  }
  const state = await cancelBatch({
    provider: job.provider,
    apiKey,
    providerBatchId: job.providerBatchId,
  });
  job.cancelRequested = true;
  job.status = state.status;
  job.counts = state.counts;
  if (state.error) job.error = state.error;
  job.updatedAt = new Date().toISOString();
  await store.save(job);
  return Response.json({ job: summarizeBatchJob(job) });
}

async function handleList(): Promise<Response> {
  const jobs = await createStore().list();
  return Response.json({ jobs: jobs.map(summarizeBatchJob) });
}

export async function POST(request: Request) {
  try {
    const body = asRecord(await request.json().catch(() => null));
    if (!body) throw new RouteError("Invalid JSON body", 400);
    const action = body.action;

    switch (action) {
      case "create":
        return await handleCreate(body);
      case "status":
        return await handleStatus(body);
      case "import":
        return await handleImport(body);
      case "cancel":
        return await handleCancel(body);
      case "list":
        return await handleList();
      default:
        throw new RouteError(`Unknown batch action: ${String(action)}`, 400);
    }
  } catch (err: unknown) {
    if (err instanceof RouteError) {
      return Response.json(
        {
          error: err.message,
          ...(err.code ? { code: err.code } : {}),
          ...(err.fallback ? { fallback: true } : {}),
        },
        { status: err.status },
      );
    }
    if (err instanceof BatchUnavailableError) {
      return Response.json(
        { error: err.message, code: err.code, fallback: true },
        { status: 422 },
      );
    }
    if (err instanceof BatchProviderError) {
      return Response.json(
        {
          error: err.message,
          ...(err.status ? { providerStatus: err.status } : {}),
        },
        { status: 502 },
      );
    }
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
