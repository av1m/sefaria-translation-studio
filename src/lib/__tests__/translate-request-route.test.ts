import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { POST as translateRequestPost } from "../../app/api/translate-request/route";
import { GET as versionFileGet, POST as versionFilePost } from "../../app/api/version-file/route";
import { VersionFileStore } from "../version-file-store";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function postTranslate(body: unknown): Promise<{
  status: number;
  data: { drafts?: string[]; error?: string; targetLanguage?: string };
}> {
  const res = await translateRequestPost(
    new Request("http://localhost:3000/api/translate-request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, data: await res.json() };
}

const llmConfig = { provider: "openai", model: "gpt-test", apiKey: "sk-test" };

function postVersion(body: unknown) {
  return versionFilePost(new Request("http://localhost:3000/api/version-file", {
    method: "POST",
    body: JSON.stringify(body),
  }));
}

function sefariaPayload(overrides: Record<string, unknown> = {}) {
  return {
    ref: "Genesis 1:2",
    indexTitle: "Genesis",
    versions: [
      {
        versionTitle: "Miqra",
        language: "he",
        actualLanguage: "he",
        isPrimary: true,
        isSource: true,
        text: "וְהָאָרֶץ הָיְתָה",
      },
      {
        versionTitle: "JPS",
        language: "en",
        actualLanguage: "en",
        isPrimary: false,
        isSource: false,
        text: "Now the earth was",
      },
    ],
    prev: "Genesis 1:1",
    next: "Genesis 1:3",
    ...overrides,
  };
}

type OpenAiBody = { model: string; messages: { content: string }[] };

function installFetch(options: {
  sefaria?: (ref: string) => unknown;
  llm?: (body: OpenAiBody, callIndex: number) => Response;
} = {}) {
  const openAiBodies: OpenAiBody[] = [];
  let llmCalls = 0;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === "www.sefaria.org") {
      const ref = decodeURIComponent(
        url.pathname.slice("/api/v3/texts/".length),
      );
      if (options.sefaria) {
        const payload = options.sefaria(ref);
        if (payload instanceof Response) return payload;
        if (payload) return jsonResponse(payload);
      }
      if (ref === "Genesis 1:1") {
        return jsonResponse(
          sefariaPayload({
            ref: "Genesis 1:1",
            versions: [
              {
                versionTitle: "Miqra",
                language: "he",
                actualLanguage: "he",
                isPrimary: true,
                isSource: true,
                text: "בְּרֵאשִׁית בָּרָא",
              },
            ],
            prev: null,
            next: "Genesis 1:2",
          }),
        );
      }
      return jsonResponse(sefariaPayload());
    }
    if (url.hostname === "api.openai.com") {
      llmCalls++;
      const body = JSON.parse(String(init?.body));
      openAiBodies.push(body);
      if (options.llm) return options.llm(body, llmCalls);
      return jsonResponse({
        choices: [{ message: { content: "Et la terre était" } }],
      });
    }
    throw new Error(`unexpected fetch ${url.toString()}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, openAiBodies };
}

let versionsDir: string;

beforeEach(async () => {
  versionsDir = await mkdtemp(join(tmpdir(), "translate-request-"));
  vi.stubEnv("STUDIO_VERSIONS_DIR", versionsDir);
  vi.stubEnv("LLM_API_KEY", "");
  vi.stubEnv("LLM_PROVIDER", "");
  vi.stubEnv("LLM_MODEL", "");
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(versionsDir, { recursive: true, force: true });
});

describe("POST /api/translate-request validation", () => {
  it("returns 400 for missing ref and invalid JSON", async () => {
    const missing = await postTranslate({ targetLanguage: "fr" });
    expect(missing.status).toBe(400);
    expect(missing.data.error).toMatch(/Missing ref/);

    const invalid = await translateRequestPost(
      new Request("http://localhost:3000/api/translate-request", {
        method: "POST",
        body: "{",
      }),
    );
    expect(invalid.status).toBe(400);
  });

  it("returns config errors when generation needs a key", async () => {
    const res = await postTranslate({
      ref: "Genesis 1:2",
      targetLanguage: "fr",
      llmConfig: { provider: "openai", model: "gpt-test", apiKey: "" },
    });
    expect(res.status).toBe(500);
    expect(res.data.error).toMatch(/API key/);
  });
});

describe("POST /api/translate-request generation", () => {
  it("uses English helper as source with Hebrew original and previous context, then saves", async () => {
    const { fetchMock, openAiBodies } = installFetch();
    const res = await postTranslate({
      ref: "Genesis 1:2",
      targetLanguage: "fr",
      llmConfig,
    });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({
      success: true,
      alreadyExists: false,
      saved: true,
      ref: "Genesis 1:2",
      indexTitle: "Genesis",
      targetLanguage: "fr",
      drafts: ["Et la terre était"],
    });

    expect(openAiBodies).toHaveLength(1);
    const prompt = openAiBodies[0].messages.map((m) => m.content).join("\n");
    expect(prompt).toContain('<source xml:lang="en" ref="Genesis 1:2">');
    expect(prompt).toContain("Now the earth was");
    expect(prompt).toContain('<original xml:lang="he"');
    expect(prompt).toContain("וְהָאָרֶץ הָיְתָה");
    expect(prompt).toContain("<context");
    expect(prompt).toContain("בְּרֵאשִׁית בָּרָא");
    expect(prompt).toContain("French");

    const store = new VersionFileStore(versionsDir);
    const stored = await store.load("Genesis", "fr");
    expect(stored?.segments["Genesis 1:2"]).toBe("Et la terre était");
    expect(await store.exportCSV("Genesis", "fr")).toContain(
      "\nGenesis 1:2,Et la terre était",
    );

    const callsBeforeRetry = fetchMock.mock.calls.length;
    const retry = await postTranslate({
      ref: "Genesis 1:2",
      targetLanguage: "fr",
      llmConfig,
    });
    expect(retry.status).toBe(200);
    expect(retry.data).toMatchObject({
      success: true,
      alreadyExists: true,
      ref: "Genesis 1:2",
      targetLanguage: "fr",
      drafts: ["Et la terre était"],
    });
    expect(fetchMock.mock.calls.length).toBe(callsBeforeRetry);
  });

  it("uses Hebrew source when no English helper exists", async () => {
    const { openAiBodies } = installFetch({
      sefaria: () =>
        sefariaPayload({
          versions: [
            {
              versionTitle: "Miqra",
              language: "he",
              actualLanguage: "he",
              isPrimary: true,
              isSource: true,
              text: "וְהָאָרֶץ הָיְתָה",
            },
          ],
        }),
      llm: () =>
        jsonResponse({
          choices: [{ message: { content: "La terre était" } }],
        }),
    });
    const res = await postTranslate({
      ref: "Genesis 1:2",
      targetLanguage: "fr",
      llmConfig,
    });
    expect(res.status).toBe(200);
    expect(res.data.drafts).toEqual(["La terre était"]);
    const userPrompt = String(openAiBodies[0].messages[1].content);
    expect(userPrompt).toContain('<source xml:lang="he" ref="Genesis 1:2">');
    expect(userPrompt).not.toContain("<original");
  });

  it("normalizes full target language names and env fallback config", async () => {
    vi.stubEnv("LLM_PROVIDER", "openai");
    vi.stubEnv("LLM_MODEL", "gpt-env");
    vi.stubEnv("LLM_API_KEY", "sk-env");
    const { openAiBodies } = installFetch({
      llm: () =>
        jsonResponse({
          choices: [{ message: { content: "Y la tierra era" } }],
        }),
    });
    const res = await postTranslate({
      ref: "Genesis 1:2",
      targetLanguage: "Spanish",
    });
    expect(res.status).toBe(200);
    expect(res.data.targetLanguage).toBe("es");
    expect(res.data.drafts).toEqual(["Y la tierra era"]);
    expect(openAiBodies[0].model).toBe("gpt-env");
    const stored = await new VersionFileStore(versionsDir).load("Genesis", "es");
    expect(stored?.segments["Genesis 1:2"]).toBe("Y la tierra era");
  });

  it("returns existing local segment without calling Sefaria or the LLM", async () => {
    const saved = await postVersion({
      indexTitle: "Genesis",
      ref: "https://www.sefaria.org/Genesis.1.1?lang=bi",
      drafts: ["Déjà local"],
      actualLanguage: "fr",
    });
    expect(saved.status).toBe(200);
    const version = await versionFileGet(
      new NextRequest("http://localhost:3000/api/version-file?indexTitle=Genesis"),
    );
    expect((await version.json()).segments).toEqual({ "Genesis 1:1": ["Déjà local"] });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const res = await postTranslate({
      ref: "Genesis.1.1",
      targetLanguage: "fr",
      llmConfig: { provider: "openai", model: "gpt-test", apiKey: "" },
    });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({
      success: true,
      alreadyExists: true,
      ref: "Genesis 1:1",
      targetLanguage: "fr",
      drafts: ["Déjà local"],
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("finds legacy dotted keys before needing an API key or network", async () => {
    await new VersionFileStore(versionsDir).save("Genesis", "Genesis 1:1", "Local", "fr");
    const path = join(versionsDir, "Genesis__fr.json");
    const legacy = (await readFile(path, "utf-8")).replace("Genesis 1:1", "Genesis.1.1");
    await writeFile(path, legacy);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const res = await postTranslate({ ref: "Genesis 1:1", targetLanguage: "fr" });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({
      alreadyExists: true,
      ref: "Genesis 1:1",
      drafts: ["Local"],
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await readFile(path, "utf-8")).toBe(legacy);
  });

  it("looks in the Sefaria Index when the guessed Index has unrelated local drafts", async () => {
    const store = new VersionFileStore(versionsDir);
    await store.save("Gen", "Gen 1:1", "Unrelated", "fr");
    await store.save("Genesis", "Genesis 1:2", "Local", "fr");
    const { fetchMock, openAiBodies } = installFetch();

    const res = await postTranslate({ ref: "Gen.1.2", targetLanguage: "fr", llmConfig });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({
      alreadyExists: true,
      indexTitle: "Genesis",
      drafts: ["Local"],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(openAiBodies).toHaveLength(0);
  });

  it("reports a corrupt local Version without generation or changes to disk", async () => {
    const path = join(versionsDir, "Genesis__fr.json");
    await writeFile(path, "{");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const res = await postTranslate({ ref: "Genesis 1:2", targetLanguage: "fr", llmConfig });
    expect(res.status).toBe(500);
    expect(res.data.error).toMatch(/Invalid Version file/);
    expect(fetchMock).not.toHaveBeenCalled();

    const saved = await postVersion({
      indexTitle: "Genesis",
      ref: "Genesis 1:2",
      drafts: ["Replacement"],
      actualLanguage: "fr",
    });
    expect(saved.status).toBe(500);
    expect((await saved.json()).error).toMatch(/Invalid Version file/);
    expect(await readFile(path, "utf-8")).toBe("{");
  });

  it("returns 502 when Sefaria fails and 422 when no source version exists", async () => {
    installFetch({
      sefaria: () => jsonResponse({ error: "nope" }, 500),
    });
    const failed = await postTranslate({
      ref: "Genesis 1:2",
      targetLanguage: "fr",
      llmConfig,
    });
    expect(failed.status).toBe(502);
    expect(failed.data.error).toMatch(/Sefaria API error/);

    installFetch({
      sefaria: () =>
        sefariaPayload({
          versions: [
            {
              versionTitle: "JPS",
              language: "en",
              actualLanguage: "en",
              text: "Now the earth was",
            },
          ],
        }),
    });
    const noSource = await postTranslate({
      ref: "Genesis 1:2",
      targetLanguage: "fr",
      llmConfig,
    });
    expect(noSource.status).toBe(422);
    expect(noSource.data.error).toMatch(/No source version/);
  });
});
