import type { PublishedMenuView } from "@aaharvatika/shared";

/**
 * The text of a student's WhatsApp answers (Phase 1). Pure: it formats what the readers in student-info.ts fetched.
 * Plain text, English, short; the whole message stays well below WhatsApp's 4096-character limit.
 *
 * What it shows is deliberately small. DUES gives the amount owed (or credit) and the last payment, never ledger
 * entries; PLAN gives plan names and dates, never prices or other students' data.
 */

const MAX_LENGTH = 3500;

const dayLabel = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const clock = (iso: string, timeZone: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const span = (startsAt: string, endsAt: string, timeZone: string) => `${clock(startsAt, timeZone)}–${clock(endsAt, timeZone)}`;

/** ₹1,23,456 or ₹1,234.50 (Indian grouping). `paise` is a whole number. */
export function rupees(paise: number): string {
  const whole = paise % 100 === 0;
  return `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
}

const cap = (text: string) => (text.length <= MAX_LENGTH ? text : `${text.slice(0, MAX_LENGTH - 1)}…`);

/** Which meals of the day a closure covers: all of them, or only these. */
function closedMeals(view: PublishedMenuView): "ALL" | ReadonlySet<string> {
  if (!view.closure) return new Set();
  return view.closure.wholeDay ? "ALL" : new Set(view.closure.mealTypeIds);
}

function closureLine(view: PublishedMenuView): string {
  const reason = view.closure?.reason ? `: ${view.closure.reason}` : "";
  return `closed${reason}`;
}

export function menuText(messName: string, view: PublishedMenuView, relative: "today" | "tomorrow"): string {
  const head = `${messName}: ${relative}, ${dayLabel(view.date)}`;
  const closed = closedMeals(view);
  if (closed === "ALL") return cap(`${head}\nThe mess is ${closureLine(view)}.`);
  if (view.meals.length === 0) return cap(`${head}\nThe menu has not been published yet.`);
  const lines = view.meals.map((m) => {
    const state = closed.has(m.mealTypeId) ? " (closed)" : "";
    const dishes = m.items.length > 0 ? m.items.map((i) => i.name).join(", ") : "menu to be announced";
    return `${m.name} ${span(m.service.startsAt, m.service.endsAt, view.timeZone)}${state}\n${dishes}${m.note ? `\n(${m.note})` : ""}`;
  });
  return cap(`${head}\n\n${lines.join("\n\n")}`);
}

export function timingsText(messName: string, view: PublishedMenuView, relative: "today" | "tomorrow"): string {
  const head = `${messName}: meal times ${relative}, ${dayLabel(view.date)}`;
  const closed = closedMeals(view);
  if (closed === "ALL") return cap(`${head}\nThe mess is ${closureLine(view)}.`);
  if (view.meals.length === 0) return cap(`${head}\nTimes are shown once the day's menu is published.`);
  const lines = view.meals.map((m) => `${m.name}: ${span(m.service.startsAt, m.service.endsAt, view.timeZone)}${closed.has(m.mealTypeId) ? " (closed)" : ""}`);
  return cap(`${head}\n${lines.join("\n")}`);
}

export interface DuesFacts {
  /** False when the mess has not set up billing: there is nothing to owe or pay on WhatsApp. */
  billingOn: boolean;
  duePaise: number;
  creditPaise: number;
  lastPayment: { amountPaise: number; receivedOn: string } | null;
}

export function duesText(messName: string, f: DuesFacts): string {
  if (!f.billingOn) return `${messName}: payments are not set up here yet. Please ask at the mess.`;
  const state = f.duePaise > 0 ? `you owe ${rupees(f.duePaise)}.` : f.creditPaise > 0 ? `you have ${rupees(f.creditPaise)} credit. Nothing is due.` : "nothing is due.";
  const last = f.lastPayment ? `Last payment: ${rupees(f.lastPayment.amountPaise)} on ${dayLabel(f.lastPayment.receivedOn)}.` : "No payment has been recorded yet.";
  return `${messName}: ${state}\n${last}\nTo pay or to ask about an amount, please contact the mess.`;
}

export interface PlanFact {
  planName: string;
  status: "UPCOMING" | "ACTIVE";
  startsOn: string;
  endsOn: string | null;
}

export function planText(messName: string, plans: readonly PlanFact[]): string {
  if (plans.length === 0) return `${messName}: you have no meal plan right now. Please ask at the mess.`;
  const lines = plans.map((p) => {
    const from = p.status === "UPCOMING" ? `starts ${dayLabel(p.startsOn)}` : `active since ${dayLabel(p.startsOn)}`;
    return `${p.planName}: ${from}${p.endsOn ? `, until ${dayLabel(p.endsOn)}` : ""}`;
  });
  return cap(`${messName}: your meal plan\n${lines.join("\n")}`);
}

export function helpText(messName: string): string {
  return [
    `${messName}: you can send`,
    "MENU: today's menu (MENU TOMORROW for tomorrow)",
    "TIMINGS: meal times",
    "PASS: your meal pass, during meal time",
    "DUES: what you owe",
    "PLAN: your meal plan",
    "STOP: no more messages",
    "हिंदी/मराठी: मेनू, वेळ, बाकी, प्लान, मदत",
  ].join("\n");
}
