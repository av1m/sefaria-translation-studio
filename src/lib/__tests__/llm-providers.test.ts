import { describe, it, expect } from "vitest";
import {
  API_KEY_PLACEHOLDERS,
  DEFAULT_LLM_MODELS,
  LLM_PROVIDERS,
  MODEL_OPTIONS,
  defaultModelForProvider,
  isLlmProvider,
} from "../llm-providers";

describe("llm-providers", () => {
  it("lists OpenAI, Anthropic, Gemini, and OpenRouter", () => {
    expect(LLM_PROVIDERS.map((provider) => provider.id)).toEqual([
      "openai",
      "anthropic",
      "gemini",
      "openrouter",
    ]);
  });

  it("has suggestions, defaults, and key placeholders for every provider", () => {
    for (const provider of LLM_PROVIDERS) {
      expect(MODEL_OPTIONS[provider.id].length).toBeGreaterThan(0);
      expect(DEFAULT_LLM_MODELS[provider.id]).toBeTruthy();
      expect(API_KEY_PLACEHOLDERS[provider.id]).toBeTruthy();
    }
  });

  it("validates provider ids and falls back to the OpenAI default", () => {
    expect(isLlmProvider("openai")).toBe(true);
    expect(isLlmProvider("gemini")).toBe(true);
    expect(isLlmProvider("unknown")).toBe(false);
    expect(defaultModelForProvider("openrouter")).toBe(
      DEFAULT_LLM_MODELS.openrouter,
    );
    expect(defaultModelForProvider("unknown")).toBe(DEFAULT_LLM_MODELS.openai);
  });
});
