import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  assemblePrompt,
  defaultLlmCaller,
  generateDraft,
  LlmCaller,
  DraftRequest,
} from "../draft-engine";

const stubCaller = vi.fn<LlmCaller>(async () => "Traduction française");

const baseLlmConfig = { provider: "openai", model: "gpt-4o", apiKey: "sk-test" };

function mockFetchJson(payload: unknown, status = 200) {
  const fetchMock = vi.fn<typeof fetch>(async () =>
    new Response(JSON.stringify(payload), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("assemblePrompt", () => {
  it("single source includes <source> with Hebrew text", () => {
    const { user } = assemblePrompt("בראשית ברא", {}, "Genesis.1.1");
    expect(user).toContain("<source xml:lang=\"he\" ref=\"Genesis.1.1\">");
    expect(user).toContain("בראשית ברא");
  });

  it("includes <reference> block for English helper", () => {
    const { user } = assemblePrompt("בראשית", {
      helpers: [{ lang: "en", text: "In the beginning" }],
    }, "Genesis.1.1");
    expect(user).toContain('<reference xml:lang="en" role="helper" do_not_translate="true">');
    expect(user).toContain("In the beginning");
  });

  it("omits <reference> when helpers undefined", () => {
    const { user } = assemblePrompt("בראשית", {}, "Genesis.1.1");
    expect(user).not.toContain("<reference");
  });

  it("includes <context> for previous segments", () => {
    const { user } = assemblePrompt("בראשית", {
      previousSegments: ["וַיְהִי עֶרֶב"],
    }, "Genesis.1.1");
    expect(user).toContain('<context xml:lang="he" role="previous" do_not_translate="true">');
    expect(user).toContain("וַיְהִי עֶרֶב");
  });

  it("omits <context> when no previous segments", () => {
    const { user } = assemblePrompt("בראשית", {}, "Genesis.1.1");
    expect(user).not.toContain("<context");
  });

  it("includes <glossary> with matching terms", () => {
    const { user } = assemblePrompt("בראשית", {
      glossary: [{ source: "בראשית", french: "Au commencement" }],
    }, "Genesis.1.1");
    expect(user).toContain("<glossary>");
    expect(user).toContain("בראשית → Au commencement");
  });

  it("omits <glossary> when empty", () => {
    const { user } = assemblePrompt("בראשית", { glossary: [] }, "Genesis.1.1");
    expect(user).not.toContain("<glossary>");
  });

  it("includes <notes> when provided", () => {
    const { user } = assemblePrompt("בראשית", {
      notes: "Use vous form",
    }, "Genesis.1.1");
    expect(user).toContain("<notes>");
    expect(user).toContain("Use vous form");
  });

  it("omits <notes> when empty", () => {
    const { user } = assemblePrompt("בראשית", {}, "Genesis.1.1");
    expect(user).not.toContain("<notes>");
  });

  it("system prompt mentions reproducing HTML tags", () => {
    const { system } = assemblePrompt("בראשית", {}, "Genesis.1.1");
    expect(system).toContain("HTML");
    expect(system).toMatch(/[Rr]eproduce.*HTML/);
  });

  it("ref appears in source block attribute", () => {
    const { user } = assemblePrompt("בראשית", {}, "Rashi.Genesis.1.1.1");
    expect(user).toContain('ref="Rashi.Genesis.1.1.1"');
  });
});

describe("generateDraft", () => {
  beforeEach(() => { stubCaller.mockClear(); });

  it("returns 1 draft for single source", async () => {
    const req: DraftRequest = {
      ref: "Genesis.1.1",
      source: "בראשית ברא",
      contextPack: {},
      targetLanguage: "fr",
      llmConfig: baseLlmConfig,
    };
    const result = await generateDraft(req, stubCaller);
    expect(result.drafts).toHaveLength(1);
    expect(result.drafts[0]).toBe("Traduction française");
    expect(result.ref).toBe("Genesis.1.1");
  });

  it("handles multi-comment with 3 sources", async () => {
    const req: DraftRequest = {
      ref: "Rashi.Genesis.1.1",
      source: ["comment1", "comment2", "comment3"],
      contextPack: {},
      targetLanguage: "fr",
      llmConfig: baseLlmConfig,
    };
    const result = await generateDraft(req, stubCaller);
    expect(result.drafts).toHaveLength(3);
    expect(stubCaller).toHaveBeenCalledTimes(3);
  });
});

describe("defaultLlmCaller providers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("calls OpenAI chat completions", async () => {
    const fetchMock = mockFetchJson({
      choices: [{ message: { content: "Bonjour" } }],
    });
    const result = await defaultLlmCaller(
      { system: "sys", user: "usr" },
      { provider: "openai", model: "gpt-6.1-terra", apiKey: "sk-test" },
    );
    expect(result).toBe("Bonjour");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer sk-test");
    const body = JSON.parse(String(init?.body));
    expect(body.model).toBe("gpt-6.1-terra");
    expect(body.messages[0]).toEqual({ role: "system", content: "sys" });
  });

  it("calls Anthropic messages", async () => {
    const fetchMock = mockFetchJson({
      content: [{ type: "text", text: "Bonjour" }],
    });
    const result = await defaultLlmCaller(
      { system: "sys", user: "usr" },
      {
        provider: "anthropic",
        model: "claude-sonnet-5-5",
        apiKey: "sk-ant-test",
      },
    );
    expect(result).toBe("Bonjour");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(new Headers(init?.headers).get("x-api-key")).toBe("sk-ant-test");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: "claude-sonnet-5-5",
      system: "sys",
    });
  });

  it("calls Gemini generateContent", async () => {
    const fetchMock = mockFetchJson({
      candidates: [
        { content: { parts: [{ text: "Bon" }, { text: "jour" }] } },
      ],
    });
    const result = await defaultLlmCaller(
      { system: "sys", user: "usr" },
      {
        provider: "gemini",
        model: "gemini-4-hydrogen",
        apiKey: "AIza-test",
      },
    );
    expect(result).toBe("Bonjour");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent",
    );
    expect(new Headers(init?.headers).get("x-goog-api-key")).toBe("AIza-test");
    const body = JSON.parse(String(init?.body));
    expect(body.systemInstruction.parts[0].text).toBe("sys");
    expect(body.contents[0].parts[0].text).toBe("usr");
  });

  it("calls OpenRouter chat completions", async () => {
    const fetchMock = mockFetchJson({
      choices: [{ message: { content: "Bonjour" } }],
    });
    const result = await defaultLlmCaller(
      { system: "sys", user: "usr" },
      {
        provider: "openrouter",
        model: "openai/gpt-6.1-terra",
        apiKey: "sk-or-test",
      },
    );
    expect(result).toBe("Bonjour");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer sk-or-test");
    expect(JSON.parse(String(init?.body)).model).toBe("openai/gpt-6.1-terra");
  });

  it("surfaces provider error messages", async () => {
    mockFetchJson({ error: { message: "invalid api key" } }, 401);
    await expect(
      defaultLlmCaller(
        { system: "sys", user: "usr" },
        { provider: "openai", model: "gpt-6.1-terra", apiKey: "bad" },
      ),
    ).rejects.toThrow("OpenAI API error: invalid api key");
  });
});
