import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/llm-settings/route";
import { resolveApiKeyForProvider, resolveLlmConfig } from "../llm-config";

describe("LLM configuration source", () => {
  beforeEach(() => {
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    vi.stubEnv("LLM_MODEL", "server-model");
    vi.stubEnv("LLM_API_KEY", "server-secret");
  });

  afterEach(() => vi.unstubAllEnvs());

  it("exposes the server settings without returning the secret", async () => {
    const response = GET();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({
      environment: { provider: "anthropic", model: "server-model", configured: true },
    });
  });

  it("uses only the server settings in env mode and for extension requests", () => {
    const envMode = { mode: "env", provider: "openai", model: "custom", apiKey: "custom-key" };
    const expected = { provider: "anthropic", model: "server-model", apiKey: "server-secret" };
    expect(resolveLlmConfig(envMode).config).toEqual(expected);
    expect(resolveLlmConfig(undefined).config).toEqual(expected);
    expect(resolveApiKeyForProvider(envMode, "anthropic")).toBe("server-secret");
    expect(resolveApiKeyForProvider(envMode, "openai")).toBeNull();
  });

  it("keeps manual models and keys separate, including for batch follow-up", () => {
    const override = { mode: "override", provider: "anthropic", model: "custom", apiKey: "custom-key" };
    expect(resolveLlmConfig(override).config).toEqual({
      provider: "anthropic", model: "custom", apiKey: "custom-key",
    });
    expect(resolveApiKeyForProvider(override, "anthropic")).toBe("custom-key");
    const noKey = { ...override, apiKey: "" };
    expect(resolveLlmConfig(noKey).config).toBeUndefined();
    expect(resolveApiKeyForProvider(noKey, "anthropic")).toBeNull();
  });
});
