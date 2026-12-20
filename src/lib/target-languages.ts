export const TARGET_LANGUAGES = ["fr", "es", "de", "it", "pt"] as const;

export type TargetLanguage = (typeof TARGET_LANGUAGES)[number];

const LANGUAGE_ALIASES: Record<string, TargetLanguage> = {
  fr: "fr",
  french: "fr",
  francais: "fr",
  français: "fr",
  es: "es",
  spanish: "es",
  espanol: "es",
  español: "es",
  de: "de",
  german: "de",
  deutsch: "de",
  it: "it",
  italian: "it",
  italiano: "it",
  pt: "pt",
  portuguese: "pt",
  portugues: "pt",
  português: "pt",
};

export function isTargetLanguage(value: unknown): value is TargetLanguage {
  return (
    typeof value === "string" &&
    (TARGET_LANGUAGES as readonly string[]).includes(value)
  );
}

/**
 * Normalize a target language code or full language name (English or native)
 * to one of the supported studio codes, falling back to French.
 */
export function normalizeTargetLanguage(
  value: unknown,
  fallback: TargetLanguage = "fr",
): TargetLanguage {
  if (typeof value !== "string") return fallback;
  const key = value.trim().toLowerCase();
  if (!key) return fallback;
  if (isTargetLanguage(key)) return key;
  return LANGUAGE_ALIASES[key] ?? fallback;
}
