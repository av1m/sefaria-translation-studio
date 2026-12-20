import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { POST as batchPost } from "../../app/api/batch/route";
import type { BatchItemResult, BatchJobSummary } from "../batch-types";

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

async function postBatch(body: unknown): Promise<{
  status: number;
  data: {
    job: BatchJobSummary;
    jobs: BatchJobSummary[];
    items: BatchItemResult[];
    error?: string;
    code?: string;
    fallback?: boolean;
  };
}> {
  const res = await batchPost(
    new Request("http://localhost:3000/api/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, data: await res.json() };
}

const item = {
  ref: "Genesis 1:1",
  source: ["In the beginning", "And the earth"],
  targetLanguage: "fr",
  contextPack: { notes: "Formal" },
};

let jobsDir: string;

beforeEach(async () => {
  jobsDir = await mkdtemp(join(tmpdir(), "batch-route-"));
  vi.stubEnv("STUDIO_BATCH_JOBS_DIR", jobsDir);
  vi.stubEnv("LLM_API_KEY", "");
  vi.stubEnv("LLM_PROVIDER", "");
  vi.stubEnv("LLM_MODEL", "");
  vi.stubEnv("STUDIO_DISABLE_BATCH", "");
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(jobsDir, { recursive: true, force: true });
});

describe("POST /api/batch validation", () => {
  it("rejects malformed bodies, actions, modes, and missing keys", async () => {
    const noBody = await batchPost(
      new Request("http://localhost:3000/api/batch", {
        method: "POST",
        body: "{",
      }),
    );
    expect(noBody.status).toBe(400);

    expect((await postBatch({ action: "unknown" })).status).toBe(400);
    expect((await postBatch({ action: "status" })).status).toBe(400);
    expect((await postBatch({ action: "status", id: "missing" })).status).toBe(404);
    expect(
      (
        await postBatch({
          action: "create",
          mode: "nope",
          indexTitle: "Genesis",
          items: [item],
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await postBatch({
          action: "create",
          mode: "chapter",
          indexTitle: "Genesis",
          items: [],
        })
      ).status,
    ).toBe(400);
    for (const badIndexTitle of [42, "", "   "]) {
      expect(
        (
          await postBatch({
            action: "create",
            mode: "chapter",
            indexTitle: "Genesis",
            targetLanguage: "fr",
            items: [{ ...item, indexTitle: badIndexTitle }],
            llmConfig: { provider: "openai", model: "gpt-test", apiKey: "sk-test" },
          })
        ).status,
      ).toBe(400);
    }
    const noKey = await postBatch({
      action: "create",
      mode: "chapter",
      indexTitle: "Genesis",
      targetLanguage: "fr",
      items: [item],
      llmConfig: { provider: "openai", model: "gpt-test", apiKey: "" },
    });
    expect(noKey.status).toBe(500);
    expect(noKey.data.error).toMatch(/API key/);
  });
});

describe("POST /api/batch lifecycle", () => {
  it("creates, polls, auto-fetches results, imports, and lists a job", async () => {
    let pollCount = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/v1/files")) {
        return jsonResponse({ id: "file-1" });
      }
      if (url.endsWith("/v1/batches") && init?.method === "POST") {
        return jsonResponse({
          id: "batch-1",
          status: "validating",
          request_counts: { total: 2, completed: 0, failed: 0 },
        });
      }
      if (url.endsWith("/v1/batches/batch-1")) {
        pollCount++;
        if (pollCount === 1) {
          return jsonResponse({
            id: "batch-1",
            status: "in_progress",
            request_counts: { total: 2, completed: 0, failed: 0 },
          });
        }
        return jsonResponse({
          id: "batch-1",
          status: "completed",
          output_file_id: "out-1",
          request_counts: { total: 2, completed: 2, failed: 0 },
        });
      }
      if (url.endsWith("/v1/files/out-1/content")) {
        return textResponse(
          [
            JSON.stringify({
              custom_id: "r0_0",
              response: {
                status_code: 200,
                body: { choices: [{ message: { content: "Au commencement" } }] },
              },
            }),
            JSON.stringify({
              custom_id: "r0_1",
              response: {
                status_code: 200,
                body: { choices: [{ message: { content: "Et la terre" } }] },
              },
            }),
          ].join("\n"),
        );
      }
      throw new Error(`unexpected url ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const created = await postBatch({
      action: "create",
      mode: "chapter",
      indexTitle: "Genesis",
      targetLanguage: "fr",
      items: [{ ...item, indexTitle: "Rashi on Genesis" }],
      llmConfig: { provider: "openai", model: "gpt-test", apiKey: "sk-test" },
    });
    expect(created.status).toBe(200);
    const job = created.data.job;
    expect(job.id).toMatch(/^batch_/);
    expect(job).toMatchObject({
      provider: "openai",
      model: "gpt-test",
      status: "submitted",
      targetLanguage: "fr",
      indexTitle: "Genesis",
      mode: "chapter",
      resultsReady: false,
    });
    expect(job.counts).toMatchObject({ total: 2, completed: 0, failed: 0 });

    const earlyImport = await postBatch({ action: "import", id: job.id });
    expect(earlyImport.status).toBe(409);
    expect(earlyImport.data.error).toMatch(/not complete/);

    const firstPoll = await postBatch({
      action: "status",
      id: job.id,
      llmConfig: { provider: "openai", apiKey: "sk-test" },
    });
    expect(firstPoll.status).toBe(200);
    expect(firstPoll.data.job.status).toBe("processing");
    expect(firstPoll.data.job.resultsReady).toBe(false);

    const secondPoll = await postBatch({
      action: "status",
      id: job.id,
      llmConfig: { provider: "openai", apiKey: "sk-test" },
    });
    expect(secondPoll.status).toBe(200);
    expect(secondPoll.data.job.status).toBe("completed");
    expect(secondPoll.data.job.resultsReady).toBe(true);
    expect(secondPoll.data.job.counts).toMatchObject({
      total: 2,
      completed: 2,
      failed: 0,
    });
    expect(secondPoll.data.job.itemResults).toEqual([
      {
        index: 0,
        ref: "Genesis 1:1",
        indexTitle: "Rashi on Genesis",
        drafts: ["Au commencement", "Et la terre"],
        complete: true,
        errors: [],
      },
    ]);

    const imported = await postBatch({
      action: "import",
      id: job.id,
      llmConfig: { provider: "openai", apiKey: "sk-test" },
    });
    expect(imported.status).toBe(200);
    expect(imported.data.items).toEqual([
      {
        index: 0,
        ref: "Genesis 1:1",
        indexTitle: "Rashi on Genesis",
        drafts: ["Au commencement", "Et la terre"],
        complete: true,
        errors: [],
      },
    ]);
    expect(imported.data.job.importedAt).toBeTruthy();

    const listed = await postBatch({ action: "list" });
    expect(listed.status).toBe(200);
    expect(listed.data.jobs).toHaveLength(1);
    expect(listed.data.jobs[0].id).toBe(job.id);
    expect(listed.data.jobs[0].importedAt).toBeTruthy();
  });

  it("reports incomplete results with 409 on import", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/v1/files")) return jsonResponse({ id: "file-2" });
      if (url.endsWith("/v1/batches") && init?.method === "POST") {
        return jsonResponse({
          id: "batch-2",
          status: "validating",
          request_counts: { total: 1, completed: 0, failed: 0 },
        });
      }
      if (url.endsWith("/v1/batches/batch-2")) {
        return jsonResponse({
          id: "batch-2",
          status: "completed",
          output_file_id: "out-2",
          request_counts: { total: 1, completed: 1, failed: 0 },
        });
      }
      if (url.endsWith("/v1/files/out-2/content")) {
        return textResponse(
          JSON.stringify({
            custom_id: "r0_0",
            response: {
              status_code: 500,
              body: { error: { message: "model failed" } },
            },
          }) + "\n",
        );
      }
      throw new Error(`unexpected url ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const created = await postBatch({
      action: "create",
      mode: "book",
      indexTitle: "Genesis",
      targetLanguage: "fr",
      items: [{ ...item, source: "In the beginning" }],
      llmConfig: { provider: "openai", model: "gpt-test", apiKey: "sk-test" },
    });
    expect(created.status).toBe(200);
    const jobId = created.data.job.id;

    const status = await postBatch({
      action: "status",
      id: jobId,
      llmConfig: { provider: "openai", apiKey: "sk-test" },
    });
    expect(status.status).toBe(200);
    expect(status.data.job.status).toBe("completed");
    expect(status.data.job.itemResults[0]).toMatchObject({
      complete: false,
      errors: ["model failed"],
    });

    const imported = await postBatch({ action: "import", id: jobId });
    expect(imported.status).toBe(409);
    expect(imported.data.error).toMatch(/incomplete/);
    expect(imported.data.job.id).toBe(jobId);
  });
});

describe("POST /api/batch fallback and cancel", () => {
  it("returns 422 fallback code when provider batch API is unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ error: { message: "not found" } }, 404)),
    );
    const res = await postBatch({
      action: "create",
      mode: "chapter",
      indexTitle: "Genesis",
      targetLanguage: "fr",
      items: [item],
      llmConfig: { provider: "openai", model: "gpt-test", apiKey: "sk-test" },
    });
    expect(res.status).toBe(422);
    expect(res.data.code).toBe("BATCH_UNAVAILABLE");
    expect(res.data.fallback).toBe(true);
    expect((await postBatch({ action: "list" })).data.jobs).toEqual([]);
  });

  it("does not return a fallback flag on auth errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ error: { message: "bad key" } }, 401)),
    );
    const res = await postBatch({
      action: "create",
      mode: "chapter",
      indexTitle: "Genesis",
      targetLanguage: "fr",
      items: [item],
      llmConfig: { provider: "openai", model: "gpt-test", apiKey: "sk-bad" },
    });
    expect(res.status).toBe(502);
    expect(res.data.error).toMatch(/bad key/);
    expect(res.data.fallback).toBeUndefined();
  });

  it("returns 422 fallback when STUDIO_DISABLE_BATCH=1", async () => {
    vi.stubEnv("STUDIO_DISABLE_BATCH", "1");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await postBatch({
      action: "create",
      mode: "chapter",
      indexTitle: "Genesis",
      targetLanguage: "fr",
      items: [item],
      llmConfig: { provider: "openai", model: "gpt-test", apiKey: "sk-test" },
    });
    expect(res.status).toBe(422);
    expect(res.data.fallback).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses env fallback key for polling and cancels a batch job", async () => {
    vi.stubEnv("LLM_PROVIDER", "openai");
    vi.stubEnv("LLM_MODEL", "gpt-test");
    vi.stubEnv("LLM_API_KEY", "sk-env");
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const auth = (init?.headers as Record<string, string> | undefined)
        ?.Authorization;
      if (url.endsWith("/v1/files")) {
        expect(auth).toBe("Bearer sk-env");
        return jsonResponse({ id: "file-env" });
      }
      if (url.endsWith("/v1/batches") && init?.method === "POST") {
        expect(auth).toBe("Bearer sk-env");
        return jsonResponse({
          id: "batch-env",
          status: "validating",
          request_counts: { total: 1, completed: 0, failed: 0 },
        });
      }
      if (url.endsWith("/v1/batches/batch-env/cancel")) {
        expect(auth).toBe("Bearer sk-env");
        return jsonResponse({
          id: "batch-env",
          status: "cancelling",
          request_counts: { total: 1, completed: 0, failed: 0 },
        });
      }
      if (url.endsWith("/v1/batches/batch-env")) {
        expect(auth).toBe("Bearer sk-env");
        return jsonResponse({
          id: "batch-env",
          status: "in_progress",
          request_counts: { total: 1, completed: 0, failed: 0 },
        });
      }
      throw new Error(`unexpected url ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const created = await postBatch({
      action: "create",
      mode: "chapter",
      indexTitle: "Genesis",
      targetLanguage: "fr",
      items: [item],
    });
    expect(created.status).toBe(200);
    const id = created.data.job.id;

    const cancelled = await postBatch({
      action: "cancel",
      id,
      llmConfig: { provider: "openai", apiKey: "sk-env" },
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.data.job.status).toBe("cancelling");
    expect(cancelled.data.job.cancelRequested).toBe(true);

    const polled = await postBatch({ action: "status", id });
    expect(polled.status).toBe(200);
    expect(polled.data.job.status).toBe("cancelling");
    expect(polled.data.job.cancelRequested).toBe(true);
  });
});
