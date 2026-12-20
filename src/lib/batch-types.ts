import type { ContextPack } from "./draft-engine";
import type { LlmProvider } from "./llm-providers";

export interface BatchItemInput {
  ref: string;
  /** Index title of the Version file this item's draft belongs to. */
  indexTitle?: string;
  source: string | string[];
  original?: string | string[];
  contextPack?: ContextPack;
  targetLanguage: string;
}

export interface BatchJobItem {
  ref: string;
  indexTitle?: string;
  source: string[];
  original?: string[];
  contextPack: ContextPack;
  targetLanguage: string;
}

export interface BatchRequestMapping {
  customId: string;
  itemIndex: number;
  partIndex: number;
}

export type BatchJobStatus =
  | "submitted"
  | "processing"
  | "cancelling"
  | "completed"
  | "failed"
  | "cancelled"
  | "expired";

export interface BatchCounts {
  total: number;
  completed: number;
  failed: number;
  processing?: number;
  canceled?: number;
  expired?: number;
}

export interface BatchResultEntry {
  customId: string;
  itemIndex: number;
  partIndex: number;
  text?: string;
  error?: string;
}

export interface BatchJob {
  id: string;
  provider: LlmProvider;
  model: string;
  providerBatchId: string;
  status: BatchJobStatus;
  counts: BatchCounts;
  targetLanguage: string;
  indexTitle: string;
  mode: "chapter" | "book";
  items: BatchJobItem[];
  requests: BatchRequestMapping[];
  results?: BatchResultEntry[];
  resultsFetchedAt?: string;
  importedAt?: string;
  cancelRequested?: boolean;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BatchItemResult {
  index: number;
  ref: string;
  indexTitle?: string;
  drafts: string[];
  complete: boolean;
  errors: string[];
}

export interface BatchJobSummary {
  id: string;
  provider: LlmProvider;
  model: string;
  status: BatchJobStatus;
  counts: BatchCounts;
  targetLanguage: string;
  indexTitle: string;
  mode: "chapter" | "book";
  error?: string;
  cancelRequested?: boolean;
  resultsReady: boolean;
  importedAt?: string;
  createdAt: string;
  updatedAt: string;
  itemResults: BatchItemResult[];
}

export const BATCH_FINAL_STATUSES: BatchJobStatus[] = [
  "completed",
  "failed",
  "cancelled",
  "expired",
];

export function isBatchFinalStatus(status: BatchJobStatus): boolean {
  return BATCH_FINAL_STATUSES.includes(status);
}
