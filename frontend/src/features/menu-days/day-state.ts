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

// ── Lock countdown (server time, never the browser's own clock) ───────────────────────────────────────

/**
 * How far the server's clock is ahead of this browser's: the response's `now` minus the moment the browser
 * received it. Add it to `Date.now()` to read the server's time without asking the server again.
 * null when either reading is missing or invalid.
 */
export function serverClockOffset(serverNow: string | null | undefined, receivedAtMs: number): number | null {
  const server = serverNow ? Date.parse(serverNow) : Number.NaN;
  if (!Number.isFinite(server) || !Number.isFinite(receivedAtMs) || receivedAtMs <= 0) return null;
  return server - receivedAtMs;
}

/** Countdowns are shown only in the last 6 hours before a lock; further ahead the lock time itself says more. */
export const COUNTDOWN_WINDOW_MS = 6 * 60 * 60_000;

/** Remaining time in words, rounded UP so "closes in 1 minute" is never shown after it has closed. */
export function formatRemaining(ms: number): string {
  const s = Math.max(1, Math.ceil(ms / 1000));
  if (s < 60) return s === 1 ? "1 second" : `${s} seconds`;
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return minutes === 1 ? "1 minute" : `${minutes} minutes`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? (h === 1 ? "1 hour" : `${h} hours`) : `${h} h ${m} min`;
}

export type LockState =
  /** No countdown applies: no service time, not OPEN, or the timing could not be read. */
  | { kind: "none" }
  /** OPEN, and the lock is beyond the countdown window or the server clock is unknown: show the lock time. */
  | { kind: "later" }
  | { kind: "counting"; remainingMs: number; text: string }
  /** The server said OPEN, but its lock instant has now passed: treat the meal as locked (the server would refuse). */
  | { kind: "locked" };

/**
 * Where a meal stands against the 30-minute lock at server time `serverNowMs` (null = unknown). Uses the
 * server's own `locksAt` and its rule: at the lock instant exactly, the meal is already locked.
 */
export function lockState(meal: Pick<MenuDayMealView, "service">, serverNowMs: number | null): LockState {
  const s = meal.service;
  if (!s || s.phase !== "OPEN") return { kind: "none" };
  const locksAt = Date.parse(s.locksAt);
  if (!Number.isFinite(locksAt)) return { kind: "none" };
  if (serverNowMs === null || !Number.isFinite(serverNowMs)) return { kind: "later" };
  const remainingMs = locksAt - serverNowMs;
  if (remainingMs <= 0) return { kind: "locked" };
  if (remainingMs > COUNTDOWN_WINDOW_MS) return { kind: "later" };
  return { kind: "counting", remainingMs, text: `Edits close in ${formatRemaining(remainingMs)}` };
}

/**
 * The meal as it stands now: once its lock instant has passed on the server's clock, it is no longer editable
 * and is LOCKED, exactly as the server's next read would say. Otherwise the server's view, unchanged.
 */
export function asOfNow<T extends Pick<MenuDayMealView, "service" | "editable">>(meal: T, serverNowMs: number | null): T {
  if (lockState(meal, serverNowMs).kind !== "locked" || !meal.service) return meal;
  return { ...meal, editable: false, service: { ...meal.service, phase: "LOCKED" } };
}

/** Milliseconds until the next OPEN meal locks (server time; locks already passed are skipped), or null when none is due. */
export function nextLockIn(meals: ReadonlyArray<Pick<MenuDayMealView, "service">>, serverNowMs: number | null): number | null {
  if (serverNowMs === null) return null;
  let next: number | null = null;
  for (const meal of meals) {
    if (meal.service?.phase !== "OPEN") continue;
    const locksAt = Date.parse(meal.service.locksAt);
    if (!Number.isFinite(locksAt)) continue;
    const ms = locksAt - serverNowMs;
    if (ms > 0 && (next === null || ms < next)) next = ms;
  }
  return next;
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
