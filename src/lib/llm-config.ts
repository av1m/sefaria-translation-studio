import {
  defaultModelForProvider,
  isLlmProvider,
  type LlmProvider,
} from "./llm-providers";

export interface ResolvedLlmConfig {
  provider: LlmProvider;
  model: string;
  apiKey: string;
}

export interface ResolvedLlmConfigResult {
  config?: ResolvedLlmConfig;
  error?: string;
  status?: number;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readEnvConfig() {
  return {
    provider: process.env.LLM_PROVIDER || "openai",
    model: (process.env.LLM_MODEL || "").trim(),
    apiKey: (process.env.LLM_API_KEY || "").trim(),
  };
}

export function getEnvLlmSettings() {
  const { provider, model, apiKey } = readEnvConfig();
  if (!isLlmProvider(provider)) return null;
  return { provider, model: model || defaultModelForProvider(provider), configured: Boolean(apiKey) };
}

/**
 * Explicit modes keep credentials and models from different sources separate.
 * Older clients omitting the mode can still use matching environment defaults.
 */
export function resolveLlmConfig(raw: unknown): ResolvedLlmConfigResult {
  const settings = asRecord(raw);
  const input = settings.mode === "env" ? {} : settings;
  const env = readEnvConfig();
  const provider = input.provider || env.provider;
  if (!isLlmProvider(provider)) {
    return {
      error: `Unsupported LLM provider: ${String(provider)}`,
      status: 400,
    };
  }

  const inputModel =
    typeof input.model === "string" && input.model.trim()
      ? input.model.trim()
      : "";
  const useEnvDefaults = settings.mode !== "override" && provider === env.provider;
  const model =
    inputModel || (useEnvDefaults ? env.model : "") || defaultModelForProvider(provider);

  const inputKey =
    typeof input.apiKey === "string" && input.apiKey.trim()
      ? input.apiKey.trim()
      : "";
  const apiKey = inputKey || (useEnvDefaults ? env.apiKey : "");

  if (!apiKey) {
    return {
      error:
        "No LLM API key configured. Paste it in Settings or set LLM_API_KEY in .env.local",
      status: 500,
    };
  }

  return { config: { provider, model, apiKey } };
}

/**
 * Resolve just the API key for polling/cancelling a stored batch job, whose
 * provider/model are already persisted (not secret). The key can come from
 * the browser request when it targets the same provider, otherwise from the
 * matching .env.local fallback.
 */
export function resolveApiKeyForProvider(
  raw: unknown,
  provider: LlmProvider,
): string | null {
  const input = asRecord(raw);
  const inputProvider = input.provider;
  const inputKey =
    typeof input.apiKey === "string" && input.apiKey.trim()
      ? input.apiKey.trim()
      : "";

  if (input.mode !== "env" && inputKey && (!inputProvider || inputProvider === provider)) {
    return inputKey;
  }

  const env = readEnvConfig();
  if (input.mode !== "override" && env.provider === provider) {
    return env.apiKey || null;
  }

  return null;
}
