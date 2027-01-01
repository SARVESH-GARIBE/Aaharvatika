import { rupees } from "./info-text.js";

/**
 * The text of a messwala's WhatsApp answers (Phase 2A). Pure: it formats what owner-info.ts fetched. Plain text,
 * English, short; each reply stays far below WhatsApp's 4096-character limit.
 *
 * Privacy: a student is named the way the mess names them. Phone numbers are never printed, and a student's account
 * is a total (due or credit), never a list of ledger entries.
 */

const MAX_LENGTH = 3500;
const cap = (text: string) => (text.length <= MAX_LENGTH ? text : `${text.slice(0, MAX_LENGTH - 1)}…`);
const dayLabel = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const monthLabel = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", month: "long", year: "numeric" });
/** A name typed by a person goes into a plain-text message: collapse anything that could break the layout. */
const clean = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 80);

export function ownerHelpText(multipleMesses: boolean): string {
  return [
    "Aaharvatika, you can send",
    "TODAY: meals expected and collected",
    "ATTENDANCE: today's kitchen staff",
    "REVENUE: payments received",
    "DUES: who owes money",
    "STUDENT <name>: find a student",
    "MENU: today's menu (MENU TOMORROW)",
    "STOCK: low inventory",
    "SHORTAGES: shortages waiting for you, then AUTHORIZE <number> or DISMISS <number>",
    "USED <quantity> <item>: record stock used (USED 2 kg rice)",
    ...(multipleMesses ? ["MESS: choose which mess to ask about"] : []),
    "UNLINK: stop answering this number",
    "Nothing is changed until you reply YES with the code I send.",
  ].join("\n");
}

export const linkedText = (messNames: readonly string[]): string =>
  cap(`This number is now linked to your Aaharvatika account${messNames.length > 0 ? ` (${messNames.map(clean).join(", ")})` : ""}.\nSend HELP to see what you can ask. Send UNLINK to disconnect.`);

export const unlinkedText = (): string => "This number is no longer linked. You can link it again from the Aaharvatika dashboard.";

export const noAccessText = (): string => "Your account has no active mess to answer for right now. Please sign in to the Aaharvatika dashboard.";

export function messListText(messNames: readonly string[], selected: number | null): string {
  const lines = messNames.map((n, i) => `${i + 1}. ${clean(n)}${selected === i ? " (selected)" : ""}`);
  return cap(["Your messes:", ...lines, "Send MESS 1 (or the number you want) to choose which mess I answer for."].join("\n"));
}

export const messSetText = (messName: string): string => `Now answering for ${clean(messName)}. This choice is remembered for a few hours.`;

export interface TodayMealFact {
  name: string;
  closed: boolean;
  closureReason: string | null;
  /** Null when the meal has no service time or no published menu today. */
  phase: string | null;
  expectedTotal: number;
  collected: number;
  remaining: number;
  cooking: "NOT_STARTED" | "COOKING" | "READY";
}

const COOKING = { NOT_STARTED: "not started", COOKING: "cooking", READY: "ready" } as const;

export function todayText(messName: string, date: string, meals: readonly TodayMealFact[], attentionCount: number): string {
  const head = `${clean(messName)}: ${dayLabel(date)}`;
  if (meals.length === 0) return `${head}\nNo meals are set up.`;
  const lines = meals.map((m) =>
    m.closed
      ? `${clean(m.name)}: closed${m.closureReason ? ` (${clean(m.closureReason)})` : ""}${m.collected > 0 ? `, ${m.collected} collected` : ""}`
      : `${clean(m.name)}: ${m.collected} of ${m.expectedTotal} collected, ${m.remaining} still to come, kitchen ${COOKING[m.cooking]}`,
  );
  const note = attentionCount > 0 ? `\n${attentionCount} item${attentionCount === 1 ? "" : "s"} need${attentionCount === 1 ? "s" : ""} attention on the dashboard.` : "";
  return cap(`${head}\n${lines.join("\n")}${note}`);
}

export interface AttendanceFact {
  name: string;
  /** Null: not marked yet. */
  status: "PRESENT" | "ABSENT" | "ON_LEAVE" | null;
}

const ATTENDANCE = { PRESENT: "present", ABSENT: "absent", ON_LEAVE: "on leave" } as const;

export function attendanceText(messName: string, date: string, staff: readonly AttendanceFact[]): string {
  const head = `${clean(messName)}: kitchen staff attendance, ${dayLabel(date)}`;
  if (staff.length === 0) return `${head}\nNo kitchen staff are added.`;
  const present = staff.filter((s) => s.status === "PRESENT").length;
  const unmarked = staff.filter((s) => s.status === null).length;
  const lines = staff.map((s) => `${clean(s.name)}: ${s.status ? ATTENDANCE[s.status] : "not marked"}`);
  return cap(`${head}\n${present} of ${staff.length} present${unmarked > 0 ? `, ${unmarked} not marked yet` : ""}\n${lines.join("\n")}`);
}

export interface RevenueFacts {
  billingOn: boolean;
  today: { paymentCount: number; paymentPaise: number; refundCount: number; refundPaise: number };
  month: { month: string; receivedPaise: number; refundedPaise: number; billedPaise: number };
}

export function revenueText(messName: string, f: RevenueFacts): string {
  const head = `${clean(messName)}: payments`;
  if (!f.billingOn) return `${head}\nBilling is not set up yet, so no payments or revenue are recorded.`;
  const today = `Today: ${rupees(f.today.paymentPaise)} received in ${f.today.paymentCount} payment${f.today.paymentCount === 1 ? "" : "s"}${f.today.refundCount > 0 ? `, ${rupees(f.today.refundPaise)} refunded` : ""}`;
  const month = `${monthLabel(f.month.month)} so far: ${rupees(f.month.receivedPaise)} received${f.month.refundedPaise > 0 ? `, ${rupees(f.month.refundedPaise)} refunded` : ""}, ${rupees(f.month.billedPaise)} billed`;
  return cap(`${head}\n${today}\n${month}`);
}

export interface DuesFacts {
  billingOn: boolean;
  duePaise: number;
  owing: number;
  top: ReadonlyArray<{ name: string; duePaise: number }>;
}

export function ownerDuesText(messName: string, f: DuesFacts): string {
  const head = `${clean(messName)}: dues`;
  if (!f.billingOn) return `${head}\nBilling is not set up yet.`;
  if (f.owing === 0) return `${head}\nNobody owes anything right now.`;
  const lines = f.top.map((t) => `${clean(t.name)}: ${rupees(t.duePaise)}`);
  const more = f.owing > f.top.length ? `\nand ${f.owing - f.top.length} more. Open Billing on the dashboard for the full list.` : "";
  return cap(`${head}\n${f.owing} student${f.owing === 1 ? " owes" : "s owe"} ${rupees(f.duePaise)} in total\nLargest:\n${lines.join("\n")}${more}`);
}

export interface StudentFact {
  name: string;
  status: "ACTIVE" | "INACTIVE" | "WRONG_NUMBER";
  whatsappConfirmed: boolean;
  /** Only filled when exactly one student matched and billing is on. Positive = owes, negative = credit. */
  balancePaise: number | null;
}

const STATUS = { ACTIVE: "active", INACTIVE: "deactivated", WRONG_NUMBER: "wrong number" } as const;

export function studentText(messName: string, query: string, matches: readonly StudentFact[], total: number): string {
  const head = `${clean(messName)}: students matching "${clean(query)}"`;
  if (total === 0) return `${head}\nNobody found.`;
  const lines = matches.map((s) => {
    const balance = s.balancePaise === null ? "" : s.balancePaise > 0 ? `, owes ${rupees(s.balancePaise)}` : s.balancePaise < 0 ? `, credit ${rupees(-s.balancePaise)}` : ", nothing due";
    return `${clean(s.name)}: ${STATUS[s.status]}, WhatsApp ${s.whatsappConfirmed ? "on" : "off"}${balance}`;
  });
  const more = total > matches.length ? `\n${total - matches.length} more match. Send a longer name to narrow it down.` : "";
  return cap(`${head}\n${lines.join("\n")}${more}`);
}

export interface StockFact {
  name: string;
  balance: string;
  unit: string;
  lowStockLevel: string | null;
}

export function stockText(messName: string, low: readonly StockFact[], lowCount: number, itemCount: number): string {
  const head = `${clean(messName)}: inventory`;
  if (itemCount === 0) return `${head}\nNo items are tracked yet.`;
  if (lowCount === 0) return `${head}\n${itemCount} item${itemCount === 1 ? "" : "s"} tracked, none is low.`;
  const lines = low.map((i) => `${clean(i.name)}: ${i.balance} ${i.unit}${i.lowStockLevel ? ` (low at ${i.lowStockLevel})` : ""}`);
  const more = lowCount > low.length ? `\nand ${lowCount - low.length} more. Open Inventory on the dashboard.` : "";
  return cap(`${head}\n${lowCount} of ${itemCount} item${itemCount === 1 ? "" : "s"} low:\n${lines.join("\n")}${more}`);
}

// ───────────── Phase 2B: changes that wait for a YES ─────────────

export interface ShortageFact {
  /** The number to use in AUTHORIZE <n> / DISMISS <n>. */
  n: number;
  mealName: string;
  itemNames: readonly string[];
}

export function shortagesText(messName: string, reported: readonly ShortageFact[], decided: number): string {
  const head = `${clean(messName)}: shortages reported today`;
  if (reported.length === 0) return `${head}\nNothing is waiting for your decision${decided > 0 ? ` (${decided} already decided)` : ""}.`;
  const lines = reported.map((s) => `${s.n}. ${clean(s.mealName)}: ${s.itemNames.map(clean).join(", ")}`);
  return cap(`${head}\n${lines.join("\n")}\nSend AUTHORIZE <number> to tell students who have not collected yet, or DISMISS <number> to send nothing. You will be asked to confirm.`);
}

export function askShortageText(messName: string, authorize: boolean, mealName: string, itemNames: readonly string[], code: string): string {
  const what = `${clean(mealName)} (${itemNames.map(clean).join(", ")})`;
  const act = authorize
    ? `send a WhatsApp notice that ${what} has run short to every opted-in student expected for this meal who has not collected yet`
    : `dismiss the shortage report for ${what}. Nothing will be sent to students`;
  return `${clean(messName)}: please confirm. This will ${act}.\nReply YES ${code} to confirm, or NO to cancel. This request expires in 10 minutes.`;
}

export function askUsageText(messName: string, itemName: string, quantity: string, unitLabel: string, balance: string, code: string): string {
  return `${clean(messName)}: please confirm. Record ${quantity} ${unitLabel} of ${clean(itemName)} as used (stock now ${balance} ${unitLabel}).\nReply YES ${code} to confirm, or NO to cancel. This request expires in 10 minutes.`;
}

export const noPendingText = (): string => "Nothing is waiting for your confirmation.";

export interface ActionFacts {
  kind: "SHORTAGE_AUTHORIZE" | "SHORTAGE_DISMISS" | "STOCK_USAGE";
  /** The action's result: DONE, DONE:<n>, or a reason code. */
  result: string;
  messName: string;
  /** STOCK_USAGE: the ingredient, what was recorded and the balance now (when known). */
  item?: { name: string; quantity: string; unitLabel: string; balance: string | null };
}

const REFUSALS: Record<string, string> = {
  CANCELLED: "Cancelled. Nothing was changed.",
  EXPIRED: "That request expired. Nothing was changed. Ask again if you still want it.",
  NOT_ALLOWED: "You can no longer do this for that mess. Nothing was changed.",
  SUPERSEDED: "Replaced by a newer request. Nothing was changed.",
  SHORTAGE_NOT_FOUND: "That shortage is not waiting any more. Nothing was changed.",
  SHORTAGE_ALREADY_DECIDED: "That shortage was already decided. Nothing was changed.",
  MEAL_NOT_PUBLISHED: "That meal has no published menu any more. Nothing was changed.",
  MEAL_CLOSED: "That meal is closed. Nothing was changed.",
  MEAL_OVER: "Collection for that meal is over. Nothing was sent.",
  MESS_NOT_ACTIVE: "This mess is not active. Nothing was changed.",
  ITEM_NOT_FOUND: "No ingredient with that name. Send STOCK to see your ingredients. Nothing was changed.",
  ITEM_AMBIGUOUS: "More than one ingredient has that name. Please use more of the name. Nothing was changed.",
  UNIT_MISMATCH: "That ingredient is counted in a different unit. Use its own unit, or leave the unit out. Nothing was changed.",
  BAD_QUANTITY: "That quantity is not valid for this ingredient. Nothing was changed.",
  INSUFFICIENT_STOCK: "There is less than that in stock. Nothing was changed.",
  INGREDIENT_ARCHIVED: "That ingredient is archived. Nothing was changed.",
  NO_SHORTAGE: "No shortage is waiting for your decision. Send SHORTAGES to see the list. Nothing was changed.",
  FAILED: "That could not be done. Nothing was changed. Please try again from the dashboard.",
};

export function actionResultText(f: ActionFacts): string {
  const mess = clean(f.messName);
  if (f.result === "DONE" || f.result.startsWith("DONE:")) {
    if (f.kind === "SHORTAGE_DISMISS") return `${mess}: dismissed. Nothing was sent to students.`;
    if (f.kind === "SHORTAGE_AUTHORIZE") {
      const n = /^DONE:(\d+)$/.exec(f.result)?.[1];
      return n === undefined ? `${mess}: done. The notice is queued.` : `${mess}: done. The notice is queued for ${n} student${n === "1" ? "" : "s"} who have not collected yet.`;
    }
    const i = f.item;
    return i ? `${mess}: recorded ${i.quantity} ${i.unitLabel} of ${clean(i.name)} used${i.balance ? `. Stock now ${i.balance} ${i.unitLabel}` : ""}.` : `${mess}: recorded.`;
  }
  return `${mess}: ${REFUSALS[f.result] ?? REFUSALS["FAILED"]}`;
}

// ── Kitchen staff (their own attendance only) ──────────────────────────────────────────────────────────

const STAFF_STATUS = { PRESENT: "Present", ABSENT: "Absent", ON_LEAVE: "On leave" } as const;

const REPORT_HELP = "To report a shortage send LOW <item> <quantity unit> (LOW Dal 5 kg), or FOOD <meal> <dish> <quantity unit> for cooked food (FOOD Lunch Paneer curry 20 servings). Add URGENT at the end if needed. Send REPORTS to see yours.";

export const staffReportHelpText = (messName: string): string => cap(`${clean(messName)}: nothing was reported. ${REPORT_HELP}`);

export const staffHelpText = (): string => `Send CHECKIN (or PRESENT) when you arrive and CHECKOUT when you leave. Send ATTENDANCE to see your attendance, or UNLINK to disconnect this number.\n${REPORT_HELP}`;

export const staffLinkedText = (messName: string): string => cap(`This number is now linked to your Aaharvatika staff account (${clean(messName)}).\n${staffHelpText()}`);

export function staffTodayText(messName: string, date: string, status: keyof typeof STAFF_STATUS | null, times?: { in: string | null; out: string | null; timeZone: string }): string {
  const at = (instant: string) => new Date(instant).toLocaleTimeString("en-IN", { timeZone: times?.timeZone ?? "UTC", hour: "2-digit", minute: "2-digit" });
  const clock = times?.in ? `\nIn: ${at(times.in)}${times.out ? `, out: ${at(times.out)}` : ""}` : "";
  return cap(`${clean(messName)} · ${date}\nYour attendance: ${status ? STAFF_STATUS[status] : "not marked"}.${clock}${status && status !== "PRESENT" ? "\nIf this is wrong, ask your messwala to correct it." : ""}`);
}

export const staffMonthText = (messName: string, a: { today: keyof typeof STAFF_STATUS | null; month: { month: string; present: number; absent: number; onLeave: number } }): string =>
  cap(`${clean(messName)} · ${a.month.month}\nPresent ${a.month.present}, absent ${a.month.absent}, on leave ${a.month.onLeave}.\nToday: ${a.today ? STAFF_STATUS[a.today] : "not marked"}.`);

// ── Confirmed changes asked for in free text ───────────────────────────────────────────────────────────

const OPERATION_REFUSALS: Record<string, string> = {
  REQUEST_ALREADY_DECIDED: "That request was already decided or withdrawn.",
  MEAL_CLOSED: "The mess is closed for that meal.",
  REQUEST_MEAL_OVER: "That meal is over.",
  CHANGED_MEANWHILE: "It was changed somewhere else after you asked.",
  EXPENSE_VOIDED: "That expense was already deleted.",
  ALREADY_MARKED: "Attendance was marked meanwhile. Ask again to correct it.",
  ALREADY_VOIDED: "That collection was already cancelled.",
  MEAL_LOCKED: "That meal is locked now.",
  OTHER_DRAFTS: "Other meals that day have unpublished changes. Publish them from the dashboard first.",
  INSUFFICIENT_STOCK: "There is not enough stock.",
  EXPIRED: "The confirmation expired. Ask again.",
  NOT_ALLOWED: "You no longer have access to do that.",
  NOT_FOUND: "It no longer exists.",
  // Students and plans
  MEMBER_EXISTS: "This number already belongs to someone in the mess.",
  MEMBER_INACTIVE: "This number belongs to a deactivated student. Reactivate them instead.",
  MEMBER_ALREADY_ACTIVE: "They are already active.",
  MEMBER_ALREADY_INACTIVE: "They are already deactivated.",
  MEMBER_WRONG_NUMBER: "That record is marked as a wrong number and cannot be used again.",
  PHONE_PREVIOUSLY_WRONG: "This number was marked as wrong before. Add the student from the dashboard.",
  STUDENT_HAS_SUBSCRIPTION: "Their meal plan must end first.",
  STUDENT_NOT_ACTIVE: "This student is not active.",
  SUBSCRIPTION_OVERLAP: "The student already has a plan on some of these days.",
  SUBSCRIPTION_ENDED: "That plan has already ended.",
  SUBSCRIPTION_END_BEFORE_COLLECTION: "The student collected a meal after that day. Choose a later last day.",
  PLAN_ARCHIVED: "That plan is no longer offered.",
  PLAN_UNCHANGED: "The student is already on that plan.",
  PLAN_VERSION_NOT_CURRENT: "The plan's price changed after you asked. Ask again to see the new price.",
  BILLING_NOT_ENABLED: "Billing is not set up for that date. Set it up on the dashboard (Billing policy).",
  NO_OPEN_CYCLE: "The billing month is not open. Open it on the dashboard first.",
  CYCLE_NOT_OPEN: "The billing month is not open. Open it on the dashboard first.",
  CYCLE_CLOSED: "That billing month is closed.",
  DATE_TOO_EARLY: "That date is too early.",
  DATE_TOO_LATE: "That date is too late.",
  OVERRIDE_REASON_REQUIRED: "The cut-off for that meal has passed. A late skip needs a reason: record it on the dashboard (Adjustments).",
  ALREADY_SKIPPED: "That meal is already skipped or changed.",
  NOT_SCHEDULED: "The student's plan does not include that meal on that day.",
  // Guests
  GUEST_ALREADY_COLLECTED: "That guest was already served.",
  GUEST_CANCELLED: "That guest entry was cancelled.",
  GUEST_HAS_PAYMENTS: "That guest has paid. Cancel the payment on the dashboard first.",
  GUEST_NOT_SERVICE_DATE: "A guest can be marked as served only on the day of the meal.",
  GUEST_OVERPAYMENT: "That is more than the guest still owes.",
  GUEST_PRICE_MISSING: "There is no guest price for that meal yet.",
  // Menus and closures
  PREVIEW_STALE: "Something changed after you asked. Ask again to see it as it is now.",
  SERVICE_WINDOW_MISSING: "That meal has no timing yet.",
  MEAL_TYPE_EXISTS: "A meal with that name already exists.",
  MEAL_TYPE_LIMIT: "The mess has the most meals allowed.",
  MEAL_TYPE_ARCHIVED: "That meal is no longer served.",
  CLOSURE_CONFLICT: "That day or meal is already closed.",
  CLOSURE_TOO_LATE: "That meal's menu locked meanwhile. Ask again to close it as an emergency.",
  CLOSURE_ALREADY_LIFTED: "It was already reopened.",
  WEEKLY_OFF_CONFLICT: "That weekday is already a weekly off.",
  WEEKLY_OFF_ENDED: "That weekly off already has an end.",
  WEEKLY_OFF_START_TOO_EARLY: "A weekly off can start tomorrow at the earliest.",
  // Stock
  INGREDIENT_NAME_TAKEN: "An item with that name already exists.",
  INGREDIENT_ARCHIVED: "That item is archived.",
  STOCK_COUNT_UNCHANGED: "The count matches the stock, so there is nothing to correct.",
  // Messages
  NO_RECIPIENTS: "Nobody would receive it any more.",
  ALREADY_SENT: "The same message was sent a few minutes ago.",
  POSSIBLE_DUPLICATE: "The same expense is already saved.",
  RECEIPT_ALREADY_USED: "That photo is already saved with an expense.",
  MENU_BUSY: "Another change was being saved. Ask again in a minute.",
  BILLING_BUSY: "Another change was being saved. Ask again in a minute.",
  WHATSAPP_BUSY: "Another change was being saved. Ask again in a minute.",
};

/** Says "Done" only for DONE: every other result states what did not happen. */
export function operationResultText(messName: string, result: string, summary: string): string {
  const mess = clean(messName);
  if (result === "DONE") return cap(`${mess}: done.\n${summary}`);
  const count = /^DONE:(\d+)$/.exec(result)?.[1];
  // Messages are queued, not delivered yet, so that is what is said.
  if (count !== undefined) return cap(`${mess}: done (${count} ${/^(?:send|notify)/i.test(summary) ? "queued on WhatsApp" : "changed"}).\n${summary}`);
  if (result === "ADDED_WITHOUT_PLAN") return cap(`${mess}: the student was ADDED, but the plan was NOT started. Give them a plan from the dashboard, or say "put <name> on <plan>".\n(${summary})`);
  if (result === "CANCELLED") return `${mess}: cancelled. Nothing was changed.`;
  if (result === "SUPERSEDED") return `${mess}: that request was replaced. Nothing was changed.`;
  if (result === "SAVED_NOT_PUBLISHED") return cap(`${mess}: the menu was saved as a draft but NOT published. Please publish it from the dashboard.`);
  // An unexpected error can come after a first step was saved, so this must not claim that nothing changed.
  if (result === "FAILED") return cap(`${mess}: this could not be completed because of a technical problem. Check it on the dashboard before you try again.\n(${summary})`);
  return cap(`${mess}: not done. ${OPERATION_REFUSALS[result] ?? "That could not be done."} Nothing was changed.\n(${summary})`);
}
