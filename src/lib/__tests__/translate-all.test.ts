import { describe, expect, it } from "vitest";
import {
  pendingTranslateAllItems,
  summarizeTranslateAll,
  type TranslateAllCandidate,
} from "../translate-all";

function candidate(
  overrides: Partial<TranslateAllCandidate> = {},
): TranslateAllCandidate {
  return {
    hasTargetTranslation: false,
    drafts: null,
    ...overrides,
  };
}

describe("translate-all helpers", () => {
  it("counts existing drafts, remaining gaps and skips target translations", () => {
    const items = [
      candidate(),
      candidate({ drafts: ["draft"] }),
      candidate({ hasTargetTranslation: true }),
      candidate({ drafts: ["saved"], hasTargetTranslation: true }),
    ];
    expect(summarizeTranslateAll(items)).toEqual({
      existingDrafts: 1,
      remaining: 1,
      translatable: 2,
    });
  });

  it("selects every translatable item when re-translating", () => {
    const items = [
      candidate(),
      candidate({ drafts: ["draft"] }),
      candidate({ hasTargetTranslation: true }),
    ];
    expect(pendingTranslateAllItems(items, "retranslate")).toEqual([
      items[0],
      items[1],
    ]);
  });

  it("keeps existing drafts and only selects gaps when keeping", () => {
    const items = [
      candidate(),
      candidate({ drafts: ["draft"] }),
      candidate({ hasTargetTranslation: true }),
    ];
    expect(pendingTranslateAllItems(items, "keep-existing")).toEqual([items[0]]);
  });

  it("returns no items when everything already has a target translation", () => {
    const items = [candidate({ hasTargetTranslation: true })];
    expect(summarizeTranslateAll(items)).toEqual({
      existingDrafts: 0,
      remaining: 0,
      translatable: 0,
    });
    expect(pendingTranslateAllItems(items, "retranslate")).toEqual([]);
  });
});
