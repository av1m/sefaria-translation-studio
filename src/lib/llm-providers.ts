export type LlmProvider = "openai" | "anthropic" | "gemini" | "openrouter";

export const LLM_PROVIDERS: { id: LlmProvider; label: string }[] = [
  { id: "openai", label: "OpenAI" },
  { id: "anthropic", label: "Anthropic" },
  { id: "gemini", label: "Google Gemini" },
  { id: "openrouter", label: "OpenRouter" },
];

/**
 * Suggestions only: the model field is a free-text input, so any model ID the
 * provider accepts can be typed manually.
 */
export const MODEL_OPTIONS: Record<LlmProvider, string[]> = {
  openai: [
    "gpt-6.3-astra",
    "gpt-6.2-sol",
    "gpt-6.1-terra",
    "gpt-6-luna",
  ],
  anthropic: [
    "claude-fable-5-2",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "claude-haiku-5-5",
    "claude-fable-5-1",
    "claude-opus-5",
    "claude-sonnet-5",
  ],
  gemini: [
    "gemini-4-carbon",
    "gemini-4-neon",
    "gemini-4-hydrogen",
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash-lite",
  ],
  openrouter: [
    "openai/gpt-6.3-astra",
    "openai/gpt-6.2-sol",
    "openai/gpt-6.1-terra",
    "openai/gpt-6-luna",
    "anthropic/claude-fable-5.2",
    "anthropic/claude-sonnet-5.5",
    "anthropic/claude-haiku-5.5",
    "google/gemini-4-carbon",
    "google/gemini-4-neon",
    "google/gemini-4-hydrogen",
    "google/gemini-3.8-flash",
  ],
};

export const DEFAULT_LLM_MODELS: Record<LlmProvider, string> = {
  openai: "gpt-6.1-terra",
  anthropic: "claude-sonnet-5-5",
  gemini: "gemini-4-hydrogen",
  openrouter: "openai/gpt-6.1-terra",
};

export const API_KEY_PLACEHOLDERS: Record<LlmProvider, string> = {
  openai: "sk-...",
  anthropic: "sk-ant-...",
  gemini: "AIza...",
  openrouter: "sk-or-v1-...",
};

export function isLlmProvider(value: unknown): value is LlmProvider {
  return (
    value === "openai" ||
    value === "anthropic" ||
    value === "gemini" ||
    value === "openrouter"
  );
}

export function defaultModelForProvider(provider: string): string {
  return isLlmProvider(provider)
    ? DEFAULT_LLM_MODELS[provider]
    : DEFAULT_LLM_MODELS.openai;
}
