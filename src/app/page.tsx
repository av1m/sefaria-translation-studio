"use client";

import Link from "next/link";
import {
  useState,
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";
import { parseRef, type ParsedRef } from "@/lib/parse-ref";
import type { SefariaTextsResponse, SefariaVersion } from "@/lib/sefaria-client";
import type { ContextPack } from "@/lib/draft-engine";
import { leafRef, type IndexOutline } from "@/lib/index-outline";
import {
  API_KEY_PLACEHOLDERS,
  DEFAULT_LLM_MODELS,
  LLM_PROVIDERS,
  MODEL_OPTIONS,
  isLlmProvider,
  type LlmProvider,
} from "@/lib/llm-providers";
import { PoweredBySefaria } from "@/components/powered-by-sefaria";
import { SefariaRefLink } from "@/components/sefaria-ref-link";
import { BatchPanel } from "@/components/batch-panel";
import { CommentaryOptions } from "@/components/commentary-options";
import { CommentaryStatus, type CommentaryLoadState } from "@/components/commentary-status";
import { StudioItemCard } from "@/components/studio-item-card";
import { TextPanel } from "@/components/text-panel";
import { TranslateAllModal } from "@/components/translate-all-modal";
import {
  pendingTranslateAllItems,
  summarizeTranslateAll,
  type TranslateAllMode,
} from "@/lib/translate-all";
import {
  buildCommentaryItems,
  buildCommentarySelection,
  fetchCommentaryCollection,
  loadLocalSegmentsForCommentaries,
  mergeFragmentAndCommentaryItems,
  selectionRequestWorks,
  type CommentarySelection,
} from "@/lib/commentary-client";
import {
  distinctIndexTitles,
  findVersionSegmentClient,
  segmentToDrafts,
  studioItemKey,
  versionLeafDraft,
  type StudioItemState,
  type VersionSegments,
} from "@/lib/studio-items";
import type {
  BatchItemInput,
  BatchItemResult,
  BatchJobSummary,
} from "@/lib/batch-types";
import { isBatchPhaseBusy, type BatchUiState } from "@/lib/batch-ui";

interface LoadedRef {
  parsed: ParsedRef;
  versions: SefariaVersion[];
  primary: SefariaVersion;
  helper: SefariaVersion | null;
  allPrimaries: SefariaVersion[];
  next?: string;
}

type Glossary = Record<string, string>;
type Mode = "single" | "chapter" | "book";
type CommentaryScope = Mode;
type ItemListSetter = Dispatch<SetStateAction<StudioItemState[]>>;

interface HelperLangToggle {
  lang: string;
  enabled: boolean;
  versions: SefariaVersion[];
}

function isSourceLang(lang: string) {
  return ["he", "arc", "yi"].includes(lang);
}

type TargetLanguage = "fr" | "es" | "de" | "it" | "pt";

const TARGET_LANGUAGES: { actualLanguage: TargetLanguage; label: string }[] = [
  { actualLanguage: "fr", label: "French" },
  { actualLanguage: "es", label: "Spanish" },
  { actualLanguage: "de", label: "German" },
  { actualLanguage: "it", label: "Italian" },
  { actualLanguage: "pt", label: "Portuguese" },
];

const TARGET_LANGUAGE_FAMILIES: Record<TargetLanguage, string> = {
  fr: "french",
  es: "spanish",
  de: "german",
  it: "italian",
  pt: "portuguese",
};

const TARGET_LANGUAGE_NAMES: Record<TargetLanguage, string> = {
  fr: "French",
  es: "Spanish",
  de: "German",
  it: "Italian",
  pt: "Portuguese",
};

function getComments(v: SefariaVersion): string[] {
  return Array.isArray(v.text) ? v.text : [v.text];
}

function hasContent(text: string | string[]): boolean {
  if (Array.isArray(text)) return text.some((t) => t.length > 0);
  return typeof text === "string" && text.length > 0;
}

interface BatchApiResponse {
  job?: BatchJobSummary;
  items?: BatchItemResult[];
  error?: string;
  code?: string;
  fallback?: boolean;
}

const BATCH_POLL_MS = 5000;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isBatchUnavailable(res: Response, data: BatchApiResponse): boolean {
  return (
    res.status === 422 &&
    (data.code === "BATCH_UNAVAILABLE" || data.fallback === true)
  );
}

function mergeJobIntoBatchState(job: BatchJobSummary): BatchUiState {
  const next: BatchUiState = {
    phase: "polling",
    jobId: job.id,
    provider: job.provider,
    model: job.model,
    status: job.status,
    counts: job.counts,
    total: job.counts.total,
    resultsReady: job.resultsReady,
    ...(job.cancelRequested ? { cancelRequested: true } : {}),
    ...(job.importedAt ? { importedAt: job.importedAt } : {}),
  };

  if (job.status === "completed" && job.resultsReady) {
    next.phase = "ready";
    next.notice = "Batch completed — import results to add drafts.";
  } else if (job.status === "completed") {
    next.notice = "Batch completed; retrieving results…";
  } else if (job.status === "failed" || job.status === "expired") {
    next.phase = "error";
    next.error =
      job.error ||
      (job.status === "expired" ? "Batch job expired." : "Batch job failed.");
  } else if (job.status === "cancelled") {
    next.phase = "cancelled";
    next.notice = "Batch job cancelled.";
  } else if (job.cancelRequested) {
    next.notice = "Cancellation requested…";
  }
  return next;
}

async function fetchVersionSegments(
  indexTitle: string,
  actualLanguage: TargetLanguage,
): Promise<Record<string, string | string[]>> {
  try {
    const res = await fetch(
      `/api/version-file?indexTitle=${encodeURIComponent(indexTitle)}&actualLanguage=${encodeURIComponent(actualLanguage)}`,
    );
    if (!res.ok) return {};
    const data = await res.json();
    return (data.segments ?? {}) as Record<string, string | string[]>;
  } catch {
    return {};
  }
}

function Spinner() {
  return (
    <div className="inline-block h-5 w-5 animate-spin rounded-full border-2 border-current border-t-transparent" />
  );
}

function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <label className="flex items-center gap-2 cursor-pointer select-none">
      <button
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors ${
          checked ? "bg-sefaria" : "bg-zinc-300"
        }`}
      >
        <span
          className={`inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform mt-0.5 ${
            checked ? "translate-x-4.5 ml-0.5" : "translate-x-0.5"
          }`}
        />
      </button>
      <span className="text-sm text-zinc-700">{label}</span>
    </label>
  );
}

interface LlmConfig {
  provider: LlmProvider;
  model: string;
  apiKey: string;
}

type LlmMode = "env" | "override";
type EnvLlmSettings = Pick<LlmConfig, "provider" | "model"> & { configured: boolean };

const DEFAULT_LLM_CONFIG: LlmConfig = {
  provider: "openai",
  model: DEFAULT_LLM_MODELS.openai,
  apiKey: "",
};

function useLlmConfig() {
  const [customLlm, setCustomLlm] = useState(DEFAULT_LLM_CONFIG);
  const [mode, setMode] = useState<LlmMode | null>(null);
  const [environment, setEnvironment] = useState<EnvLlmSettings | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    async function loadSettings() {
      const response = await fetch("/api/llm-settings", { signal: controller.signal })
        .then((res) => res.ok ? res.json() : null)
        .catch(() => null) as { environment?: EnvLlmSettings } | null;
      if (controller.signal.aborted) return;
      const env = response?.environment ?? null;
      setEnvironment(env);
      let custom = env ? { provider: env.provider, model: env.model, apiKey: "" } : DEFAULT_LLM_CONFIG;
      let source: LlmMode = env?.configured ? "env" : "override";
      try {
        const saved = localStorage.getItem("llmConfig");
        if (saved) {
          const parsed = JSON.parse(saved) as Partial<LlmConfig & { mode: LlmMode }>;
          const provider = isLlmProvider(parsed.provider) ? parsed.provider : custom.provider;
          custom = {
            provider,
            model: typeof parsed.model === "string" && parsed.model.trim()
              ? parsed.model
              : DEFAULT_LLM_MODELS[provider],
            apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : "",
          };
          if (parsed.mode === "env" || parsed.mode === "override") source = parsed.mode;
          else if (custom.apiKey) source = "override";
        }
      } catch {}
      setCustomLlm(custom);
      setMode(source);
    }
    void loadSettings();
    return () => controller.abort();
  }, []);

  const updateSettings = (next: LlmConfig, source: LlmMode) => {
    setCustomLlm(next);
    setMode(source);
    try {
      localStorage.setItem("llmConfig", JSON.stringify({ ...next, mode: source }));
    } catch {}
  };
  const updateLlm = (patch: Partial<LlmConfig>) => {
    updateSettings({ ...customLlm, ...patch }, "override");
  };
  const usingEnv = mode !== "override";
  const llm = usingEnv
    ? { ...(environment ?? DEFAULT_LLM_CONFIG), apiKey: "" }
    : customLlm;
  const llmRequest = usingEnv ? { mode: "env" } : { ...customLlm, mode: "override" };
  return {
    llm, llmRequest, updateLlm, usingEnv, environment, mode,
    setLlmMode: (source: LlmMode) => updateSettings(customLlm, source),
  };
}

export default function Home() {
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<LoadedRef | null>(null);

  const [drafting, setDrafting] = useState(false);
  const [drafts, setDrafts] = useState<string[] | null>(null);

  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [segmentTranslating, setSegmentTranslating] = useState(false);
  const [segmentProgress, setSegmentProgress] = useState({ done: 0, total: 0 });
  const [translateAllPrompt, setTranslateAllPrompt] = useState<{
    scope: "single" | "chapter" | "book";
    existingCount: number;
    remainingCount: number | null;
  } | null>(null);

  const [showSettings, setShowSettings] = useState(false);
  const { llm, llmRequest, updateLlm, usingEnv, environment, mode: llmMode, setLlmMode } = useLlmConfig();
  const [targetLanguage, setTargetLanguage] = useState<TargetLanguage>("fr");

  const [prevSegToggle, setPrevSegToggle] = useState(true);
  const [glossaryToggle, setGlossaryToggle] = useState(true);
  const [notesToggle, setNotesToggle] = useState(true);
  const [helperLangs, setHelperLangs] = useState<HelperLangToggle[]>([]);

  const [notes, setNotes] = useState("");

  const [glossary, setGlossary] = useState<Glossary>({});
  const [newTermSource, setNewTermSource] = useState("");
  const [newTermFrench, setNewTermFrench] = useState("");

  const prevSegmentsCache = useRef<Record<string, string[]>>({});
  const debugSefariaRaw = useRef<unknown>(null);
  const debugLlmExchange = useRef<{ prompt: unknown; response: unknown } | null>(null);
  const [prevSegments, setPrevSegments] = useState<string[] | null>(null);

  const [settingsChanged, setSettingsChanged] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);

  const [debugExportMessage, setDebugExportMessage] = useState<
    | null
    | {
        kind: "success" | "error";
        text: string;
      }
  >(null);

  const [includeCommentaries, setIncludeCommentaries] = useState(false);
  const [commentaryMaxDepth, setCommentaryMaxDepth] = useState(1);
  const [commentaryWorksText, setCommentaryWorksText] = useState("");
  const commentaryAbortRef = useRef<AbortController | null>(null);
  const commentaryRunToken = useRef(0);
  const [commentaryLoad, setCommentaryLoad] = useState<
    (CommentaryLoadState & { scope: CommentaryScope }) | null
  >(null);

  const [mode, setMode] = useState<Mode>("single");
  const [singleCommentaries, setSingleCommentaries] = useState<StudioItemState[]>([]);
  const [chapterInput, setChapterInput] = useState("");
  const [chapterLoading, setChapterLoading] = useState(false);
  const [chapterError, setChapterError] = useState<string | null>(null);
  const [chapterIndexTitle, setChapterIndexTitle] = useState("");
  const [chapterItems, setChapterItems] = useState<StudioItemState[]>([]);
  const [batchTranslating, setBatchTranslating] = useState(false);
  const [batchSaving, setBatchSaving] = useState(false);
  const [batchProgress, setBatchProgress] = useState({ done: 0, total: 0 });
  const [batchState, setBatchState] = useState<BatchUiState>({ phase: "idle" });
  const [batchScope, setBatchScope] = useState<"chapter" | "book" | null>(null);
  const batchRunToken = useRef(0);
  const batchMetaRef = useRef<{
    mode: "chapter" | "book";
    indexTitle: string;
    targetLanguage: TargetLanguage;
  } | null>(null);

  const [bookInput, setBookInput] = useState("");
  const [bookLoading, setBookLoading] = useState(false);
  const [bookError, setBookError] = useState<string | null>(null);
  const [outline, setOutline] = useState<IndexOutline | null>(null);
  const [bookCommentaryItems, setBookCommentaryItems] = useState<StudioItemState[]>([]);
  const [bookLocalSegments, setBookLocalSegments] = useState<VersionSegments>({});
  const [expandedRefs, setExpandedRefs] = useState<Set<string>>(new Set());
  const [fetchedChildCounts, setFetchedChildCounts] = useState<
    Record<string, number>
  >({});

  useEffect(() => {
    fetch("/api/glossary")
      .then((r) => r.json())
      .then(setGlossary)
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (targetLanguage !== "fr") setGlossaryToggle(false);
  }, [targetLanguage]);

  useEffect(() => () => {
    commentaryAbortRef.current?.abort();
  }, []);

  const markSettingsChanged = () => {
    if (drafts) setSettingsChanged(true);
  };

  const clearCommentaryLoad = useCallback(() => {
    commentaryRunToken.current++;
    commentaryAbortRef.current?.abort();
    commentaryAbortRef.current = null;
    setCommentaryLoad(null);
  }, []);

  const abortCommentaryFetch = useCallback(() => {
    commentaryAbortRef.current?.abort();
  }, []);

  const loadCommentaryItems = useCallback(async (params: {
    scope: CommentaryScope;
    label: string;
    roots: string[];
    order: string[];
    selection: CommentarySelection;
    localSegmentsByIndex?: Record<string, VersionSegments>;
  }): Promise<{
    items: StudioItemState[];
    savedIndexes: string[];
    stale: boolean;
  }> => {
    const runId = ++commentaryRunToken.current;
    commentaryAbortRef.current?.abort();
    const controller = new AbortController();
    commentaryAbortRef.current = controller;
    const works = selectionRequestWorks(params.selection);
    const selection: CommentarySelection = { ...params.selection, works };
    setCommentaryLoad({
      scope: params.scope,
      status: "loading",
      label: params.label,
      selection,
      collected: 0,
      linkCount: 0,
      processed: 0,
      queued: params.roots.length,
      warnings: [],
      complete: null,
    });
    let lastProgressUpdate = 0;
    try {
      const result = await fetchCommentaryCollection({
        refs: params.roots,
        maxDepth: selection.maxDepth,
        works,
        signal: controller.signal,
        onProgress: (collection) => {
          if (commentaryRunToken.current !== runId) return;
          const now = Date.now();
          if (now - lastProgressUpdate < 120) return;
          lastProgressUpdate = now;
          setCommentaryLoad({
            scope: params.scope,
            status: "loading",
            label: params.label,
            selection,
            collected: collection.commentaries.size,
            linkCount: collection.links.length,
            processed: collection.processed,
            queued: collection.queued,
            warnings: collection.warnings.slice(),
            complete: null,
          });
        },
      });
      if (commentaryRunToken.current !== runId) {
        return { items: [], savedIndexes: [], stale: true };
      }
      const localSegments = await loadLocalSegmentsForCommentaries(
        result.collection,
        (title) => fetchVersionSegments(title, targetLanguage),
        params.localSegmentsByIndex,
      );
      if (commentaryRunToken.current !== runId) {
        return { items: [], savedIndexes: [], stale: true };
      }
      const items = buildCommentaryItems(result.collection, {
        order: params.order,
        localSegmentsByIndex: localSegments,
      });
      const savedIndexes = distinctIndexTitles(
        items.filter((item) => item.status === "saved"),
      );
      const status: CommentaryLoadState["status"] = result.aborted
        ? "cancelled"
        : result.error
          ? "error"
          : "done";
      setCommentaryLoad({
        scope: params.scope,
        status,
        label: params.label,
        selection,
        collected: items.length,
        linkCount: result.collection.links.length,
        processed: result.collection.processed,
        queued: 0,
        warnings: result.collection.warnings.slice(),
        complete: result.collection.completion?.complete ?? null,
        ...(result.error ? { error: result.error } : {}),
      });
      return { items, savedIndexes, stale: false };
    } catch (err: unknown) {
      if (commentaryRunToken.current !== runId) {
        return { items: [], savedIndexes: [], stale: true };
      }
      setCommentaryLoad({
        scope: params.scope,
        status: "error",
        label: params.label,
        selection,
        collected: 0,
        linkCount: 0,
        processed: 0,
        queued: 0,
        warnings: [],
        complete: false,
        error: errorText(err),
      });
      return { items: [], savedIndexes: [], stale: false };
    } finally {
      if (commentaryAbortRef.current === controller) {
        commentaryAbortRef.current = null;
      }
    }
  }, [targetLanguage]);

  const reset = useCallback(() => {
    setError(null);
    setRefusal(null);
    setLoaded(null);
    setDrafts(null);
    setSaved(false);
    setPrevSegToggle(true);
    setGlossaryToggle(targetLanguage === "fr");
    setNotesToggle(true);
    setHelperLangs([]);
    setNotes("");
    setPrevSegments(null);
    setSettingsChanged(false);
    setSingleCommentaries([]);
    clearCommentaryLoad();
  }, [targetLanguage, clearCommentaryLoad]);

  const fetchPrevSegments = useCallback(async (prevRef: string) => {
    if (prevSegmentsCache.current[prevRef]) {
      setPrevSegments(prevSegmentsCache.current[prevRef]);
      return;
    }
    try {
      const endpoint = `v3/texts/${encodeURIComponent(prevRef)}?version=hebrew|all`;
      const res = await fetch(
        `/api/sefaria?endpoint=${encodeURIComponent(endpoint)}`,
      );
      if (!res.ok) return;
      const data = await res.json();
      const versions: SefariaVersion[] = data.versions ?? [];
      const primary =
        versions.find(
          (v) =>
            isSourceLang(v.actualLanguage ?? "") &&
            (v.isPrimary || v.isSource),
        ) ?? versions.find((v) => isSourceLang(v.actualLanguage ?? ""));
      if (primary) {
        const texts = Array.isArray(primary.text)
          ? primary.text
          : [primary.text];
        prevSegmentsCache.current[prevRef] = texts;
        setPrevSegments(texts);
      }
    } catch {}
  }, []);

  const handleLoad = useCallback(async (override?: string) => {
    reset();
    const trimmed = (override ?? input).trim();
    if (!trimmed) return;
    const selection = buildCommentarySelection(
      includeCommentaries,
      commentaryMaxDepth,
      commentaryWorksText,
    );

    setLoading(true);
    try {
      const parsed = parseRef(trimmed);
      const translationFamily = TARGET_LANGUAGE_FAMILIES[targetLanguage];
      const targetLanguageName = TARGET_LANGUAGE_NAMES[targetLanguage];
      const endpoint = `v3/texts/${encodeURIComponent(parsed.ref)}?version=english|all&version=hebrew|all&version=${translationFamily}|all`;
      const res = await fetch(
        `/api/sefaria?endpoint=${encodeURIComponent(endpoint)}`,
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Sefaria error (${res.status})`);
      }
      const data: Omit<SefariaTextsResponse, "prev"> & { prev?: string | { ref?: string } } = await res.json();
      debugSefariaRaw.current = data;

      const versions: SefariaVersion[] = (data.versions ?? []).map(
        (v) => ({
          versionTitle: v.versionTitle ?? "",
          language: v.language ?? "",
          actualLanguage: v.actualLanguage ?? "",
          isPrimary: v.isPrimary ?? false,
          isSource: v.isSource ?? false,
          license: v.license,
          text: v.text ?? "",
        }),
      );

      const hasTargetTranslation = versions.some(
        (v) => v.actualLanguage === targetLanguage && hasContent(v.text),
      );
      if (hasTargetTranslation) {
        setRefusal(
          `This Ref already has a ${targetLanguageName} translation on Sefaria. Paste another link.`,
        );
        setInput("");
        setLoading(false);
        return;
      }

      const primaries = versions.filter((v) => isSourceLang(v.actualLanguage));
      const primary =
        primaries.find((v) => v.isPrimary || v.isSource) ?? primaries[0];

      if (!primary) {
        throw new Error(
          "No source version (Hebrew/Aramaic/Yiddish) found for this Ref.",
        );
      }

      const helper =
        versions.find(
          (v) => v.actualLanguage === "en" && hasContent(v.text),
        ) ?? null;

      const langMap = new Map<string, SefariaVersion[]>();
      for (const v of versions) {
        if (
          isSourceLang(v.actualLanguage) ||
          v.actualLanguage === targetLanguage ||
          !hasContent(v.text)
        )
          continue;
        const existing = langMap.get(v.actualLanguage) ?? [];
        existing.push(v);
        langMap.set(v.actualLanguage, existing);
      }
      const langs: HelperLangToggle[] = Array.from(langMap.entries()).map(
        ([lang, vs]) => ({
          lang,
          enabled: lang === "en",
          versions: vs,
        }),
      );
      setHelperLangs(langs);

      const canonicalRef = data.ref ?? parsed.ref;
      setLoaded({
        parsed: { ...parsed, ref: canonicalRef },
        versions,
        primary,
        helper,
        allPrimaries: primaries,
        next: data.next ?? undefined,
      });

      const versionSegments = await fetchVersionSegments(
        parsed.indexTitle,
        targetLanguage,
      );
      const savedSegment = findVersionSegmentClient(versionSegments, canonicalRef);
      setDrafts(
        savedSegment !== undefined ? segmentToDrafts(savedSegment) : null,
      );
      setSaved(savedSegment !== undefined);

      if (data.prev) {
        const prevRef =
          typeof data.prev === "string"
            ? data.prev
            : data.prev.ref ?? data.prev;
        fetchPrevSegments(String(prevRef));
      }

      if (selection.includeCommentaries) {
        const commentary = await loadCommentaryItems({
          scope: "single",
          label: canonicalRef,
          roots: [canonicalRef],
          order: [canonicalRef],
          selection,
          localSegmentsByIndex: { [parsed.indexTitle]: versionSegments },
        });
        if (!commentary.stale) {
          setSingleCommentaries(commentary.items);
        }
      }
    } catch (err: unknown) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [
    reset,
    input,
    fetchPrevSegments,
    targetLanguage,
    includeCommentaries,
    commentaryMaxDepth,
    commentaryWorksText,
    loadCommentaryItems,
  ]);

  const handleSelectPrimary = (v: SefariaVersion) => {
    if (!loaded) return;
    setLoaded({ ...loaded, primary: v });
    setSettingsChanged(Boolean(drafts));
  };

  const translateBaseSegment = async (): Promise<boolean> => {
    if (!loaded) return false;
    setDrafting(true);
    setSaved(false);
    setSettingsChanged(false);
    try {
      const comments = getComments(loaded.primary);
      const contextPack: ContextPack = {};

      if (prevSegToggle && prevSegments && prevSegments.length > 0) {
        contextPack.previousSegments = prevSegments;
      }

      const enabledHelpers = helperLangs.filter((h) => h.enabled);
      if (enabledHelpers.length > 0) {
        contextPack.helpers = enabledHelpers.map((h) => ({
          lang: h.lang,
          text: h.versions[0].text,
        }));
      }

      if (glossaryToggle && targetLanguage === "fr") {
        const srcText = comments.join(" ");
        const matched = Object.entries(glossary)
          .filter(([term]) => srcText.includes(term))
          .map(([source, french]) => ({ source, french }));
        if (matched.length > 0) {
          contextPack.glossary = matched;
        }
      }

      if (notesToggle && notes.trim()) {
        contextPack.notes = notes.trim();
      }

      const englishHelper = helperLangs.find((h) => h.lang === "en" && h.enabled);
      const useEnglishAsSource = !!englishHelper;
      const englishText = useEnglishAsSource
        ? getComments(englishHelper.versions[0])
        : undefined;

      const draftPayload = {
        ref: loaded.parsed.ref,
        source: useEnglishAsSource ? englishText : comments,
        original: useEnglishAsSource ? comments : undefined,
        contextPack,
        targetLanguage,
        llmConfig: llmRequest,
      };
      const res = await fetch("/api/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draftPayload),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Translation error");
      }
      const draftResponse = await res.json();
      debugLlmExchange.current = { prompt: { ...draftPayload, llmConfig: { ...draftPayload.llmConfig, apiKey: "***" } }, response: draftResponse };
      const { drafts: d } = draftResponse;
      setDrafts(d);
      return true;
    } catch (err: unknown) {
      setError(errorText(err));
      return false;
    } finally {
      setDrafting(false);
    }
  };

  const handleTranslate = async () => {
    await translateBaseSegment();
  };

  const handleSave = async () => {
    if (!loaded || !drafts) return;
    setSaving(true);
    try {
      const res = await fetch("/api/version-file", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          indexTitle: loaded.parsed.indexTitle,
          ref: loaded.parsed.ref,
          drafts: typeof loaded.primary.text === "string" ? versionLeafDraft(drafts) : drafts,
          actualLanguage: targetLanguage,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Save error");
      }
      setSaved(true);
    } catch (err: unknown) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const handleAddGlossaryTerm = async () => {
    if (!newTermSource.trim() || !newTermFrench.trim()) return;
    try {
      const res = await fetch("/api/glossary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: newTermSource.trim(),
          french: newTermFrench.trim(),
        }),
      });
      if (res.ok) {
        const updated = await res.json();
        setGlossary(updated);
        setNewTermSource("");
        setNewTermFrench("");
      }
    } catch {}
  };

  const updateDraft = (index: number, value: string) => {
    if (!drafts) return;
    const next = [...drafts];
    next[index] = value;
    setDrafts(next);
    setSaved(false);
  };

  const toggleHelperLang = (lang: string) => {
    setHelperLangs((prev) =>
      prev.map((h) => (h.lang === lang ? { ...h, enabled: !h.enabled } : h)),
    );
    markSettingsChanged();
  };

  const fetchRefData = async (ref: string) => {
    const parsed = parseRef(ref);
    const translationFamily = TARGET_LANGUAGE_FAMILIES[targetLanguage];
    const endpoint = `v3/texts/${encodeURIComponent(parsed.ref)}?version=english|all&version=hebrew|all&version=${translationFamily}|all`;
    const res = await fetch(`/api/sefaria?endpoint=${encodeURIComponent(endpoint)}`);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || `Sefaria error (${res.status})`);
    }
    const data: SefariaTextsResponse = await res.json();
    const versions: SefariaVersion[] = (data.versions ?? []).map((v) => ({
      versionTitle: v.versionTitle ?? "",
      language: v.language ?? "",
      actualLanguage: v.actualLanguage ?? "",
      isPrimary: v.isPrimary ?? false,
      isSource: v.isSource ?? false,
      license: v.license,
      text: v.text ?? "",
    }));
    const hasTargetTranslation = versions.some(
      (v) => v.actualLanguage === targetLanguage && hasContent(v.text),
    );
    const primaries = versions.filter((v) => isSourceLang(v.actualLanguage));
    const primary = primaries.find((v) => v.isPrimary || v.isSource) ?? primaries[0];
    const helper = versions.find((v) => v.actualLanguage === "en" && hasContent(v.text)) ?? null;
    return {
      parsed: { ...parsed, ref: data.ref ?? parsed.ref },
      versions,
      primary,
      helper,
      allPrimaries: primaries,
      next: data.next as string | undefined,
      hasTargetTranslation,
      sectionRef: data.sectionRef as string | undefined,
    };
  };




  const loadChapterByRef = async (raw: string) => {
    clearCommentaryLoad();
    setChapterError(null);
    setChapterItems([]);
    const trimmed = raw.trim();
    if (!trimmed) return;
    const selection = buildCommentarySelection(
      includeCommentaries,
      commentaryMaxDepth,
      commentaryWorksText,
    );
    setChapterLoading(true);
    try {
      const parsed = parseRef(trimmed);
      let result = await fetchRefData(parsed.ref);
      const sectionRef = result.sectionRef || result.parsed.ref;
      const primaryTextIsArray = Array.isArray(result.primary?.text);

      // Segment `next` is the next *section*, not the next verse/line.
      // Always expand from the section payload's text[].
      if (!primaryTextIsArray && sectionRef !== result.parsed.ref) {
        result = await fetchRefData(sectionRef);
      }

      if (!result.primary) {
        setChapterError("No source Segment found for this Ref.");
        setChapterIndexTitle(parsed.indexTitle);
        return;
      }

      const sourceTexts = getComments(result.primary);
      const helperTexts = result.helper ? getComments(result.helper) : [];
      const targetVersion = result.versions.find(
        (v) => v.actualLanguage === targetLanguage && hasContent(v.text),
      );
      const targetTexts = targetVersion ? getComments(targetVersion) : [];

      const items: StudioItemState[] = [];
      sourceTexts.forEach((comment, i) => {
        if (!comment) return;
        const helperComment = helperTexts[i] ?? "";
        items.push({
          ref: leafRef(sectionRef, i + 1),
          indexTitle: parsed.indexTitle,
          kind: "fragment",
          level: 0,
          anchors: [],
          primary: { ...result.primary!, text: comment },
          helper: result.helper
            ? { ...result.helper, text: helperComment }
            : null,
          comments: [comment],
          helperComments: helperComment ? [helperComment] : [],
          hasTargetTranslation: !!(targetTexts[i] && targetTexts[i].length > 0),
          drafts: null,
          status: "idle",
        });
      });

      if (items.length === 0) {
        setChapterError("No source Segment found for this Ref.");
      }

      const versionSegments = await fetchVersionSegments(
        parsed.indexTitle,
        targetLanguage,
      );
      for (const item of items) {
        if (item.hasTargetTranslation) continue;
        const savedSegment = findVersionSegmentClient(versionSegments, item.ref);
        if (savedSegment) {
          item.drafts = segmentToDrafts(savedSegment);
          item.status = "saved";
        }
      }

      let commentaryItems: StudioItemState[] = [];
      if (selection.includeCommentaries) {
        const commentary = await loadCommentaryItems({
          scope: "chapter",
          label: sectionRef,
          roots: [sectionRef],
          order: items.map((item) => item.ref),
          selection,
          localSegmentsByIndex: { [parsed.indexTitle]: versionSegments },
        });
        if (commentary.stale) return;
        commentaryItems = commentary.items;
      }

      setChapterItems(mergeFragmentAndCommentaryItems(items, commentaryItems));
      setChapterIndexTitle(parsed.indexTitle);
    } catch (err: unknown) {
      setChapterError(errorText(err));
    } finally {
      setChapterLoading(false);
    }
  };

  const handleLoadChapter = async () => {
    await loadChapterByRef(chapterInput);
  };

  const handleLoadBook = async () => {
    clearCommentaryLoad();
    setBookError(null);
    setOutline(null);
    setBookCommentaryItems([]);
    setBookLocalSegments({});
    setExpandedRefs(new Set());
    setFetchedChildCounts({});
    const trimmed = bookInput.trim();
    if (!trimmed) return;
    const selection = buildCommentarySelection(
      includeCommentaries,
      commentaryMaxDepth,
      commentaryWorksText,
    );
    setBookLoading(true);
    try {
      const parsed = parseRef(trimmed);
      const res = await fetch(
        `/api/outline?indexTitle=${encodeURIComponent(parsed.indexTitle)}`,
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Outline error (${res.status})`);
      }
      const data = (await res.json()) as IndexOutline;
      if (!data.nodes?.length) {
        setBookError("No sections found for this book.");
      }
      const indexTitle = data.indexTitle || parsed.indexTitle;
      const localSegments = await fetchVersionSegments(
        indexTitle,
        targetLanguage,
      );
      setBookLocalSegments(localSegments);
      setOutline(data);
      if (data.nodes?.length && selection.includeCommentaries) {
        const commentary = await loadCommentaryItems({
          scope: "book",
          label: data.indexTitle,
          roots: data.nodes.map((node) => node.ref),
          order: data.nodes.map((node) => node.ref),
          selection,
          localSegmentsByIndex: { [indexTitle]: localSegments },
        });
        if (!commentary.stale) {
          setBookCommentaryItems(commentary.items);
        }
      }
    } catch (err: unknown) {
      setBookError(errorText(err));
    } finally {
      setBookLoading(false);
    }
  };

  const childCountFor = (node: { ref: string; childCount?: number }) =>
    node.childCount ?? fetchedChildCounts[node.ref];

  const toggleExpandNode = async (node: {
    ref: string;
    childCount?: number;
  }) => {
    setExpandedRefs((prev) => {
      const next = new Set(prev);
      if (next.has(node.ref)) next.delete(node.ref);
      else next.add(node.ref);
      return next;
    });
    if (childCountFor(node) != null) return;
    try {
      const translationFamily = TARGET_LANGUAGE_FAMILIES[targetLanguage];
      const endpoint = `v3/texts/${encodeURIComponent(node.ref)}?version=hebrew|all&version=english|all&version=${translationFamily}|all`;
      const res = await fetch(
        `/api/sefaria?endpoint=${encodeURIComponent(endpoint)}`,
      );
      if (!res.ok) return;
      const data: SefariaTextsResponse = await res.json();
      const he =
        (data.versions ?? []).find(
          (v) =>
            ["he", "arc", "yi"].includes(v.actualLanguage ?? "") &&
            Array.isArray(v.text),
        ) ?? (data.versions ?? []).find((v) => Array.isArray(v.text));
      const count = Array.isArray(he?.text) ? he.text.length : 0;
      if (count > 0) {
        setFetchedChildCounts((prev) => ({ ...prev, [node.ref]: count }));
      }
    } catch {}
  };

  const translateSectionFromTree = async (sectionRef: string) => {
    setChapterInput(sectionRef);
    setMode("chapter");
    await loadChapterByRef(sectionRef);
  };

  const translateLeafFromTree = async (ref: string) => {
    setInput(ref);
    setMode("single");
    await handleLoad(ref);
  };

  const buildDraftInput = (
    ref: string,
    comments: string[],
    helperComments: string[],
    prevComments?: string[],
    indexTitle?: string,
  ): BatchItemInput => {
    const contextPack: NonNullable<BatchItemInput["contextPack"]> = {};

    if (prevSegToggle && prevComments && prevComments.length > 0) {
      contextPack.previousSegments = prevComments;
    }

    if (glossaryToggle && targetLanguage === "fr") {
      const srcText = comments.join(" ");
      const matched = Object.entries(glossary)
        .filter(([term]) => srcText.includes(term))
        .map(([source, french]) => ({ source, french }));
      if (matched.length > 0) contextPack.glossary = matched;
    }

    if (notesToggle && notes.trim()) contextPack.notes = notes.trim();

    const useEnglishAsSource = helperComments.length > 0;
    return {
      ref,
      ...(indexTitle ? { indexTitle } : {}),
      source: useEnglishAsSource ? helperComments : comments,
      ...(useEnglishAsSource ? { original: comments } : {}),
      contextPack,
      targetLanguage,
    };
  };

  const patchStudioItem = (
    setItems: ItemListSetter,
    key: string,
    patch:
      | Partial<StudioItemState>
      | ((item: StudioItemState) => Partial<StudioItemState>),
  ) => {
    setItems((prev) =>
      prev.map((item) => {
        if (studioItemKey(item) !== key) return item;
        const value = typeof patch === "function" ? patch(item) : patch;
        return { ...item, ...value };
      }),
    );
  };

  const updateStudioDraft = (
    setItems: ItemListSetter,
    item: StudioItemState,
    idx: number,
    value: string,
  ) => {
    const key = studioItemKey(item);
    setItems((prev) =>
      prev.map((it) => {
        if (studioItemKey(it) !== key || !it.drafts) return it;
        const next = [...it.drafts];
        next[idx] = value;
        return {
          ...it,
          drafts: next,
          status: it.status === "saved" ? "translated" : it.status,
        };
      }),
    );
  };

  const translateStudioItem = async (
    item: StudioItemState,
    setItems: ItemListSetter,
    prevComments?: string[],
  ): Promise<string[] | null> => {
    const key = studioItemKey(item);
    patchStudioItem(setItems, key, { status: "translating", error: undefined });
    try {
      const draftInput = buildDraftInput(
        item.ref,
        item.comments,
        item.helperComments,
        prevComments,
        item.indexTitle,
      );
      const res = await fetch("/api/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...draftInput, llmConfig: llmRequest }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Translation error");
      }
      const { drafts } = await res.json();
      patchStudioItem(setItems, key, {
        drafts,
        status: "translated",
        error: undefined,
      });
      return drafts as string[];
    } catch (err: unknown) {
      patchStudioItem(setItems, key, {
        status: "error",
        error: errorText(err),
      });
      return null;
    }
  };

  const saveStudioItem = async (
    item: StudioItemState,
    setItems: ItemListSetter,
  ): Promise<boolean> => {
    if (!item.drafts) return false;
    const key = studioItemKey(item);
    patchStudioItem(setItems, key, { status: "saving", error: undefined });
    try {
      const res = await fetch("/api/version-file", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          indexTitle: item.indexTitle,
          ref: item.ref,
          drafts: versionLeafDraft(item.drafts),
          actualLanguage: targetLanguage,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Save error");
      }
      patchStudioItem(setItems, key, { status: "saved", error: undefined });
      return true;
    } catch (err: unknown) {
      patchStudioItem(setItems, key, {
        status: "error",
        error: errorText(err),
      });
      return false;
    }
  };

  const translateChapterItem = (
    item: StudioItemState,
    prevComments?: string[],
  ): Promise<string[] | null> =>
    translateStudioItem(item, setChapterItems, prevComments);

  const translateSingleCommentary = (item: StudioItemState) =>
    translateStudioItem(item, setSingleCommentaries);

  const saveSingleCommentary = (item: StudioItemState) =>
    saveStudioItem(item, setSingleCommentaries);

  const translateBookCommentary = (item: StudioItemState) =>
    translateStudioItem(item, setBookCommentaryItems);

  const saveBookCommentary = (item: StudioItemState) =>
    saveStudioItem(item, setBookCommentaryItems);

  const postBatchApi = async (
    payload: Record<string, unknown>,
  ): Promise<{ res: Response; data: BatchApiResponse }> => {
    const res = await fetch("/api/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as BatchApiResponse;
    return { res, data };
  };

  const submitBatchJob = async (opts: {
    mode: "chapter" | "book";
    indexTitle: string;
    items: BatchItemInput[];
    runId: number;
  }): Promise<
    | { outcome: "job"; job: BatchJobSummary }
    | { outcome: "fallback" }
    | { outcome: "error"; message: string }
    | { outcome: "cancelled" }
  > => {
    setBatchState({
      phase: "submitting",
      total: opts.items.length,
      provider: llm.provider,
      model: llm.model,
    });
    try {
      const { res, data } = await postBatchApi({
        action: "create",
        mode: opts.mode,
        indexTitle: opts.indexTitle,
        targetLanguage,
        items: opts.items,
        llmConfig: llmRequest,
      });
      if (batchRunToken.current !== opts.runId) {
        return { outcome: "cancelled" };
      }
      if (isBatchUnavailable(res, data)) {
        return { outcome: "fallback" };
      }
      if (!res.ok || !data.job) {
        return {
          outcome: "error",
          message: data.error || `Batch create error (${res.status})`,
        };
      }
      return { outcome: "job", job: data.job };
    } catch (err: unknown) {
      if (batchRunToken.current !== opts.runId) {
        return { outcome: "cancelled" };
      }
      return { outcome: "error", message: errorText(err) };
    }
  };

  const pollBatchJob = async (initialJob: BatchJobSummary, runId: number) => {
    let current = initialJob;
    let consecutiveFailures = 0;

    while (batchRunToken.current === runId) {
      const shouldStop =
        (current.status === "completed" && current.resultsReady) ||
        current.status === "failed" ||
        current.status === "cancelled" ||
        current.status === "expired";
      if (shouldStop) return;

      await wait(BATCH_POLL_MS);
      if (batchRunToken.current !== runId) return;

      try {
        const { res, data } = await postBatchApi({
          action: "status",
          id: current.id,
          llmConfig: llmRequest,
        });
        if (batchRunToken.current !== runId) return;
        if (!res.ok || !data.job) {
          throw new Error(
            data.error || `Batch status error (${res.status})`,
          );
        }
        current = data.job;
        consecutiveFailures = 0;
        const next = mergeJobIntoBatchState(current);
        setBatchState(next);
        if (next.phase !== "polling") return;
      } catch (err: unknown) {
        consecutiveFailures++;
        if (consecutiveFailures >= 3) {
          setBatchState((prev) => ({
            ...prev,
            phase: "error",
            error: errorText(err),
          }));
          return;
        }
        setBatchState((prev) => ({
          ...prev,
          notice: `Status check failed (${errorText(err)}); retrying…`,
        }));
      }
    }
  };

  const dismissBatch = () => {
    batchRunToken.current++;
    batchMetaRef.current = null;
    setBatchState({ phase: "idle" });
    setBatchScope(null);
  };

  const cancelActiveBatch = async () => {
    const id = batchState.jobId;
    if (!id) {
      if (batchState.phase === "preparing" || batchState.phase === "fallback") {
        batchRunToken.current++;
        setBatchState((prev) => ({
          ...prev,
          phase: "cancelled",
          cancelRequested: true,
          notice:
            prev.phase === "preparing"
              ? "Preparation cancelled."
              : "Sequential translation cancelled.",
        }));
      }
      return;
    }
    if (batchState.cancelRequested) return;
    setBatchState((prev) => ({
      ...prev,
      cancelRequested: true,
      error: undefined,
    }));
    try {
      const { res, data } = await postBatchApi({
        action: "cancel",
        id,
        llmConfig: llmRequest,
      });
      if (!res.ok || !data.job) {
        throw new Error(data.error || `Batch cancel error (${res.status})`);
      }
      setBatchState(mergeJobIntoBatchState(data.job));
    } catch (err: unknown) {
      setBatchState((prev) => ({
        ...prev,
        cancelRequested: false,
        error: `Cancel failed: ${errorText(err)}`,
      }));
    }
  };

  const translateChapterSequential = async (
    snapshot: StudioItemState[],
    pending: StudioItemState[],
    runId: number,
  ): Promise<{ succeeded: number; failed: number }> => {
    setBatchTranslating(true);
    setBatchProgress({ done: 0, total: pending.length });
    let succeeded = 0;
    let failed = 0;
    try {
      for (const item of pending) {
        if (batchRunToken.current !== runId) break;
        const idx = snapshot.indexOf(item);
        const prev = idx > 0 ? snapshot[idx - 1].comments : undefined;
        const drafts = await translateChapterItem(item, prev);
        if (drafts) succeeded++;
        else failed++;
        setBatchProgress((p) => ({ ...p, done: p.done + 1 }));
      }
    } finally {
      setBatchTranslating(false);
    }
    return { succeeded, failed };
  };

  const handleTranslateAllChapter = async (mode: TranslateAllMode) => {
    if (batchTranslating || isBatchPhaseBusy(batchState.phase)) return;
    const snapshot = chapterItems;
    const pending = pendingTranslateAllItems(snapshot, mode);
    if (pending.length === 0) return;

    const runId = ++batchRunToken.current;
    const items = pending.map((item) => {
      const idx = snapshot.indexOf(item);
      const prev = idx > 0 ? snapshot[idx - 1].comments : undefined;
      return buildDraftInput(
        item.ref,
        item.comments,
        item.helperComments,
        prev,
        item.indexTitle,
      );
    });

    setBatchScope("chapter");
    batchMetaRef.current = {
      mode: "chapter",
      indexTitle: chapterIndexTitle,
      targetLanguage,
    };

    const submitted = await submitBatchJob({
      mode: "chapter",
      indexTitle: chapterIndexTitle,
      items,
      runId,
    });
    if (submitted.outcome === "cancelled") return;
    if (submitted.outcome === "error") {
      setBatchState((prev) => ({
        ...prev,
        phase: "error",
        error: submitted.message,
      }));
      return;
    }
    if (submitted.outcome === "fallback") {
      setBatchState({
        phase: "fallback",
        provider: llm.provider,
        model: llm.model,
        total: items.length,
        counts: { total: items.length, completed: 0, failed: 0 },
        notice: "Batch API unavailable — using sequential translation.",
      });
      const result = await translateChapterSequential(snapshot, pending, runId);
      if (batchRunToken.current !== runId) return;
      const counts = {
        total: pending.length,
        completed: result.succeeded,
        failed: result.failed,
      };
      if (result.succeeded === 0 && result.failed > 0) {
        setBatchState((prev) => ({
          ...prev,
          phase: "error",
          counts,
          error: `Sequential fallback failed for all ${result.failed} segments.`,
        }));
      } else {
        setBatchState((prev) => ({
          ...prev,
          phase: "done",
          counts,
          notice:
            `Batch API unavailable — sequential translation finished (${result.succeeded} drafts` +
            (result.failed ? `, ${result.failed} errors` : "") +
            "). Review drafts and Save all.",
          error: undefined,
        }));
      }
      return;
    }

    const next = mergeJobIntoBatchState(submitted.job);
    setBatchState(next);
    if (next.phase === "polling") {
      void pollBatchJob(submitted.job, runId);
    }
  };

  const handleChapterBatchImport = async () => {
    const jobId = batchState.jobId;
    if (!jobId || batchState.phase !== "ready") return;
    const runId = batchRunToken.current;
    setBatchState((prev) => ({ ...prev, phase: "importing", error: undefined }));
    try {
      const { res, data } = await postBatchApi({
        action: "import",
        id: jobId,
        llmConfig: llmRequest,
      });
      if (batchRunToken.current !== runId) return;
      if (!res.ok || !data.items) {
        const message = data.error || `Batch import error (${res.status})`;
        setBatchState((prev) =>
          res.status === 409
            ? { ...prev, phase: "error", error: message }
            : { ...prev, phase: "ready", error: message },
        );
        return;
      }
      const imported = data.items;
      const byKey = new Map(
        imported
          .filter((item) => item.complete && item.drafts?.length > 0)
          .map((item) => [
            studioItemKey({
              ref: item.ref,
              indexTitle: item.indexTitle ?? chapterIndexTitle,
            }),
            item,
          ]),
      );
      const applied = byKey.size;
      setChapterItems((prev) =>
        prev.map((item) => {
          const result = byKey.get(studioItemKey(item));
          if (!result) return item;
          return {
            ...item,
            drafts: result.drafts,
            status: "translated",
            error: undefined,
          };
        }),
      );
      setBatchState((prev) => ({
        ...prev,
        phase: "done",
        counts: data.job?.counts ?? prev.counts,
        resultsReady: true,
        importedAt: data.job?.importedAt ?? new Date().toISOString(),
        notice: `Imported ${applied} draft segment${applied === 1 ? "" : "s"}. Review drafts, then click Save all.`,
        error: undefined,
      }));
    } catch (err: unknown) {
      if (batchRunToken.current !== runId) return;
      setBatchState((prev) => ({
        ...prev,
        phase: "ready",
        error: errorText(err),
      }));
    }
  };

  const saveChapterItem = (item: StudioItemState) =>
    saveStudioItem(item, setChapterItems);

  const handleSaveAllChapter = async () => {
    setBatchSaving(true);
    const toSave = chapterItems.filter((it) => it.drafts && it.status !== "saved");
    for (const item of toSave) {
      await saveChapterItem(item);
    }
    setBatchSaving(false);
  };

  const runBookSequentialFallback = async (
    items: BatchItemInput[],
    indexTitle: string,
    actualLanguage: TargetLanguage,
    runId: number,
  ) => {
    const counts = { total: items.length, completed: 0, failed: 0 };
    setBatchState({
      phase: "fallback",
      provider: llm.provider,
      model: llm.model,
      total: items.length,
      counts,
      notice: "Batch API unavailable — generating and saving sequentially.",
    });
    let completed = 0;
    let failed = 0;
    for (const item of items) {
      if (batchRunToken.current !== runId) return;
      try {
        const draftRes = await fetch("/api/draft", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...item, llmConfig: llmRequest }),
        });
        const draftBody = (await draftRes.json().catch(() => ({}))) as {
          drafts?: string[];
          error?: string;
        };
        if (!draftRes.ok) {
          throw new Error(draftBody.error || `Draft error (${draftRes.status})`);
        }
        const drafts = Array.isArray(draftBody.drafts) ? draftBody.drafts : [];
        if (drafts.length === 0) throw new Error("No draft returned");
        if (batchRunToken.current !== runId) return;

        const itemIndexTitle = item.indexTitle || indexTitle;
        const saveRes = await fetch("/api/version-file", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            indexTitle: itemIndexTitle,
            ref: item.ref,
            drafts: versionLeafDraft(drafts),
            actualLanguage,
          }),
        });
        const saveBody = (await saveRes.json().catch(() => ({}))) as {
          error?: string;
        };
        if (!saveRes.ok) {
          throw new Error(saveBody.error || `Save error (${saveRes.status})`);
        }
        markBookItemSaved(item.ref, itemIndexTitle, drafts);
        completed++;
      } catch {
        failed++;
      }
      if (batchRunToken.current !== runId) return;
      setBatchState((prev) => ({
        ...prev,
        phase: "fallback",
        counts: { total: items.length, completed, failed },
      }));
    }
    if (batchRunToken.current !== runId) return;
    if (completed === 0 && failed > 0) {
      setBatchState((prev) => ({
        ...prev,
        phase: "error",
        counts: { total: items.length, completed, failed },
        error: `Sequential fallback failed for all ${failed} segments.`,
      }));
    } else {
      setBatchState((prev) => ({
        ...prev,
        phase: "done",
        counts: { total: items.length, completed, failed },
        notice:
          `Batch API unavailable — saved ${completed} segment${completed === 1 ? "" : "s"} sequentially` +
          (failed ? ` (${failed} failed)` : "") +
          ".",
        error: undefined,
      }));
    }
  };

  const handleTranslateAllBook = async (mode: TranslateAllMode) => {
    if (
      !outline ||
      outline.nodes.length === 0 ||
      batchTranslating ||
      isBatchPhaseBusy(batchState.phase)
    ) {
      return;
    }
    const includeExisting = mode === "retranslate";

    const currentOutline = outline;
    const runId = ++batchRunToken.current;
    setBatchScope("book");
    batchMetaRef.current = {
      mode: "book",
      indexTitle: currentOutline.indexTitle,
      targetLanguage,
    };
    setBatchState({
      phase: "preparing",
      prepared: 0,
      totalSections: currentOutline.nodes.length,
      provider: llm.provider,
      model: llm.model,
    });

    let items: BatchItemInput[] = [];
    const sectionErrors: string[] = [];
    let preparedSections = 0;
    try {
      const localSegments = await fetchVersionSegments(
        currentOutline.indexTitle,
        targetLanguage,
      );
      if (batchRunToken.current !== runId) return;
      setBookLocalSegments(localSegments);

      const seenRefs = new Set<string>();
      for (const node of currentOutline.nodes) {
        if (batchRunToken.current !== runId) return;
        try {
          let result = await fetchRefData(node.ref);
          if (batchRunToken.current !== runId) return;
          const sectionRef = result.sectionRef || result.parsed.ref;
          if (
            result.primary &&
            !Array.isArray(result.primary.text) &&
            sectionRef !== result.parsed.ref
          ) {
            result = await fetchRefData(sectionRef);
            if (batchRunToken.current !== runId) return;
          }

          if (result.primary) {
            const sourceTexts = getComments(result.primary);
            const helperTexts = result.helper
              ? getComments(result.helper)
              : [];
            const targetVersion = result.versions.find(
              (version) =>
                version.actualLanguage === targetLanguage &&
                hasContent(version.text),
            );
            const targetTexts = targetVersion
              ? getComments(targetVersion)
              : [];
            const effectiveSectionRef =
              result.sectionRef || result.parsed.ref || sectionRef;

            sourceTexts.forEach((comment, index) => {
              if (!comment) return;
              const ref = leafRef(effectiveSectionRef, index + 1);
              if (seenRefs.has(ref)) return;
              if (targetTexts[index] && targetTexts[index].length > 0) return;
              if (!includeExisting) {
                const savedSegment = findVersionSegmentClient(localSegments, ref);
                if (savedSegment !== undefined && hasContent(savedSegment)) {
                  return;
                }
              }
              seenRefs.add(ref);
              const helperComment = helperTexts[index] ?? "";
              const helperComments = helperComment ? [helperComment] : [];
              const prevComment =
                index > 0 && sourceTexts[index - 1]
                  ? [sourceTexts[index - 1]]
                  : undefined;
              items.push(
                buildDraftInput(
                  ref,
                  [comment],
                  helperComments,
                  prevComment,
                  currentOutline.indexTitle,
                ),
              );
            });
          }
        } catch (err: unknown) {
          sectionErrors.push(`${node.ref}: ${errorText(err)}`);
        }
        preparedSections++;
        if (batchRunToken.current !== runId) return;
        setBatchState((prev) => ({
          ...prev,
          prepared: preparedSections,
        }));
      }

      for (const item of pendingTranslateAllItems(bookCommentaryItems, mode)) {
        if (batchRunToken.current !== runId) return;
        items.push(
          buildDraftInput(
            item.ref,
            item.comments,
            item.helperComments,
            undefined,
            item.indexTitle,
          ),
        );
      }
    } catch (err: unknown) {
      if (batchRunToken.current !== runId) return;
      setBatchState({
        phase: "error",
        error: errorText(err),
        provider: llm.provider,
        model: llm.model,
      });
      return;
    }

    if (batchRunToken.current !== runId) return;
    items = items.filter(Boolean);
    if (items.length === 0) {
      if (
        sectionErrors.length > 0 &&
        preparedSections === sectionErrors.length
      ) {
        setBatchState({
          phase: "error",
          error: `Could not prepare any sections: ${sectionErrors[0]}`,
          provider: llm.provider,
          model: llm.model,
        });
      } else {
        setBatchState({
          phase: "done",
          provider: llm.provider,
          model: llm.model,
          prepared: preparedSections,
          totalSections: currentOutline.nodes.length,
          notice:
            sectionErrors.length > 0
              ? `No translatable items found in the prepared sections (${sectionErrors.length} section(s) failed to load).`
              : includeExisting
                ? "No translatable items found — nothing to send."
                : "No translation gaps found — nothing to send.",
        });
      }
      return;
    }

    const submitted = await submitBatchJob({
      mode: "book",
      indexTitle: currentOutline.indexTitle,
      items,
      runId,
    });
    if (submitted.outcome === "cancelled") return;
    if (submitted.outcome === "error") {
      setBatchState((prev) => ({
        ...prev,
        phase: "error",
        error: submitted.message,
      }));
      return;
    }
    if (submitted.outcome === "fallback") {
      await runBookSequentialFallback(
        items,
        currentOutline.indexTitle,
        targetLanguage,
        runId,
      );
      return;
    }

    const next = mergeJobIntoBatchState(submitted.job);
    if (sectionErrors.length > 0 && next.phase === "polling") {
      next.notice = `${sectionErrors.length} section(s) could not be prepared.`;
    }
    setBatchState(next);
    if (next.phase === "polling") {
      void pollBatchJob(submitted.job, runId);
    }
  };

  const handleBookBatchImport = async () => {
    const jobId = batchState.jobId;
    if (!jobId || batchState.phase !== "ready") return;
    const runId = batchRunToken.current;
    const meta = batchMetaRef.current;
    const indexTitle = meta?.indexTitle || outline?.indexTitle || "";
    const actualLanguage = meta?.targetLanguage || targetLanguage;
    setBatchState((prev) => ({ ...prev, phase: "importing", error: undefined }));
    try {
      const { res, data } = await postBatchApi({
        action: "import",
        id: jobId,
        llmConfig: llmRequest,
      });
      if (batchRunToken.current !== runId) return;
      if (!res.ok || !data.items) {
        const message = data.error || `Batch import error (${res.status})`;
        setBatchState((prev) =>
          res.status === 409
            ? { ...prev, phase: "error", error: message }
            : { ...prev, phase: "ready", error: message },
        );
        return;
      }
      if (!indexTitle) {
        throw new Error("Missing index title for saving imported drafts");
      }
      const imported = data.items;
      setBatchState((prev) => ({
        ...prev,
        phase: "saving",
        importedAt: data.job?.importedAt ?? new Date().toISOString(),
        notice: `Saving 0/${imported.length} imported segments…`,
        error: undefined,
      }));

      let saved = 0;
      const saveErrors: string[] = [];
      for (const item of imported) {
        if (batchRunToken.current !== runId) return;
        if (!item.complete || !item.drafts?.length) {
          saveErrors.push(`${item.ref}: incomplete result`);
          continue;
        }
        const itemIndexTitle = item.indexTitle || indexTitle;
        try {
          const saveRes = await fetch("/api/version-file", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              indexTitle: itemIndexTitle,
              ref: item.ref,
              drafts: versionLeafDraft(item.drafts),
              actualLanguage,
            }),
          });
          if (!saveRes.ok) {
            const body = (await saveRes.json().catch(() => ({}))) as {
              error?: string;
            };
            throw new Error(body.error || `Save error (${saveRes.status})`);
          }
          markBookItemSaved(item.ref, itemIndexTitle, item.drafts);
          saved++;
        } catch (err: unknown) {
          saveErrors.push(`${item.ref}: ${errorText(err)}`);
        }
        if (batchRunToken.current !== runId) return;
        setBatchState((prev) => ({
          ...prev,
          phase: "saving",
          notice: `Saving ${saved}/${imported.length} imported segments…`,
        }));
      }

      if (batchRunToken.current !== runId) return;
      if (saveErrors.length > 0) {
        setBatchState((prev) => ({
          ...prev,
          phase: "error",
          counts: data.job?.counts ?? prev.counts,
          error: `Saved ${saved}/${imported.length} segments; ${saveErrors.length} failed (${saveErrors[0]}).`,
        }));
      } else {
        setBatchState((prev) => ({
          ...prev,
          phase: "done",
          counts: data.job?.counts ?? prev.counts,
          resultsReady: true,
          notice: `Imported and saved ${saved} segment${saved === 1 ? "" : "s"} across loaded Version files.`,
          error: undefined,
        }));
      }
    } catch (err: unknown) {
      if (batchRunToken.current !== runId) return;
      setBatchState((prev) => ({
        ...prev,
        phase: "ready",
        error: errorText(err),
      }));
    }
  };

  const updateChapterDraft = (item: StudioItemState, idx: number, value: string) =>
    updateStudioDraft(setChapterItems, item, idx, value);

  const updateSingleCommentaryDraft = (
    item: StudioItemState,
    idx: number,
    value: string,
  ) => updateStudioDraft(setSingleCommentaries, item, idx, value);

  const updateBookCommentaryDraft = (
    item: StudioItemState,
    idx: number,
    value: string,
  ) => updateStudioDraft(setBookCommentaryItems, item, idx, value);

  const markBookItemSaved = (
    ref: string,
    indexTitle: string,
    drafts: string[],
  ) => {
    const key = studioItemKey({ ref, indexTitle });
    setBookCommentaryItems((prev) =>
      prev.map((item) =>
        studioItemKey(item) === key
          ? { ...item, drafts: [...drafts], status: "saved", error: undefined }
          : item,
      ),
    );
    if (
      outline &&
      indexTitle.trim().toLowerCase() === outline.indexTitle.trim().toLowerCase()
    ) {
      let normalizedRef = ref.trim();
      try {
        normalizedRef = parseRef(ref).ref;
      } catch {
        // Keep the raw Ref for malformed legacy data.
      }
      setBookLocalSegments((prev) => ({
        ...prev,
        [normalizedRef]: versionLeafDraft(drafts),
      }));
    }
  };

  const handleSaveAllBookCommentaries = async () => {
    setBatchSaving(true);
    const toSave = bookCommentaryItems.filter(
      (item) => item.drafts && item.status !== "saved",
    );
    for (const item of toSave) {
      await saveBookCommentary(item);
    }
    setBatchSaving(false);
  };

  const runTranslateAllSegment = async (mode: TranslateAllMode) => {
    if (!loaded || segmentTranslating) return;
    const basePending =
      Boolean(loaded) && (mode === "retranslate" || !drafts);
    const commentaryPending = pendingTranslateAllItems(
      singleCommentaries,
      mode,
    );
    const total = (basePending ? 1 : 0) + commentaryPending.length;
    if (total === 0) return;
    setSegmentTranslating(true);
    setSegmentProgress({ done: 0, total });
    try {
      if (basePending) {
        await translateBaseSegment();
        setSegmentProgress((prev) => ({ ...prev, done: prev.done + 1 }));
      }
      for (const item of commentaryPending) {
        await translateSingleCommentary(item);
        setSegmentProgress((prev) => ({ ...prev, done: prev.done + 1 }));
      }
    } finally {
      setSegmentTranslating(false);
    }
  };

  const requestTranslateAllSegment = () => {
    if (!loaded) return;
    const summary = summarizeTranslateAll([
      ...(loaded ? [{ hasTargetTranslation: false, drafts }] : []),
      ...singleCommentaries.map((item) => ({
        hasTargetTranslation: item.hasTargetTranslation,
        drafts: item.drafts,
      })),
    ]);
    if (summary.translatable === 0) return;
    if (summary.existingDrafts > 0) {
      setTranslateAllPrompt({
        scope: "single",
        existingCount: summary.existingDrafts,
        remainingCount: summary.remaining,
      });
      return;
    }
    void runTranslateAllSegment("keep-existing");
  };

  const requestTranslateAllChapter = () => {
    const summary = summarizeTranslateAll(chapterItems);
    if (summary.translatable === 0) return;
    if (summary.existingDrafts > 0) {
      setTranslateAllPrompt({
        scope: "chapter",
        existingCount: summary.existingDrafts,
        remainingCount: summary.remaining,
      });
      return;
    }
    void handleTranslateAllChapter("keep-existing");
  };

  const requestTranslateAllBook = () => {
    if (!outline || outline.nodes.length === 0) return;
    const baseDrafts = Object.values(bookLocalSegments).filter((value) =>
      hasContent(value),
    ).length;
    const commentaryDrafts = bookCommentaryItems.filter(
      (item) => !item.hasTargetTranslation && item.drafts,
    ).length;
    const existingCount = baseDrafts + commentaryDrafts;
    if (existingCount > 0) {
      setTranslateAllPrompt({
        scope: "book",
        existingCount,
        remainingCount: null,
      });
      return;
    }
    void handleTranslateAllBook("keep-existing");
  };

  const handleTranslateAllChoice = (mode: TranslateAllMode) => {
    const prompt = translateAllPrompt;
    if (!prompt) return;
    setTranslateAllPrompt(null);
    if (prompt.scope === "single") void runTranslateAllSegment(mode);
    else if (prompt.scope === "chapter") void handleTranslateAllChapter(mode);
    else void handleTranslateAllBook(mode);
  };

  const batchBusy =
    batchTranslating || segmentTranslating || isBatchPhaseBusy(batchState.phase);
  const bookSavedEntries = Object.entries(bookLocalSegments).filter(
    ([, value]) => hasContent(value),
  );
  const countBookSavedForNode = (nodeRef: string) =>
    bookSavedEntries.filter(
      ([key]) => key === nodeRef || key.startsWith(`${nodeRef}:`),
    ).length;
  const sourceComments = loaded ? getComments(loaded.primary) : [];
  const sourceText = sourceComments.join(" ");
  const matchingGlossary =
    targetLanguage === "fr" && glossaryToggle
      ? Object.entries(glossary).filter(
          ([term]) => sourceText && sourceText.includes(term),
        )
      : [];

  return (
    <div className="flex flex-col min-h-screen bg-sefaria-wash">
      <header className="bg-sefaria px-6 py-4">
        <div className="flex items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3">
            <h1 className="text-xl font-semibold text-white">
              Sefaria Translation Studio
            </h1>
            <PoweredBySefaria variant="white" />
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={async () => {
                try {
                  const ctx = {
                    input,
                    ref: loaded?.parsed,
                    llm: { ...llm, apiKey: llm.apiKey ? "***" : "" },
                    versions: loaded?.versions,
                    primary: loaded
                      ? {
                          versionTitle: loaded.primary.versionTitle,
                          actualLanguage: loaded.primary.actualLanguage,
                          text: loaded.primary.text,
                        }
                      : null,
                    helperLangs: helperLangs.map((h) => ({
                      lang: h.lang,
                      enabled: h.enabled,
                    })),
                    toggles: { prevSegToggle, glossaryToggle, notesToggle },
                    notes,
                    glossary,
                    prevSegments,
                    drafts,
                    error,
                    refusal,
                    _sefariaRaw: debugSefariaRaw.current,
                    _llmExchange: debugLlmExchange.current,
                  };

                  await navigator.clipboard.writeText(
                    JSON.stringify(ctx, null, 2),
                  );

                  setDebugExportMessage({
                    kind: "success",
                    text: "Debug payload copied to clipboard.",
                  });
                  window.setTimeout(() => setDebugExportMessage(null), 2500);
                } catch {
                  setDebugExportMessage({
                    kind: "error",
                    text: "Failed to copy debug payload to clipboard.",
                  });
                  window.setTimeout(() => setDebugExportMessage(null), 4000);
                }
              }}
              className="rounded-lg border border-white/30 px-3 py-1.5 text-sm text-white/90 hover:bg-white/10"
            >
              Export debug
            </button>
            <Link
              href="/translations"
              className="rounded-lg border border-white/30 px-3 py-1.5 text-sm text-white/90 hover:bg-white/10"
            >
              Saved translations
            </Link>
            <button
              onClick={() => setShowSettings(!showSettings)}
              className="rounded-lg border border-white/30 px-3 py-1.5 text-sm text-white/90 hover:bg-white/10"
            >
              ⚙ Settings
            </button>
          </div>
        </div>
          {debugExportMessage && (
            <div
              className={`mt-3 rounded-lg border px-4 py-3 text-sm ${
                debugExportMessage.kind === "success"
                  ? "border-green-200 bg-green-50 text-green-700"
                  : "border-red-200 bg-red-50 text-red-700"
              }`}
            >
              {debugExportMessage.text}
            </div>
          )}
        {showSettings && (
          <div className="mt-3 grid grid-cols-1 gap-3 rounded-lg border border-white/15 bg-white p-4 sm:grid-cols-3">
            <fieldset className="sm:col-span-3" disabled={!llmMode || batchBusy}>
              <legend className="mb-1 text-xs font-medium text-zinc-500">LLM configuration</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="llm-config-source"
                    checked={llmMode === "env"}
                    disabled={!environment?.configured}
                    onChange={() => setLlmMode("env")}
                  />
                  Use server settings (.env)
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="llm-config-source"
                    checked={llmMode === "override"}
                    onChange={() => setLlmMode("override")}
                  />
                  Override on this browser
                </label>
              </div>
              {llmMode && !environment?.configured && (
                <p className="mt-1 text-xs text-zinc-500">No usable server configuration. Set it in .env.local or enter your own settings below.</p>
              )}
            </fieldset>
            <div>
              <label htmlFor="llm-provider" className="block text-xs font-medium text-zinc-500 mb-1">
                Provider
              </label>
              <select
                id="llm-provider"
                disabled={usingEnv || batchBusy}
                value={llm.provider}
                onChange={(e) => {
                  const provider = e.target.value as LlmProvider;
                  updateLlm({
                    provider,
                    model: DEFAULT_LLM_MODELS[provider],
                    apiKey: "",
                  });
                }}
                className="w-full rounded border border-zinc-300 bg-white px-3 py-1.5 text-sm"
              >
                {LLM_PROVIDERS.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="llm-model" className="block text-xs font-medium text-zinc-500 mb-1">
                Model
              </label>
              <input
                id="llm-model"
                readOnly={usingEnv || batchBusy}
                type="text"
                list="llm-model-options"
                value={llm.model}
                onChange={(e) => updateLlm({ model: e.target.value })}
                placeholder={DEFAULT_LLM_MODELS[llm.provider]}
                spellCheck={false}
                autoComplete="off"
                className="w-full rounded border border-zinc-300 bg-white px-3 py-1.5 text-sm"
              />
              <datalist id="llm-model-options">
                {MODEL_OPTIONS[llm.provider].map((model) => (
                  <option key={model} value={model} />
                ))}
              </datalist>
              {!usingEnv && (
                <p className="mt-1 text-[11px] leading-snug text-zinc-500">
                  Pick a suggestion or type any model ID.
                </p>
              )}
            </div>
            <div>
              <label htmlFor="llm-api-key" className="block text-xs font-medium text-zinc-500 mb-1">
                API Key
              </label>
              <input
                id="llm-api-key"
                type="password"
                readOnly={usingEnv || batchBusy}
                value={llm.apiKey}
                onChange={(e) => updateLlm({ apiKey: e.target.value })}
                placeholder={usingEnv
                  ? (environment?.configured ? "Configured on the server" : "No server key configured")
                  : API_KEY_PLACEHOLDERS[llm.provider]}
                className="w-full rounded border border-zinc-300 bg-white px-3 py-1.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-500 mb-1">
                Translation target language
              </label>
              <select
                value={targetLanguage}
                onChange={(e) => {
                  const next = e.target.value as TargetLanguage;
                  setTargetLanguage(next);
                  setDrafts(null);
                  setSaved(false);
                  setSettingsChanged(true);
                                setError(null);
                }}
                disabled={batchBusy || batchSaving}
                className="w-full rounded border border-zinc-300 bg-white px-3 py-1.5 text-sm disabled:opacity-60"
              >
                {TARGET_LANGUAGES.map((opt) => (
                  <option key={opt.actualLanguage} value={opt.actualLanguage}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
      </header>

      <div className="mx-auto w-full max-w-7xl px-6 py-6">
        {/* Mode tabs */}
        <div className="mb-4 flex gap-1 rounded-lg border border-zinc-200 bg-white p-1 w-fit">
          <button
            onClick={() => setMode("single")}
            className={`rounded-md px-4 py-1.5 text-sm font-medium ${
              mode === "single"
                ? "bg-sefaria text-white"
                : "text-zinc-600 hover:bg-sefaria-light"
            }`}
          >
            Segment
          </button>
          <button
            onClick={() => setMode("chapter")}
            className={`rounded-md px-4 py-1.5 text-sm font-medium ${
              mode === "chapter"
                ? "bg-sefaria text-white"
                : "text-zinc-600 hover:bg-sefaria-light"
            }`}
          >
            Chapter
          </button>
          <button
            onClick={() => setMode("book")}
            className={`rounded-md px-4 py-1.5 text-sm font-medium ${
              mode === "book"
                ? "bg-sefaria text-white"
                : "text-zinc-600 hover:bg-sefaria-light"
            }`}
          >
            Book
          </button>
        </div>

        <CommentaryOptions
          enabled={includeCommentaries}
          maxDepth={commentaryMaxDepth}
          worksText={commentaryWorksText}
          disabled={loading || chapterLoading || bookLoading}
          onEnabledChange={setIncludeCommentaries}
          onMaxDepthChange={setCommentaryMaxDepth}
          onWorksTextChange={setCommentaryWorksText}
        />

        {commentaryLoad?.scope === mode && (
          <CommentaryStatus
            state={commentaryLoad}
            onCancel={abortCommentaryFetch}
          />
        )}

        {mode === "single" && (
        <>
        {/* Input bar */}
        <div className="flex gap-3">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleLoad()}
            placeholder="Sefaria URL or Ref (e.g. Rashi on Genesis 1:1)"
            className="flex-1 rounded-lg border border-zinc-300 bg-white px-4 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-sefaria-mid focus:outline-none focus:ring-1 focus:ring-sefaria-mid"
          />
          <button
            onClick={() => handleLoad()}
            disabled={loading || !input.trim()}
            className="rounded-lg bg-sefaria px-5 py-2.5 text-sm font-medium text-white hover:bg-sefaria-hover disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading ? <Spinner /> : "Load"}
          </button>
        </div>

        {error && (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
            <button
              onClick={() => setError(null)}
              className="ml-3 font-medium underline"
            >
              Close
            </button>
          </div>
        )}

        {refusal && (
          <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            {refusal}
          </div>
        )}

        {loaded && (
          <div className="mt-6 space-y-6">
            <div className="flex items-center justify-between">
              <div className="flex min-w-0 items-center gap-2">
                <h2 className="truncate text-lg font-medium text-zinc-800">
                  {loaded.parsed.ref}
                </h2>
                <SefariaRefLink reference={loaded.parsed.ref} />
              </div>
              <div className="flex items-center gap-2">
                {settingsChanged && (
                  <span className="text-xs text-amber-600 font-medium">
                    ● Context changed
                  </span>
                )}
                <button
                  onClick={requestTranslateAllSegment}
                  disabled={drafting || batchBusy}
                  className="rounded-lg bg-sefaria px-4 py-2 text-sm font-medium text-white hover:bg-sefaria-hover disabled:opacity-50"
                >
                  {segmentTranslating ? (
                    <span className="flex items-center gap-2">
                      <Spinner /> Translating {segmentProgress.done}/
                      {segmentProgress.total}…
                    </span>
                  ) : (
                    "Translate all"
                  )}
                </button>
                <button
                  onClick={handleTranslate}
                  disabled={drafting || batchBusy}
                  className="rounded-lg border border-sefaria/30 bg-sefaria-light px-4 py-2 text-sm font-medium text-sefaria hover:bg-sefaria-light/80 disabled:opacity-50"
                >
                  {drafting ? (
                    <span className="flex items-center gap-2">
                      <Spinner /> Translating…
                    </span>
                  ) : drafts ? (
                    "Re-translate"
                  ) : (
                    "Translate"
                  )}
                </button>
                {drafts && (
                  <button
                    onClick={handleSave}
                    disabled={saving || saved}
                    className="rounded-lg bg-sefaria-mid px-4 py-2 text-sm font-medium text-white hover:bg-sefaria disabled:opacity-50"
                  >
                    {saving ? (
                      <span className="flex items-center gap-2">
                        <Spinner /> Saving…
                      </span>
                    ) : saved ? (
                      "✓ Saved"
                    ) : (
                      "Save"
                    )}
                  </button>
                )}
              </div>
            </div>

            {loaded.allPrimaries.length > 1 && (
              <details className="rounded-lg border border-zinc-200 bg-white">
                <summary className="cursor-pointer px-4 py-2 text-sm font-medium text-zinc-600">
                  Primary selector ({loaded.primary.versionTitle})
                </summary>
                <div className="border-t border-zinc-100 p-3 space-y-1">
                  {loaded.allPrimaries.map((v) => (
                    <button
                      key={v.versionTitle}
                      onClick={() => handleSelectPrimary(v)}
                      className={`block w-full rounded px-3 py-1.5 text-left text-sm ${
                        v.versionTitle === loaded.primary.versionTitle
                          ? "bg-sefaria-light text-sefaria font-medium"
                          : "text-zinc-700 hover:bg-sefaria-light"
                      }`}
                    >
                      {v.versionTitle}{" "}
                      <span className="text-zinc-400">
                        ({v.actualLanguage})
                      </span>
                    </button>
                  ))}
                </div>
              </details>
            )}

            {/* Context pack toggles */}
            <details
              open={panelOpen}
              onToggle={(e) =>
                setPanelOpen((e.target as HTMLDetailsElement).open)
              }
              className="rounded-lg border border-zinc-200 bg-white"
            >
              <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-zinc-600">
                Context pack
              </summary>
              <div className="border-t border-zinc-100 p-4 space-y-4">
                <Toggle
                  label="Previous segments"
                  checked={prevSegToggle}
                  onChange={(v) => {
                    setPrevSegToggle(v);
                    markSettingsChanged();
                  }}
                />

                {helperLangs.length > 0 && (
                  <div className="space-y-2">
                    <span className="text-xs font-medium uppercase text-zinc-500">
                      Helpers
                    </span>
                    {helperLangs.map((h) => (
                      <Toggle
                        key={h.lang}
                        label={h.lang.toUpperCase()}
                        checked={h.enabled}
                        onChange={() => toggleHelperLang(h.lang)}
                      />
                    ))}
                  </div>
                )}

                <Toggle
                  label="Glossary"
                  checked={targetLanguage === "fr" && glossaryToggle}
                  onChange={(v) => {
                    if (targetLanguage !== "fr") return;
                    setGlossaryToggle(v);
                    markSettingsChanged();
                  }}
                />
                {targetLanguage !== "fr" && (
                  <div className="text-xs text-amber-700">
                    Glossary works only for French for now.
                  </div>
                )}

                <Toggle
                  label="Notes"
                  checked={notesToggle}
                  onChange={(v) => {
                    setNotesToggle(v);
                    markSettingsChanged();
                  }}
                />

                <div>
                  <label className="block text-sm font-medium text-zinc-600 mb-1">
                    Translator notes
                  </label>
                  <textarea
                    value={notes}
                    onChange={(e) => {
                      setNotes(e.target.value);
                      markSettingsChanged();
                    }}
                    rows={2}
                    placeholder="Style, register, proper nouns…"
                    className="w-full rounded border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-sefaria-mid focus:outline-none focus:ring-1 focus:ring-sefaria-mid resize-y"
                  />
                </div>

                {matchingGlossary.length > 0 && (
                  <div>
                    <span className="text-xs font-medium uppercase text-zinc-500">
                      Matching glossary terms
                    </span>
                    <div className="mt-1 space-y-1">
                      {matchingGlossary.map(([term, fr]) => (
                        <div
                          key={term}
                          className="flex gap-2 text-sm text-zinc-700"
                        >
                          <span dir="rtl" className="font-medium">
                            {term}
                          </span>
                          <span className="text-zinc-400">→</span>
                          <span>{fr}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {targetLanguage === "fr" && (
                  <div>
                    <span className="text-xs font-medium uppercase text-zinc-500">
                      Add term
                    </span>
                    <div className="mt-1 flex gap-2">
                      <input
                        type="text"
                        value={newTermSource}
                        onChange={(e) => setNewTermSource(e.target.value)}
                        placeholder="Source term (Hebrew)"
                        dir="rtl"
                        className="flex-1 rounded border border-zinc-200 bg-zinc-50 px-2 py-1.5 text-sm focus:border-sefaria-mid focus:outline-none"
                      />
                      <input
                        type="text"
                        value={newTermFrench}
                        onChange={(e) => setNewTermFrench(e.target.value)}
                        placeholder="French"
                        className="flex-1 rounded border border-zinc-200 bg-zinc-50 px-2 py-1.5 text-sm focus:border-sefaria-mid focus:outline-none"
                      />
                      <button
                        onClick={handleAddGlossaryTerm}
                        disabled={!newTermSource.trim() || !newTermFrench.trim()}
                        className="rounded bg-sefaria-mid px-3 py-1.5 text-xs font-medium text-white hover:bg-sefaria disabled:opacity-50"
                      >
                        +
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </details>

            {/* Panels grid */}
            <div
              className={`grid gap-4 ${
                drafts
                  ? "grid-cols-1 lg:grid-cols-3"
                  : helperLangs.some((h) => h.enabled)
                    ? "grid-cols-1 lg:grid-cols-2"
                    : "grid-cols-1"
              }`}
            >
              <TextPanel
                title={`Source (${loaded.primary.actualLanguage.toUpperCase()})`}
                segments={sourceComments}
                dir="rtl"
                font="font-serif"
                sefariaRef={loaded.parsed.ref}
                sefariaLang={loaded.primary.actualLanguage}
              />

              {helperLangs.some((h) => h.enabled) && (
                <TextPanel
                  title={`Helper (${helperLangs.filter((h) => h.enabled).map((h) => h.lang.toUpperCase()).join(", ")})`}
                  segments={helperLangs
                    .filter((h) => h.enabled)
                    .flatMap((h) => getComments(h.versions[0]))}
                  sefariaRef={loaded.parsed.ref}
                  sefariaLang="en"
                />
              )}

              {drafts && (
                <TextPanel
                  title={`Draft (${targetLanguage.toUpperCase()})`}
                  segments={drafts}
                  editable
                  onChange={updateDraft}
                  sefariaRef={loaded.parsed.ref}
                  sefariaLang={targetLanguage}
                />
              )}
            </div>



            {saved && (
              <div className="rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-700">
                Draft saved to Version file for &quot;{loaded.parsed.indexTitle}&quot;.
              </div>
            )}

            {singleCommentaries.length > 0 && (
              <section aria-label="Loaded commentaries" className="space-y-4">
                <div className="flex flex-wrap items-end justify-between gap-2">
                  <div>
                    <h3 className="text-base font-medium text-zinc-800">
                      Sefaria commentaries
                    </h3>
                    <p className="text-xs text-zinc-500">
                      {singleCommentaries.length} commentar
                      {singleCommentaries.length === 1 ? "y" : "ies"} loaded alongside{" "}
                      {loaded.parsed.ref}. Each saves to its own Index Version file.
                    </p>
                  </div>
                </div>
                <div className="space-y-4">
                  {singleCommentaries.map((item) => (
                    <StudioItemCard
                      key={studioItemKey(item)}
                      item={item}
                      targetLanguage={targetLanguage}
                      targetLanguageName={TARGET_LANGUAGE_NAMES[targetLanguage]}
                      busy={batchBusy}
                      onTranslate={translateSingleCommentary}
                      onSave={saveSingleCommentary}
                      onDraftChange={updateSingleCommentaryDraft}
                    />
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
        </>
        )}

        {mode === "chapter" && (
        <>
        {/* Chapter input bar */}
        <div className="flex gap-3">
          <input
            type="text"
            value={chapterInput}
            onChange={(e) => setChapterInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleLoadChapter()}
            placeholder="Sefaria URL or Ref of the first segment of the chapter (e.g. Genesis 1:1)"
            className="flex-1 rounded-lg border border-zinc-300 bg-white px-4 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-sefaria-mid focus:outline-none focus:ring-1 focus:ring-sefaria-mid"
          />
          <button
            onClick={handleLoadChapter}
            disabled={chapterLoading || !chapterInput.trim()}
            className="rounded-lg bg-sefaria px-5 py-2.5 text-sm font-medium text-white hover:bg-sefaria-hover disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {chapterLoading ? <Spinner /> : "Load chapter"}
          </button>
        </div>

        {chapterError && (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {chapterError}
            <button
              onClick={() => setChapterError(null)}
              className="ml-3 font-medium underline"
            >
              Close
            </button>
          </div>
        )}

        {chapterItems.length > 0 && (() => {
          const gaps = chapterItems.filter((it) => !it.hasTargetTranslation);
          const alreadyTranslated = chapterItems.length - gaps.length;
          const translatedCount = chapterItems.filter((it) => it.drafts).length;
          const unsavedCount = chapterItems.filter(
            (it) => it.drafts && it.status !== "saved",
          ).length;
          const fragmentCount = chapterItems.filter(
            (it) => it.kind === "fragment",
          ).length;
          const commentaryCount = chapterItems.length - fragmentCount;
          const translateAll = summarizeTranslateAll(chapterItems);
          return (
            <div className="mt-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-200 bg-white px-4 py-3">
                <div className="text-sm text-zinc-600">
                  <span className="font-medium text-zinc-900">{chapterIndexTitle}</span>
                  {" — "}
                  {chapterItems.length} items ({fragmentCount} fragment
                  {fragmentCount === 1 ? "" : "s"}, {commentaryCount} commentar
                  {commentaryCount === 1 ? "y" : "ies"}) · {gaps.length} gaps
                  {alreadyTranslated > 0 &&
                    ` · ${alreadyTranslated} already in ${TARGET_LANGUAGE_NAMES[targetLanguage]}`}
                  {translatedCount > 0 && ` · ${translatedCount} translated`}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={requestTranslateAllChapter}
                    disabled={batchBusy || translateAll.translatable === 0}
                    className="rounded-lg bg-sefaria px-4 py-2 text-sm font-medium text-white hover:bg-sefaria-hover disabled:opacity-50"
                  >
                    {batchTranslating ? (
                      <span className="flex items-center gap-2">
                        <Spinner /> Translating {batchProgress.done}/{batchProgress.total}…
                      </span>
                    ) : batchScope === "chapter" &&
                      isBatchPhaseBusy(batchState.phase) ? (
                      <span className="flex items-center gap-2">
                        <Spinner /> Batch running…
                      </span>
                    ) : (
                      "Translate all"
                    )}
                  </button>
                  <button
                    onClick={handleSaveAllChapter}
                    disabled={batchSaving || unsavedCount === 0}
                    className="rounded-lg bg-sefaria-mid px-4 py-2 text-sm font-medium text-white hover:bg-sefaria disabled:opacity-50"
                  >
                    {batchSaving ? (
                      <span className="flex items-center gap-2">
                        <Spinner /> Saving…
                      </span>
                    ) : (
                      "Save all"
                    )}
                  </button>
                </div>
              </div>

              {batchScope === "chapter" && (
                <BatchPanel
                  state={batchState}
                  onCancel={cancelActiveBatch}
                  onImport={handleChapterBatchImport}
                  onDismiss={dismissBatch}
                  importLabel="Import results"
                />
              )}

              <div className="space-y-4">
                {chapterItems.map((item) => (
                  <StudioItemCard
                    key={studioItemKey(item)}
                    item={item}
                    targetLanguage={targetLanguage}
                    targetLanguageName={TARGET_LANGUAGE_NAMES[targetLanguage]}
                    busy={batchBusy}
                    onTranslate={translateChapterItem}
                    onSave={saveChapterItem}
                    onDraftChange={updateChapterDraft}
                  />
                ))}
              </div>
            </div>
          );
        })()}
        </>
        )}

        {mode === "book" && (
        <>
        <div className="flex gap-3">
          <input
            type="text"
            value={bookInput}
            onChange={(e) => setBookInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleLoadBook()}
            placeholder="Book URL or index title (e.g. Genesis, Berakhot)"
            className="flex-1 rounded-lg border border-zinc-300 bg-white px-4 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-sefaria-mid focus:outline-none focus:ring-1 focus:ring-sefaria-mid"
          />
          <button
            onClick={handleLoadBook}
            disabled={bookLoading || !bookInput.trim()}
            className="rounded-lg bg-sefaria px-5 py-2.5 text-sm font-medium text-white hover:bg-sefaria-hover disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {bookLoading ? <Spinner /> : "Load book"}
          </button>
        </div>

        {bookError && (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {bookError}
            <button
              onClick={() => setBookError(null)}
              className="ml-3 font-medium underline"
            >
              Close
            </button>
          </div>
        )}

        {outline && (
          <>
          <div className="mt-6 rounded-lg border border-zinc-200 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-100 px-4 py-3">
              <h2 className="text-sm font-medium text-zinc-800">
                {outline.indexTitle}
                <span className="ml-2 font-normal text-zinc-500">
                  {outline.nodes.length} {outline.sectionName.toLowerCase()}
                  {outline.nodes.length === 1 ? "" : "s"}
                </span>
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={handleSaveAllBookCommentaries}
                  disabled={
                    batchSaving ||
                    !bookCommentaryItems.some(
                      (item) => item.drafts && item.status !== "saved",
                    )
                  }
                  className="rounded-lg bg-sefaria-mid px-4 py-2 text-sm font-medium text-white hover:bg-sefaria disabled:opacity-50"
                >
                  {batchSaving ? (
                    <span className="flex items-center gap-2">
                      <Spinner /> Saving…
                    </span>
                  ) : (
                    "Save all"
                  )}
                </button>
                <button
                  onClick={requestTranslateAllBook}
                  disabled={batchBusy || outline.nodes.length === 0}
                  className="rounded-lg bg-sefaria px-4 py-2 text-sm font-medium text-white hover:bg-sefaria-hover disabled:opacity-50"
                >
                  {batchBusy ? (
                    <span className="flex items-center gap-2">
                      <Spinner /> Batch…
                    </span>
                  ) : (
                    "Translate all"
                  )}
                </button>
              </div>
            </div>
            {batchScope === "book" && (
              <div className="px-4 pb-2">
                <BatchPanel
                  state={batchState}
                  onCancel={cancelActiveBatch}
                  onImport={handleBookBatchImport}
                  onDismiss={dismissBatch}
                  importLabel="Import & save all"
                />
              </div>
            )}
            <ul className="max-h-[70vh] overflow-y-auto p-2">
              {outline.nodes.map((node) => {
                const expanded = expandedRefs.has(node.ref);
                const count = childCountFor(node);
                const savedCount = countBookSavedForNode(node.ref);
                return (
                  <li key={node.ref} className="rounded">
                    <div className="flex items-center gap-2 px-2 py-1.5 hover:bg-sefaria-light">
                      <button
                        onClick={() => toggleExpandNode(node)}
                        className="w-6 shrink-0 text-zinc-400 hover:text-zinc-700"
                        aria-label={expanded ? "Collapse" : "Expand"}
                      >
                        {expanded ? "▾" : "▸"}
                      </button>
                      <span className="flex min-w-0 flex-1 items-center gap-2 text-sm text-zinc-800">
                        <span className="truncate">
                          {node.label}
                          {count != null && (
                            <span className="ml-2 text-xs text-zinc-400">
                              {count} segments
                            </span>
                          )}
                          {savedCount > 0 && (
                            <span className="ml-2 text-xs font-medium text-sefaria">
                              {savedCount} saved draft{savedCount === 1 ? "" : "s"}
                            </span>
                          )}
                        </span>
                        <SefariaRefLink reference={node.ref} />
                      </span>
                      <button
                        onClick={() => translateSectionFromTree(node.ref)}
                        className="rounded bg-sefaria px-2 py-1 text-xs font-medium text-white hover:bg-sefaria-hover"
                      >
                        Translate section
                      </button>
                    </div>
                    {expanded && count != null && count > 0 && (
                      <ul className="mb-2 ml-8 space-y-0.5">
                        {Array.from({ length: count }, (_, i) => {
                          const ref = leafRef(node.ref, i + 1);
                          const savedDraft = findVersionSegmentClient(
                            bookLocalSegments,
                            ref,
                          );
                          return (
                            <li
                              key={ref}
                              className="flex items-center justify-between rounded px-2 py-1 hover:bg-sefaria-light"
                            >
                              <span className="flex min-w-0 flex-1 items-center gap-2 text-sm text-zinc-600">
                                <span className="truncate">{ref}</span>
                                <SefariaRefLink reference={ref} />
                                {savedDraft !== undefined && hasContent(savedDraft) && (
                                  <span className="shrink-0 rounded bg-sefaria-light px-1.5 py-0.5 text-[11px] font-medium text-sefaria">
                                    saved draft
                                  </span>
                                )}
                              </span>
                              <button
                                onClick={() => translateLeafFromTree(ref)}
                                className="rounded bg-sefaria px-2 py-1 text-xs font-medium text-white hover:bg-sefaria-hover"
                              >
                                Translate
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {expanded && count == null && (
                      <p className="mb-2 ml-8 text-xs text-zinc-400">
                        No segment count for this section.
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>

          {bookCommentaryItems.length > 0 && (
            <section aria-label="Loaded commentaries" className="mt-6 space-y-4">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div>
                  <h3 className="text-base font-medium text-zinc-800">
                    Sefaria commentaries
                  </h3>
                  <p className="text-xs text-zinc-500">
                    {bookCommentaryItems.length} commentar
                    {bookCommentaryItems.length === 1 ? "y" : "ies"} loaded for{" "}
                    {outline.indexTitle}. Each saves to its own Index Version file;
                    Translate all includes loaded commentary items alongside
                    fragment items.
                  </p>
                </div>
              </div>
              <div className="space-y-4">
                {bookCommentaryItems.map((item) => (
                  <StudioItemCard
                    key={studioItemKey(item)}
                    item={item}
                    targetLanguage={targetLanguage}
                    targetLanguageName={TARGET_LANGUAGE_NAMES[targetLanguage]}
                    busy={batchBusy}
                    onTranslate={translateBookCommentary}
                    onSave={saveBookCommentary}
                    onDraftChange={updateBookCommentaryDraft}
                  />
                ))}
              </div>
            </section>
          )}
          </>
        )}
        </>
        )}
      </div>

      <TranslateAllModal
        open={translateAllPrompt !== null}
        scopeLabel={
          translateAllPrompt?.scope === "single"
            ? "Segment"
            : translateAllPrompt?.scope === "chapter"
              ? "Chapter"
              : "Book"
        }
        existingCount={translateAllPrompt?.existingCount ?? 0}
        remainingCount={translateAllPrompt?.remainingCount ?? null}
        onChoose={handleTranslateAllChoice}
        onCancel={() => setTranslateAllPrompt(null)}
      />

      <footer className="mt-auto bg-sefaria px-6 py-4">
        <div className="mx-auto flex w-full max-w-7xl items-center justify-between gap-4">
          <p className="text-xs text-white/70">
            Independent project. Not affiliated with or developed by Sefaria.
          </p>
          <PoweredBySefaria variant="white" lazy />
        </div>
      </footer>
    </div>
  );
}
