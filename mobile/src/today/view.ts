import type { AttentionItem, CookingStatus, TodayMealView } from "@aaharvatika/shared";

export type Tone = "neutral" | "success" | "warning" | "danger" | "info";

export const PHASE: Record<NonNullable<TodayMealView["service"]>["phase"], { text: string; tone: Tone }> = {
  OPEN: { text: "Menu may change", tone: "warning" },
  LOCKED: { text: "Menu final", tone: "info" },
  IN_SERVICE: { text: "Serving now", tone: "success" },
  ENDED: { text: "Service ended", tone: "neutral" },
};

export const COOKING: Record<CookingStatus, { text: string; tone: Tone }> = {
  NOT_STARTED: { text: "Not started", tone: "neutral" },
  COOKING: { text: "Cooking", tone: "warning" },
  READY: { text: "Ready", tone: "success" },
};

/** Share of expected students who have collected, 0–100 (never above 100; 0 when nobody is expected). */
export function collectionProgress(counts: Pick<TodayMealView["counts"], "expectedStudents" | "collected">): number {
  if (counts.expectedStudents <= 0) return 0;
  return Math.min(100, Math.round((Math.min(counts.collected, counts.expectedStudents) / counts.expectedStudents) * 100));
}

const RANK: Record<AttentionItem["severity"], number> = { danger: 0, warning: 1, info: 2 };
/** Most serious first; the server's order is kept within a severity. */
export const sortAttention = (items: AttentionItem[]): AttentionItem[] =>
  items.map((item, index) => ({ item, index })).sort((a, b) => RANK[a.item.severity] - RANK[b.item.severity] || a.index - b.index).map((x) => x.item);

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
