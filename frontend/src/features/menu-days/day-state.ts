import { isRealCalendarDate, parseCalendarDate, setOverrideRequestSchema, type MealContentView, type MenuDayMealView, type SetOverrideRequest } from "@aaharvatika/shared";

/**
 * Pure helpers for the menu calendar and day editor. Dates are "YYYY-MM-DD" labels: arithmetic is done in
 * UTC on purpose, so the browser's own time zone can never shift a date. "Today" and every instant come
 * from the server; times are shown in the mess's time zone.
 */

export const isMenuDate = isRealCalendarDate;

export function shiftDate(date: string, days: number): string {
  const parsed = parseCalendarDate(date);
  if (!parsed) throw new RangeError(`Not a real calendar date: ${date}`);
  return new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day + days)).toISOString().slice(0, 10);
}

/** "Thu, 10 Dec 2026". */
export function formatMenuDate(date: string, style: "long" | "short" = "long"): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(style === "long" ? { year: "numeric" } : {}),
  });
}

/** An instant as a 24-hour time in the mess's zone, e.g. "11:30". */
export function formatTimeIn(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleTimeString("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

/** The calendar date of an instant in the mess's zone. */
export function dateIn(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleDateString("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
}

/** "11:30", or "Wed 9 Dec, 23:30" when the instant falls on another date than `date`. */
export function timeOn(iso: string, date: string, timeZone: string): string {
  const time = formatTimeIn(iso, timeZone);
  return dateIn(iso, timeZone) === date ? time : `${formatMenuDate(dateIn(iso, timeZone), "short")}, ${time}`;
}

export type SourceTone = "override" | "template" | "none";

/** Where a meal's menu comes from, in words. */
export function sourceLabel(meal: Pick<MenuDayMealView, "override" | "resolved">): { text: string; tone: SourceTone } {
  if (meal.override?.kind === "NOT_SERVED") return { text: "Not served", tone: "override" };
  if (meal.resolved?.source === "OVERRIDE") return { text: "Changed for this day", tone: "override" };
  if (meal.resolved?.source === "TEMPLATE") return { text: "From template", tone: "template" };
  return { text: "Nothing planned", tone: "none" };
}

/** The meal's place in time, in words. */
export function phaseLabel(meal: Pick<MenuDayMealView, "service">, date: string, timeZone: string): string {
  const s = meal.service;
  if (!s) return "No service time set";
  switch (s.phase) {
    case "OPEN":
      return `Edits close at ${timeOn(s.locksAt, date, timeZone)}`;
    case "LOCKED":
      return `Final since ${timeOn(s.locksAt, date, timeZone)}`;
    case "IN_SERVICE":
      return `In service until ${formatTimeIn(s.endsAt, timeZone)}`;
    case "ENDED":
      return "Service ended";
  }
}

export function versionLabel(current: { version: number; state: "PUBLISHED" | "WITHDRAWN" } | null): string {
  if (!current) return "Not published";
  return current.state === "WITHDRAWN" ? `Withdrawn (version ${current.version})` : `Published · version ${current.version}`;
}

/** Why a meal cannot be changed, or null when it can. */
export function readOnlyReason(meal: Pick<MenuDayMealView, "editable" | "service">, date: string, businessDate: string, timeZone: string): string | null {
  if (meal.editable) return null;
  if (date < businessDate) return "This date has passed. Its menus can no longer be changed.";
  if (meal.service && meal.service.phase !== "OPEN") {
    return `Final since ${timeOn(meal.service.locksAt, date, timeZone)}. Published menus cannot be changed once locked.`;
  }
  return "This date is too far ahead to plan yet.";
}

/** What the person types, as plain strings. */
export interface OverrideDraft {
  note: string;
  items: Array<{ name: string; description: string; note: string }>;
}

export const emptyDraftItem = () => ({ name: "", description: "", note: "" });

/** The editor starts from what the meal serves now (the override, else the template), or one empty item. */
export function draftFrom(content: MealContentView | null): OverrideDraft {
  if (!content || content.items.length === 0) return { note: content?.note ?? "", items: [emptyDraftItem()] };
  return {
    note: content.note ?? "",
    items: content.items.map((i) => ({ name: i.name, description: i.description ?? "", note: i.note ?? "" })),
  };
}

export interface DraftErrors {
  note?: string;
  items?: string;
  item: Record<number, Partial<Record<"name" | "description" | "note", string>>>;
}

/** Checks a draft with the shared contract (the server checks again). */
export function buildOverride(draft: OverrideDraft): { ok: true; body: SetOverrideRequest } | { ok: false; errors: DraftErrors } {
  const parsed = setOverrideRequestSchema.safeParse({ kind: "CONTENT", note: draft.note, items: draft.items });
  if (parsed.success) return { ok: true, body: parsed.data };
  const errors: DraftErrors = { item: {} };
  for (const issue of parsed.error.issues) {
    const [field, index, sub] = issue.path;
    if (field === "note") errors.note ??= issue.message;
    else if (field === "items" && typeof index === "number" && (sub === "name" || sub === "description" || sub === "note")) {
      const slot = (errors.item[index] ??= {});
      slot[sub] ??= issue.message;
    } else if (field === "items") errors.items ??= issue.message;
  }
  return { ok: false, errors };
}

/** Versions a person may copy from: 1 … the latest, newest first. */
export const versionChoices = (latest: number): number[] => Array.from({ length: Math.max(0, latest) }, (_, i) => latest - i);
