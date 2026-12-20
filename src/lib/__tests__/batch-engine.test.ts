import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BatchProviderError,
  BatchUnavailableError,
  cancelBatch,
  fetchBatchResults,
  mapProviderResults,
  prepareBatch,
  pollBatch,
  submitBatch,
  type BatchRequestPlan,
} from "../batch-engine";
import type { LlmProvider } from "../llm-providers";
import { normalizeTargetLanguage } from "../target-languages";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function textResponse(text: string, status = 200): Response {
  return new Response(text, {
    status,
    headers: { "Content-Type": "text/plain" },
  });
}

function makeRequests(count = 1): BatchRequestPlan[] {
  return Array.from({ length: count }, (_, index) => ({
    customId: `r0_${index}`,
    itemIndex: 0,
    partIndex: index,
    messages: {
      system: "sys",
      user: `usr ${index}`,
    },
  }));
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("normalizeTargetLanguage", () => {
  it("accepts codes and full names and falls back to fr", () => {
    expect(normalizeTargetLanguage("fr")).toBe("fr");
    expect(normalizeTargetLanguage(" Spanish ")).toBe("es");
    expect(normalizeTargetLanguage("Deutsch")).toBe("de");
    expect(normalizeTargetLanguage("italian")).toBe("it");
    expect(normalizeTargetLanguage("Português")).toBe("pt");
    expect(normalizeTargetLanguage("Français")).toBe("fr");
    expect(normalizeTargetLanguage("ko")).toBe("fr");
    expect(normalizeTargetLanguage(undefined, "es")).toBe("es");
  });
});

describe("prepareBatch", () => {
  it("creates one request per source part with custom IDs and context", () => {
    const prepared = prepareBatch([
      {
        ref: "Rashi on Genesis 1:1",
        source: ["Comment one", "Comment two"],
        original: ["פירוש א", "פירוש ב"],
        contextPack: { notes: "Keep names" },
        targetLanguage: "fr",
      },
    ]);
    expect(prepared.items).toHaveLength(1);
    expect(prepared.items[0].source).toEqual(["Comment one", "Comment two"]);
    expect(prepared.requests).toHaveLength(2);
    expect(prepared.mapping).toEqual([
      { customId: "r0_0", itemIndex: 0, partIndex: 0 },
      { customId: "r0_1", itemIndex: 0, partIndex: 1 },
    ]);
    expect(prepared.requests[1].messages.user).toContain("Comment two");
    expect(prepared.requests[1].messages.user).toContain("פירוש ב");
    expect(prepared.requests[1].messages.user).toContain("Keep names");
  });

  it("preserves per-item Version file routing metadata", () => {
    const prepared = prepareBatch([
      {
        ref: "Genesis 1:1",
        indexTitle: "Genesis",
        source: "בראשית",
        targetLanguage: "fr",
      },
      {
        ref: "Rashi on Genesis 1:1:1",
        indexTitle: "Rashi on Genesis",
        source: "רש\"י",
        targetLanguage: "fr",
      },
      {
        ref: "Genesis 1:2",
        source: "והארץ",
        targetLanguage: "fr",
      },
    ]);
    expect(prepared.items.map((item) => item.indexTitle)).toEqual([
      "Genesis",
      "Rashi on Genesis",
      undefined,
    ]);
  });
});

describe("submitBatch provider requests", () => {
  it("uploads JSONL and creates an OpenAI batch", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/v1/files")) {
        expect(init?.method).toBe("POST");
        const form = init?.body as FormData;
        expect(form.get("purpose")).toBe("batch");
        expect(form.get("file")).toBeTruthy();
        return jsonResponse({ id: "file-123" });
      }
      if (url.endsWith("/v1/batches")) {
        const body = JSON.parse(String(init?.body));
        expect(body).toMatchObject({
          input_file_id: "file-123",
          endpoint: "/v1/chat/completions",
          completion_window: "24h",
        });
        return jsonResponse({
          id: "batch-1",
          status: "validating",
          request_counts: { total: 2, completed: 0, failed: 0 },
        });
      }
      throw new Error(`unexpected url ${url}`);
    }) as unknown as typeof fetch;

    const state = await submitBatch({
      provider: "openai",
      model: "gpt-test",
      apiKey: "sk-test",
      requests: makeRequests(2),
      fetchImpl: fetchMock,
    });
    expect(state.providerBatchId).toBe("batch-1");
    expect(state.status).toBe("submitted");
    expect(state.counts).toMatchObject({ total: 2, completed: 0, failed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("submits Anthropic message batches with custom ids", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(
        "https://api.anthropic.com/v1/messages/batches",
      );
      expect((init?.headers as Record<string, string>)["x-api-key"]).toBe(
        "sk-ant",
      );
      const body = JSON.parse(String(init?.body));
      expect(body.requests).toHaveLength(2);
      expect(body.requests[0]).toMatchObject({
        custom_id: "r0_0",
        params: expect.objectContaining({ model: "claude-test", system: "sys" }),
      });
      return jsonResponse({
        id: "msgbatch_1",
        processing_status: "in_progress",
        request_counts: {
          processing: 2,
          succeeded: 0,
          errored: 0,
          canceled: 0,
          expired: 0,
        },
      });
    }) as unknown as typeof fetch;

    const state = await submitBatch({
      provider: "anthropic",
      model: "claude-test",
      apiKey: "sk-ant",
      requests: makeRequests(2),
      fetchImpl: fetchMock,
    });
    expect(state).toMatchObject({
      providerBatchId: "msgbatch_1",
      status: "processing",
      counts: {
        total: 2,
        completed: 0,
        failed: 0,
        processing: 2,
        canceled: 0,
        expired: 0,
      },
    });
  });

  it("submits Gemini inline batch requests", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-test:batchGenerateContent",
      );
      const body = JSON.parse(String(init?.body));
      const requests = body.batch.input_config.requests.requests;
      expect(requests).toHaveLength(2);
      expect(requests[0].metadata.key).toBe("r0_0");
      expect(requests[0].request.contents[0].parts[0].text).toBe("usr 0");
      return jsonResponse({
        name: "batches/gem-1",
        metadata: { state: "JOB_STATE_PENDING" },
      });
    }) as unknown as typeof fetch;

    const state = await submitBatch({
      provider: "gemini",
      model: "models/gemini-test",
      apiKey: "AIza-test",
      requests: makeRequests(2),
      fetchImpl: fetchMock,
    });
    expect(state.providerBatchId).toBe("batches/gem-1");
    expect(state.status).toBe("submitted");
  });

  it("submits OpenRouter batches with required key order", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("https://openrouter.ai/api/v1/batches");
      const body = JSON.parse(String(init?.body));
      expect(Object.keys(body)).toEqual([
        "endpoint",
        "model",
        "completion_window",
        "requests",
      ]);
      expect(body.endpoint).toBe("/v1/chat/completions");
      expect(body.requests[0].custom_id).toBe("r0_0");
      expect(body.requests[0].body.messages[0]).toEqual({
        role: "system",
        content: "sys",
      });
      return jsonResponse({ id: "or-1", status: "validating" });
    }) as unknown as typeof fetch;

    const state = await submitBatch({
      provider: "openrouter",
      model: "openai/gpt-test",
      apiKey: "sk-or",
      requests: makeRequests(2),
      fetchImpl: fetchMock,
    });
    expect(state).toMatchObject({
      providerBatchId: "or-1",
      status: "submitted",
    });
  });
});

describe("batch fallback conditions", () => {
  it.each([400, 404, 405, 501])(
    "throws BatchUnavailableError on HTTP %i",
    async (status) => {
      const fetchMock = vi.fn(async () =>
        jsonResponse({ error: { message: "nope" } }, status),
      ) as unknown as typeof fetch;
      await expect(
        submitBatch({
          provider: "openai",
          model: "gpt-test",
          apiKey: "sk-test",
          requests: makeRequests(1),
          fetchImpl: fetchMock,
        }),
      ).rejects.toBeInstanceOf(BatchUnavailableError);
    },
  );

  it.each([401, 429])(
    "does not fall back on auth or rate-limit HTTP %i",
    async (status) => {
      const fetchMock = vi.fn(async () =>
        jsonResponse({ error: { message: "denied" } }, status),
      ) as unknown as typeof fetch;
      const error = await submitBatch({
        provider: "openai",
        model: "gpt-test",
        apiKey: "sk-test",
        requests: makeRequests(1),
        fetchImpl: fetchMock,
      }).catch((err) => err);
      expect(error).toBeInstanceOf(BatchProviderError);
      expect(error).not.toBeInstanceOf(BatchUnavailableError);
    },
  );

  it("treats network errors as provider errors, not fallback", async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError("network down");
    }) as unknown as typeof fetch;
    const error = await submitBatch({
      provider: "openai",
      model: "gpt-test",
      apiKey: "sk-test",
      requests: makeRequests(1),
      fetchImpl: fetchMock,
    }).catch((err) => err);
    expect(error).toBeInstanceOf(BatchProviderError);
  });

  it("falls back when STUDIO_DISABLE_BATCH is enabled", async () => {
    vi.stubEnv("STUDIO_DISABLE_BATCH", "1");
    const fetchMock = vi.fn() as unknown as typeof fetch;
    await expect(
      submitBatch({
        provider: "openai",
        model: "gpt-test",
        apiKey: "sk-test",
        requests: makeRequests(1),
        fetchImpl: fetchMock,
      }),
    ).rejects.toBeInstanceOf(BatchUnavailableError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("falls back for unsupported providers", async () => {
    await expect(
      submitBatch({
        provider: "mystery" as LlmProvider,
        model: "m",
        apiKey: "k",
        requests: makeRequests(1),
      }),
    ).rejects.toBeInstanceOf(BatchUnavailableError);
  });
});

describe("status, results, and cancellation", () => {
  it("normalizes OpenAI statuses and prefers text over error results", async () => {
    const pollFetch = vi.fn(async () =>
      jsonResponse({
        id: "batch-1",
        status: "cancelling",
        request_counts: { total: 1, completed: 0, failed: 0 },
      }),
    ) as unknown as typeof fetch;
    const polling = await pollBatch({
      provider: "openai",
      apiKey: "sk-test",
      providerBatchId: "batch-1",
      fetchImpl: pollFetch,
    });
    expect(polling.status).toBe("cancelling");

    const resultsFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "https://api.openai.com/v1/batches/batch-1") {
        return jsonResponse({
          id: "batch-1",
          status: "completed",
          output_file_id: "out-1",
          error_file_id: "err-1",
        });
      }
      if (url.endsWith("/files/out-1/content")) {
        return textResponse(
          [
            JSON.stringify({
              custom_id: "r0_0",
              response: {
                status_code: 200,
                body: { choices: [{ message: { content: "Bonjour" } }] },
              },
            }),
            JSON.stringify({
              custom_id: "r0_1",
              response: {
                status_code: 400,
                body: { error: { message: "bad request" } },
              },
            }),
          ].join("\n"),
        );
      }
      if (url.endsWith("/files/err-1/content")) {
        return textResponse(
          JSON.stringify({
            custom_id: "r0_1",
            response: { status_code: 400, body: { error: "bad" } },
          }) + "\n",
        );
      }
      throw new Error(`unexpected url ${url}`);
    }) as unknown as typeof fetch;

    const results = await fetchBatchResults({
      provider: "openai",
      apiKey: "sk-test",
      providerBatchId: "batch-1",
      fetchImpl: resultsFetch,
    });
    expect(results).toEqual([
      { customId: "r0_0", text: "Bonjour" },
      { customId: "r0_1", error: "bad request" },
    ]);
  });

  it("fetches Anthropic results JSONL and treats ended+cancel as cancelled", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/results")) {
        return textResponse(
          [
            JSON.stringify({
              custom_id: "r0_0",
              result: {
                type: "succeeded",
                message: { content: [{ type: "text", text: "Salut" }] },
              },
            }),
            JSON.stringify({
              custom_id: "r0_1",
              result: {
                type: "errored",
                error: { type: "invalid_request_error", message: "bad input" },
              },
            }),
            JSON.stringify({
              custom_id: "r0_2",
              result: { type: "expired" },
            }),
          ].join("\n"),
        );
      }
      if (init?.method === "POST" && url.endsWith("/cancel")) {
        return jsonResponse({
          id: "msgbatch_1",
          processing_status: "canceling",
          request_counts: { processing: 1, succeeded: 0, errored: 0, canceled: 0, expired: 0 },
        });
      }
      return jsonResponse({
        id: "msgbatch_1",
        processing_status: "ended",
        results_url:
          "https://api.anthropic.com/v1/messages/batches/msgbatch_1/results",
        request_counts: { processing: 0, succeeded: 2, errored: 1, canceled: 0, expired: 0 },
      });
    }) as unknown as typeof fetch;

    const polled = await pollBatch({
      provider: "anthropic",
      apiKey: "sk-ant",
      providerBatchId: "msgbatch_1",
      cancelRequested: true,
      fetchImpl: fetchMock,
    });
    expect(polled.status).toBe("cancelled");

    const results = await fetchBatchResults({
      provider: "anthropic",
      apiKey: "sk-ant",
      providerBatchId: "msgbatch_1",
      fetchImpl: fetchMock,
    });
    expect(results).toEqual([
      { customId: "r0_0", text: "Salut" },
      { customId: "r0_1", error: "bad input" },
      { customId: "r0_2", error: "Anthropic request expired" },
    ]);

    const cancelled = await cancelBatch({
      provider: "anthropic",
      apiKey: "sk-ant",
      providerBatchId: "msgbatch_1",
      fetchImpl: fetchMock,
    });
    expect(cancelled.status).toBe("cancelling");
  });

  it("fetches Gemini inline results keyed by metadata", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        name: "batches/gem-1",
        metadata: { state: "JOB_STATE_SUCCEEDED" },
        response: {
          inlinedResponses: [
            {
              metadata: { key: "r0_0" },
              response: {
                candidates: [
                  { content: { parts: [{ text: "Un" }, { text: " deux" }] } },
                ],
              },
            },
            {
              metadata: { key: "r0_1" },
              error: { code: 400, message: "invalid" },
            },
          ],
        },
      }),
    ) as unknown as typeof fetch;

    const polled = await pollBatch({
      provider: "gemini",
      apiKey: "AIza-test",
      providerBatchId: "batches/gem-1",
      fetchImpl: fetchMock,
    });
    expect(polled.status).toBe("completed");

    const results = await fetchBatchResults({
      provider: "gemini",
      apiKey: "AIza-test",
      providerBatchId: "batches/gem-1",
      customIds: ["r0_0", "r0_1"],
      fetchImpl: fetchMock,
    });
    expect(results).toEqual([
      { customId: "r0_0", text: "Un deux" },
      { customId: "r0_1", error: "invalid" },
    ]);
  });

  it("paginates OpenRouter result pages and maps errors", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "https://openrouter.ai/api/v1/batches/or-1") {
        return jsonResponse({ id: "or-1", status: "completed" });
      }
      if (url.includes("/results") && !url.includes("cursor=")) {
        return jsonResponse({
          data: [
            {
              custom_id: "r0_0",
              response: {
                status_code: 200,
                body: { choices: [{ message: { content: "Premier" } }] },
              },
            },
          ],
          has_more: true,
          next_cursor: "page-2",
        });
      }
      if (url.includes("cursor=page-2")) {
        return jsonResponse({
          data: [
            {
              custom_id: "r0_1",
              response: {
                status_code: 503,
                body: { error: { message: "overloaded" } },
              },
            },
          ],
          has_more: false,
        });
      }
      throw new Error(`unexpected url ${url}`);
    }) as unknown as typeof fetch;

    const results = await fetchBatchResults({
      provider: "openrouter",
      apiKey: "sk-or",
      providerBatchId: "or-1",
      fetchImpl: fetchMock,
    });
    expect(results).toEqual([
      { customId: "r0_0", text: "Premier" },
      { customId: "r0_1", error: "overloaded" },
    ]);
  });

  it("maps missing provider results to item errors", () => {
    const results = mapProviderResults(
      {
        requests: [
          { customId: "r0_0", itemIndex: 0, partIndex: 0 },
          { customId: "r0_1", itemIndex: 0, partIndex: 1 },
        ],
      },
      [{ customId: "r0_0", text: "ok" }],
    );
    expect(results).toEqual([
      { customId: "r0_0", itemIndex: 0, partIndex: 0, text: "ok" },
      {
        customId: "r0_1",
        itemIndex: 0,
        partIndex: 1,
        error: "No result returned by provider",
      },
    ]);
  });
});
