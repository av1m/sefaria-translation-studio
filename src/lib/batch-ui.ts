import type { BatchCounts, BatchJobStatus } from "./batch-types";

export type BatchPhase =
  | "idle"
  | "preparing"
  | "submitting"
  | "polling"
  | "importing"
  | "saving"
  | "ready"
  | "done"
  | "error"
  | "cancelled"
  | "fallback";

export interface BatchUiState {
  phase: BatchPhase;
  jobId?: string;
  provider?: string;
  model?: string;
  status?: BatchJobStatus;
  counts?: BatchCounts;
  total?: number;
  prepared?: number;
  totalSections?: number;
  notice?: string;
  error?: string;
  cancelRequested?: boolean;
  resultsReady?: boolean;
  importedAt?: string;
}

export const BATCH_BUSY_PHASES: BatchPhase[] = [
  "preparing",
  "submitting",
  "polling",
  "importing",
  "saving",
  "ready",
  "fallback",
];

export function isBatchPhaseBusy(phase: BatchPhase): boolean {
  return BATCH_BUSY_PHASES.includes(phase);
}

export function batchStatusLabel(status?: BatchJobStatus): string {
  switch (status) {
    case "submitted":
      return "Submitted";
    case "processing":
      return "Processing";
    case "cancelling":
      return "Cancelling";
    case "completed":
      return "Completed";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    case "expired":
      return "Expired";
    default:
      return "";
  }
}
