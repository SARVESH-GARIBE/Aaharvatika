/**
 * The Demo Mode "server": answers the API client from the fictional dataset in memory. It never calls fetch, so
 * nothing done in the demo can reach a real account, database, WhatsApp number or payment. A path that is not listed
 * here is refused (never forwarded). Changes live only in this tab until "Reset demo" or a reload.
 */
import {
  WHATSAPP_MESSAGE_STATUSES,
  type AccountCycleSummary,
  type AnalyticsBucket,
  type AnalyticsTotals,
  type BillingPlanDetail,
  type CurrentUserResponse,
  type MealPhase,
  type PublishedDayView,
  type PublishedMenusResponse,
  type StatementTotals,
  type StudentDetailResponse,
  type TemplateResponse,
  type TodayResponse,
  type WhatsAppMessagesResponse,
  type WhatsAppMessageView,
} from "@aaharvatika/shared";
import { ApiError, type RequestOptions } from "../../lib/api-client";
import { demoRole, MESS_ID, stopDemo } from "./demo-mode";
import {
  addDays,
  at,
  buildDemo,
  dishes,
  id,
  MEALS,
  MESS_NAME,
  OWNER_NAME,
  shiftMonth,
  STAFF_NAMES,
  TIME_ZONE,
  todayIn,
  weekday,
  type DemoItem,
  type DemoMeal,
  type DemoState,
  type DemoStudent,
} from "./demo-data";

let state: DemoState | null = null;
/** Built on first use; idempotent (same data every time, dated from today). */
export function demoState(): DemoState {
  if (!state || state.today !== todayIn()) state = buildDemo();
  return state;
}
export function resetDemo(): void {
  state = null;
}

type Body = Record<string, unknown>;
interface Ctx {
  s: DemoState;
  params: string[];
  query: NonNullable<RequestOptions["query"]>;
  body: Body;
}

const refuse = (status: number, code: string, message: string, details?: unknown) => {
  throw new ApiError(status, code, message, details);
};
const notFound = () => refuse(404, "NOT_FOUND", "Not found") as never;
const found = <T>(value: T | undefined): T => value ?? notFound();
const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : undefined);
const now = () => new Date().toISOString();

// ── Meals and menus ─────────────────────────────────────────────────────────────────────────────
const PUBLISHED_BACK = 3;
const PUBLISHED_AHEAD = 3;
const isPublished = (s: DemoState, date: string) => date >= addDays(s.today, -PUBLISHED_BACK) && date <= addDays(s.today, PUBLISHED_AHEAD);
const service = (date: string, meal: DemoMeal) => {
  const startsAt = at(date, meal.starts);
  const endsAt = at(date, meal.ends);
  const locksAt = new Date(Date.parse(startsAt) - 2 * 3_600_000).toISOString();
  const t = now();
  const phase: MealPhase = t >= endsAt ? "ENDED" : t >= startsAt ? "IN_SERVICE" : t >= locksAt ? "LOCKED" : "OPEN";
  return { phase, startsAt, endsAt, locksAt };
};
const clock = (s: DemoState) => ({ now: now(), businessDate: s.today, timeZone: TIME_ZONE });
const windowOf = (meal: DemoMeal) => ({ id: id(30, MEALS.indexOf(meal) + 1), startsAt: meal.starts, endsAt: meal.ends, effectiveFrom: "2026-01-01", createdAt: "2026-01-01T00:00:00.000Z", createdByName: OWNER_NAME });
const content = (date: string, mi: number) => ({ note: null, items: dishes(date, mi).map(({ name, description, note }) => ({ name, description, note })) });

function publishedDays(s: DemoState, from: string, to: string): PublishedDayView[] {
  const days: PublishedDayView[] = [];
  for (let date = from; date <= to && days.length < 31; date = addDays(date, 1)) {
    days.push({
      date,
      closure: null,
      meals: isPublished(s, date)
        ? MEALS.map((m, mi) => ({ mealTypeId: m.id, name: m.name, key: m.key, version: 1, publishedAt: at(addDays(s.today, -4), "18:00"), note: null, items: dishes(date, mi), service: service(date, m) }))
        : [],
    });
  }
  return days;
}
const published = (s: DemoState, from = s.today, to = addDays(s.today, PUBLISHED_AHEAD)): PublishedMenusResponse => ({ mess: { id: MESS_ID, name: MESS_NAME }, ...clock(s), days: publishedDays(s, from, to) });

const templateDetail = (): TemplateResponse => ({
  id: id(21, 1), name: "Standard Week", description: "The demo mess's weekly menu", revision: 1, archived: false, isDefault: true, mealCount: 21,
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  meals: Array.from({ length: 7 }, (_, d) => {
    const date = addDays("2026-01-05", d); // a Monday
    return MEALS.map((m, mi) => ({ weekday: d + 1, mealTypeId: m.id, mealTypeName: m.name, mealTypeArchived: false, ...content(date, mi) }));
  }).flat(),
});

function menuDay(s: DemoState, date: string) {
  return {
    ...clock(s), date, weekday: weekday(date), template: { id: id(21, 1), name: "Standard Week", revision: 1 },
    meals: MEALS.map((m, mi) => ({
      mealTypeId: m.id, name: m.name, key: m.key, sortOrder: mi, service: service(date, m), editable: service(date, m).phase === "OPEN", override: null,
      templateMeal: content(date, mi), resolved: { ...content(date, mi), source: "TEMPLATE" as const },
      current: isPublished(s, date) ? { version: 1, state: "PUBLISHED" as const, publishedAt: at(addDays(s.today, -4), "18:00") } : null,
      pendingChanges: false,
    })),
    archivedOverrides: [],
  };
}

// ── Today / kitchen ─────────────────────────────────────────────────────────────────────────────
const activeStudents = (s: DemoState) => s.students.filter((x) => x.status === "ACTIVE");
const eats = (s: DemoState, student: DemoStudent, mi: number) => s.plans[student.planIndex]!.mealIdx.includes(mi);
const collectedToday = (s: DemoState, mealTypeId: string) => s.collections.filter((c) => c.date === s.today && c.mealTypeId === mealTypeId && !c.void);
const cookingView = (s: DemoState, mealTypeId: string) => {
  const status = s.cooking.get(mealTypeId) ?? "NOT_STARTED";
  return { status, updatedAt: s.cooking.has(mealTypeId) ? now() : null, updatedByName: s.cooking.has(mealTypeId) ? STAFF_NAMES[0]! : null };
};

function todayView(s: DemoState): TodayResponse {
  const reported = s.shortages.filter((x) => x.date === s.today && x.status === "REPORTED").length;
  return {
    mess: { id: MESS_ID, name: MESS_NAME }, ...clock(s), date: s.today, plansInUse: true,
    meals: MEALS.map((m, mi) => {
      const sv = service(s.today, m);
      const scheduled = activeStudents(s).filter((x) => eats(s, x, mi)).length;
      const skipped = s.skips.filter((k) => k.date === s.today && k.mealTypeId === m.id && !k.cancellation).length;
      const collected = collectedToday(s, m.id).length;
      const expected = scheduled - skipped;
      return {
        mealTypeId: m.id, name: m.name, closed: false, closure: null,
        menu: { version: 1, note: null, items: dishes(s.today, mi) }, service: sv,
        counts: { basis: sv.phase === "OPEN" ? "PROVISIONAL" as const : "CUTOFF_PASSED" as const, cutoffAt: sv.locksAt, scheduled, skipped, extraMeals: 0, guests: 0, expectedStudents: expected, expectedTotal: expected, collected, remaining: Math.max(0, expected - collected) },
        items: [], cooking: cookingView(s, m.id),
      };
    }),
    attention: reported
      ? [{ code: "SHORTAGES_REPORTED", severity: "danger", count: reported, title: "Kitchen reported a shortage", detail: "Waiting for you: notify students who have not collected, or dismiss.", path: "shortages" }]
      : [],
  };
}

// ── Billing ─────────────────────────────────────────────────────────────────────────────────────
const balanceOf = (s: DemoState, memberId: string) => s.ledger.filter((e) => e.memberId === memberId).reduce((sum, e) => sum + e.amountPaise, 0);
const accountOf = (s: DemoState, m: DemoStudent) => ({ memberId: m.id, studentName: m.name, memberStatus: m.status, balancePaise: balanceOf(s, m.id) });
const studentById = (s: DemoState, memberId: string) => found(s.students.find((x) => x.id === memberId));

function totalsFor(s: DemoState, memberIds: Set<string>, cycleIdx: number): StatementTotals {
  const earlier = new Set(s.cycles.slice(0, cycleIdx).map((c) => c.id));
  const cycleId = s.cycles[cycleIdx]!.id;
  const t: StatementTotals = { openingBalancePaise: 0, feesPaise: 0, mealCreditsPaise: 0, addonChargesPaise: 0, paymentsPaise: 0, refundsPaise: 0, correctionsPaise: 0, closingBalancePaise: 0, entryCount: 0 };
  for (const e of s.ledger) {
    if (!memberIds.has(e.memberId) || !e.postedCycleId) continue;
    if (earlier.has(e.postedCycleId)) t.openingBalancePaise += e.amountPaise;
    if (e.postedCycleId !== cycleId) continue;
    t.entryCount += 1;
    if (e.type === "PLAN_FEE" || e.type === "FEE_PRORATION") t.feesPaise += e.amountPaise;
    else if (e.type === "PAYMENT") t.paymentsPaise += e.amountPaise;
    else if (e.type === "REFUND") t.refundsPaise += e.amountPaise;
    else if (e.type === "ADDON_CHARGE") t.addonChargesPaise += e.amountPaise;
    else if (e.type === "ADJUSTMENT" || e.type === "REVERSAL") t.correctionsPaise += e.amountPaise;
    else t.mealCreditsPaise += e.amountPaise;
  }
  t.closingBalancePaise = t.openingBalancePaise + t.feesPaise + t.mealCreditsPaise + t.addonChargesPaise + t.paymentsPaise + t.refundsPaise + t.correctionsPaise;
  return t;
}
const statementId = (cycleIdx: number, studentIdx: number) => id(22, (cycleIdx + 1) * 100 + studentIdx + 1);
function cycleAccounts(s: DemoState, cycleIdx: number): AccountCycleSummary[] {
  const closed = s.cycles[cycleIdx]!.state === "CLOSED";
  return activeStudents(s).map((m) => ({ memberId: m.id, studentName: m.name, statementId: closed ? statementId(cycleIdx, s.students.indexOf(m)) : null, ...totalsFor(s, new Set([m.id]), cycleIdx) }));
}
const cycleSummary = (s: DemoState, cycleId: string | undefined) => {
  const idx = cycleId ? s.cycles.findIndex((c) => c.id === cycleId) : s.cycles.length - 1;
  const cycle = found(s.cycles[idx]);
  return { cycle, basis: cycle.state === "CLOSED" ? "FROZEN" as const : "LIVE" as const, accounts: cycleAccounts(s, idx), totals: totalsFor(s, new Set(s.students.map((x) => x.id)), idx) };
};

const planDetail = (s: DemoState, planId: string): BillingPlanDetail => {
  const p = found(s.plans.find((x) => x.planId === planId));
  const version = { id: p.versionId, version: 1, pricingMode: "FLAT" as const, pricePaise: p.pricePaise, maxMealPartPaise: p.pricePaise, meals: p.mealIdx.map((mi) => ({ mealTypeId: MEALS[mi]!.id, mealName: MEALS[mi]!.name, ratePaise: p.ratePaise, weekdays: [1, 2, 3, 4, 5, 6, 7] })), createdAt: "2026-01-01T00:00:00.000Z" };
  return { id: p.planId, name: p.name, archivedAt: null, currentVersion: version, currentSubscriptions: s.subscriptions.filter((x) => x.plan.planId === planId).length, versions: [version] };
};
const billingItem = () => {
  const version = { id: id(23, 2), version: 1, unitPricePaise: 6_000, reductionCreditPaise: null, mealTypes: MEALS.map((m) => ({ mealTypeId: m.id, mealName: m.name })), createdAt: "2026-01-01T00:00:00.000Z" };
  return { id: id(23, 1), name: "Guest meal", kind: "MEAL" as const, archivedAt: null, currentVersion: version, versions: [version] };
};

function recordPayment({ s, params, body }: Ctx) {
  const member = studentById(s, params[0]!);
  const amountPaise = Number(body["amountPaise"]);
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) refuse(400, "VALIDATION_ERROR", "Enter an amount");
  const paymentId = id(10, s.payments.length + 1);
  const entryId = id(9, s.ledger.length + 1);
  const created = now();
  const receivedOn = str(body["receivedOn"]) ?? s.today;
  const entry = {
    id: entryId, memberId: member.id, type: "PAYMENT" as const, amountPaise: -amountPaise, postedOn: receivedOn, sourceKey: `demo:${s.ledger.length + 1}`, reversesEntryId: null,
    reversedByEntryId: null, paymentId, refundId: null, reason: null, recordedBy: OWNER_NAME, postedCycleId: s.cycles[2]!.id, serviceDate: null, mealTypeId: null, createdAt: created,
  };
  const payment = { id: paymentId, memberId: member.id, amountPaise, method: (str(body["method"]) ?? "CASH") as "CASH", reference: str(body["reference"]) ?? null, receivedOn, possibleDuplicateOf: null, entryId, reversed: false, reversalEntryId: null, refundedPaise: 0, recordedBy: OWNER_NAME, createdAt: created };
  s.ledger.push(entry);
  s.payments.push(payment);
  return { payment, entry };
}

// ── Students and WhatsApp ───────────────────────────────────────────────────────────────────────
const publicStudent = ({ planIndex: _plan, ...student }: DemoStudent) => student;
const studentDetail = (s: DemoState, studentId: string): StudentDetailResponse => {
  const m = studentById(s, studentId);
  return { ...publicStudent(m), history: [{ action: "enrolled", at: m.enrolledAt, by: OWNER_NAME }] };
};
const messagesView = (s: DemoState, status?: string): WhatsAppMessagesResponse => {
  const summary = Object.fromEntries(WHATSAPP_MESSAGE_STATUSES.map((k) => [k, s.messages.filter((m) => m.status === k).length])) as WhatsAppMessagesResponse["summary"];
  const list = s.messages.filter((m) => !status || (status === "problems" ? m.status === "FAILED" || m.status === "CANCELLED" : m.status === status));
  return { deliveryEnabled: false, summary, messages: [...list].reverse() };
};
/** A SIMULATED message: recorded in the demo's list, never sent to anyone. */
export function simulateMessage(memberId: string, kind: WhatsAppMessageView["kind"], mealName: string | null): void {
  const s = demoState();
  const m = studentById(s, memberId);
  const when = now();
  s.messages.push({ id: id(18, s.messages.length + 1), memberId, studentName: m.name, kind, status: "DELIVERED", date: mealName ? s.today : null, mealName, detail: null, attempts: 1, lastError: null, createdAt: when, sentAt: when, deliveredAt: when, readAt: null, failedAt: null, cancelledAt: null });
}

// ── Meal passes (simulated) ─────────────────────────────────────────────────────────────────────
export function issueDemoPass(memberId: string, mealTypeId: string): string {
  const s = demoState();
  const token = `AHV1.DEMO${String(s.passes.size + 1).padStart(18, "0")}`;
  s.passes.set(token, { memberId, date: s.today, mealTypeId });
  return token;
}
/** The meal being served now, else the next one today, else dinner. */
export const currentMeal = () => MEALS.find((m) => now() < at(todayIn(), m.ends)) ?? MEALS[2]!;
/** A pass for a student who has not collected the current meal: what the kitchen's "simulate a scan" uses. */
export function nextDemoPass(): string | null {
  const s = demoState();
  const meal = currentMeal();
  const mi = MEALS.indexOf(meal);
  const done = new Set(collectedToday(s, meal.id).map((c) => c.memberId));
  const next = activeStudents(s).find((x) => eats(s, x, mi) && !done.has(x.id) && !s.skips.some((k) => k.memberId === x.id && k.mealTypeId === meal.id && !k.cancellation));
  return next ? issueDemoPass(next.id, meal.id) : null;
}
/** Decorative only: finder squares and a pattern from the code. It is NOT a scannable QR code. */
export function fakeQrRows(token: string): string[] {
  const size = 25;
  let h = 7;
  const finder = (x: number, y: number, ox: number, oy: number) => {
    const dx = x - ox;
    const dy = y - oy;
    if (dx < 0 || dy < 0 || dx > 6 || dy > 6) return null;
    return dx === 0 || dy === 0 || dx === 6 || dy === 6 || (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4);
  };
  return Array.from({ length: size }, (_, y) =>
    Array.from({ length: size }, (_, x) => {
      h = (h * 31 + token.charCodeAt((x + y * 3) % token.length) + x) % 100_003;
      const fixed = finder(x, y, 0, 0) ?? finder(x, y, size - 7, 0) ?? finder(x, y, 0, size - 7);
      return (fixed ?? h % 2 === 0) ? "1" : "0";
    }).join(""),
  );
}

function collect({ s, body }: Ctx) {
  const pass = s.passes.get(str(body["token"]) ?? "");
  if (!pass || pass.date !== s.today) return refuse(400, "PASS_INVALID", "This pass cannot be used here") as never;
  const m = studentById(s, pass.memberId);
  const meal = found(MEALS.find((x) => x.id === pass.mealTypeId));
  const existing = collectedToday(s, meal.id).find((c) => c.memberId === m.id);
  if (existing) refuse(409, "ALREADY_COLLECTED", "Already collected", { studentName: existing.studentName, collectedAt: existing.collectedAt });
  const collection = { id: id(12, s.collections.length + 1), attempt: 1, memberId: m.id, studentName: m.name, date: s.today, mealTypeId: meal.id, mealName: meal.name, publishedVersion: 1, collectedAt: now(), collectedByName: STAFF_NAMES[0]!, void: null };
  s.collections.push(collection);
  if (m.whatsappConfirmed) simulateMessage(m.id, "COLLECTION_CONFIRMED", meal.name);
  return { status: "COLLECTED", collection: { id: collection.id, studentName: m.name, date: s.today, mealTypeId: meal.id, mealName: meal.name, collectedAt: collection.collectedAt } };
}

/** Skip today's meal for a student (simulated; also used by the student preview). */
export function skipMeal(memberId: string, mealTypeId: string) {
  const s = demoState();
  const m = studentById(s, memberId);
  const meal = found(MEALS.find((x) => x.id === mealTypeId));
  const sv = service(s.today, meal);
  if (sv.phase !== "OPEN") return false;
  if (s.skips.some((k) => k.memberId === memberId && k.mealTypeId === mealTypeId && !k.cancellation)) return true;
  s.skips.push({ id: id(13, s.skips.length + 1), memberId, studentName: m.name, kind: "SKIP", date: s.today, mealTypeId, mealName: meal.name, quantity: 1, itemVersionId: null, itemName: null, unitPricePaise: null, requestedVia: "WHATSAPP_MESSAGE", requestedAt: now(), recordedByName: "Student preview", createdAt: now(), cutoffAt: sv.locksAt, timeliness: "ON_TIME", overrideReason: null, cancellation: null });
  return true;
}
export function cancelSkip(memberId: string, mealTypeId: string) {
  const s = demoState();
  const skip = s.skips.find((k) => k.memberId === memberId && k.mealTypeId === mealTypeId && !k.cancellation);
  if (!skip) return;
  skip.cancellation = { cancelledAt: now(), cancelledByName: "Student preview", reason: null, timeliness: "ON_TIME", overrideReason: null, chargeRetained: false };
}
export const studentBalance = (memberId: string) => balanceOf(demoState(), memberId);

// ── Inventory and attendance ────────────────────────────────────────────────────────────────────
const fmt = (n: number) => String(Math.round(n * 1000) / 1000);
const itemView = (s: DemoState, i: DemoItem) => ({ id: i.id, name: i.name, unit: i.unit, balance: fmt(i.balance), lowStockLevel: fmt(i.low), low: i.balance <= i.low, archived: false, lastMovementAt: s.movements.filter((m) => m.itemId === i.id).at(-1)?.createdAt ?? null });
const movementView = (s: DemoState, m: DemoState["movements"][number]) => {
  const item = found(s.items.find((i) => i.id === m.itemId));
  return { ...m, itemName: item.name, unit: item.unit, quantity: fmt(m.quantity), balanceAfter: fmt(m.balanceAfter), recordedBy: OWNER_NAME };
};
function moveStock({ s, params, body }: Ctx) {
  const item = found(s.items.find((i) => i.id === params[0]));
  const kind = str(body["kind"]) as DemoState["movements"][number]["kind"];
  const amount = Number(kind === "ADJUSTMENT" ? body["countedQuantity"] : body["quantity"]);
  if (!Number.isFinite(amount) || amount < 0) refuse(400, "VALIDATION_ERROR", "Enter a quantity");
  const change = kind === "ADJUSTMENT" ? amount - item.balance : kind === "USAGE" || kind === "WASTAGE" ? -amount : amount;
  if (item.balance + change < 0) refuse(409, "INSUFFICIENT_STOCK", "Not enough stock");
  item.balance += change;
  const movement = { id: id(15, s.movements.length + 1), itemId: item.id, kind, quantity: change, balanceAfter: item.balance, occurredOn: str(body["occurredOn"]) ?? s.today, costPaise: typeof body["costPaise"] === "number" ? body["costPaise"] : null, supplier: str(body["supplier"]) || null, reason: str(body["reason"]) || null, createdAt: now() };
  s.movements.push(movement);
  return { item: itemView(s, item), movement: movementView(s, movement) };
}

// ── Analytics ───────────────────────────────────────────────────────────────────────────────────
function moneyAndCounts(s: DemoState, from: string, to: string): AnalyticsTotals {
  const inRange = (d: string) => d >= from && d <= to;
  const entries = s.ledger.filter((e) => inRange(e.postedOn));
  const sum = (...types: string[]) => entries.filter((e) => types.includes(e.type)).reduce((a, e) => a + e.amountPaise, 0);
  const chargesPaise = sum("PLAN_FEE", "FEE_PRORATION", "ADDON_CHARGE");
  const creditsPaise = -sum("SKIP_CREDIT", "CLOSURE_CREDIT", "REDUCTION_CREDIT");
  const receivedPaise = -sum("PAYMENT");
  const served = s.collections.filter((c) => inRange(c.date) && !c.void);
  return { billedPaise: chargesPaise - creditsPaise, chargesPaise, creditsPaise, adjustmentsPaise: sum("ADJUSTMENT"), receivedPaise, paymentCount: entries.filter((e) => e.type === "PAYMENT").length, refundedPaise: 0, netCashPaise: receivedPaise, mealsServed: served.length, mealsVoided: 0, newStudents: s.students.filter((x) => inRange(x.enrolledAt.slice(0, 10))).length };
}
function analytics({ s, query }: Ctx) {
  const to = str(query["to"]) ?? s.today;
  const from = str(query["from"]) ?? addDays(to, -29);
  const granularity = (str(query["granularity"]) ?? "day") as "day" | "week" | "month";
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  const buckets: AnalyticsBucket[] = [];
  for (let start = from; start <= to && buckets.length < 120; ) {
    const next = granularity === "month" ? `${shiftMonth(start.slice(0, 7), 1)}-01` : addDays(start, granularity === "week" ? 8 - weekday(start) : 1);
    const end = addDays(next, -1) < to ? addDays(next, -1) : to;
    const t = moneyAndCounts(s, start, end);
    const servedByMeal = Object.fromEntries(MEALS.map((m) => [m.id, s.collections.filter((c) => c.mealTypeId === m.id && c.date >= start && c.date <= end).length]));
    buckets.push({ ...t, key: granularity === "month" ? start.slice(0, 7) : start, from: start, to: end, hasData: t.mealsServed > 0 || t.billedPaise !== 0 || t.receivedPaise !== 0, servedByMeal, onPlanAtEnd: s.subscriptions.length, cycleState: s.cycles.find((c) => c.month === start.slice(0, 7))?.state ?? null });
    start = next;
  }
  const balances = activeStudents(s).map((m) => accountOf(s, m));
  return {
    mess: { name: MESS_NAME }, timeZone: TIME_ZONE, businessDate: s.today, range: { from, to, days, granularity },
    previous: { from: addDays(from, -days), to: addDays(from, -1), available: false, partial: false }, historySince: `${s.cycles[0]!.month}-01`,
    totals: moneyAndCounts(s, from, to), previousTotals: null, growth: { billed: null, received: null, mealsServed: null, newStudents: null }, buckets,
    mealTypes: MEALS.map((m) => ({ id: m.id, name: m.name, archived: false, served: s.collections.filter((c) => c.mealTypeId === m.id && c.date >= from && c.date <= to).length, previousServed: null, growthPct: null, creditsPaise: 0, addonPaise: 0 })),
    students: { active: activeStudents(s).length, onPlanNow: s.subscriptions.length },
    accounts: {
      duePaise: balances.reduce((a, b) => a + Math.max(0, b.balancePaise), 0), creditPaise: balances.reduce((a, b) => a + Math.max(0, -b.balancePaise), 0),
      owing: balances.filter((b) => b.balancePaise > 0).length, inCredit: balances.filter((b) => b.balancePaise < 0).length, settled: balances.filter((b) => b.balancePaise === 0).length,
      total: balances.length, topOwing: [...balances].sort((a, b) => b.balancePaise - a.balancePaise).filter((b) => b.balancePaise > 0).slice(0, 5),
    },
  };
}

function monthlyReport({ s, query }: Ctx) {
  const month = str(query["month"]) ?? s.today.slice(0, 7);
  const from = `${month}-01`;
  const to = addDays(`${shiftMonth(month, 1)}-01`, -1);
  const days: { date: string; counts: Record<string, number>; total: number }[] = [];
  for (let d = from; d <= to && d <= s.today; d = addDays(d, 1)) {
    const counts = Object.fromEntries(MEALS.map((m) => [m.id, s.collections.filter((c) => c.date === d && c.mealTypeId === m.id).length]));
    days.push({ date: d, counts, total: Object.values(counts).reduce((a, b) => a + b, 0) });
  }
  const totals = Object.fromEntries(MEALS.map((m) => [m.id, days.reduce((a, d) => a + (d.counts[m.id] ?? 0), 0)]));
  const idx = s.cycles.findIndex((c) => c.month === month);
  const summary = idx >= 0 ? cycleSummary(s, s.cycles[idx]!.id) : null;
  return {
    mess: { name: MESS_NAME }, month, timeZone: TIME_ZONE, businessDate: s.today,
    period: { from, to, state: from > s.today ? "FUTURE" : to < s.today ? "PAST" : "IN_PROGRESS", throughDate: from > s.today ? null : to < s.today ? to : s.today },
    meals: { mealTypes: MEALS.map(({ id: i, name }) => ({ id: i, name })), days, totals, total: Object.values(totals).reduce((a, b) => a + b, 0), voided: 0 },
    billing: summary && { cycleState: summary.cycle.state, basis: summary.basis, totals: summary.totals, duePaise: summary.accounts.reduce((a, x) => a + Math.max(0, x.closingBalancePaise), 0), creditPaise: summary.accounts.reduce((a, x) => a + Math.max(0, -x.closingBalancePaise), 0), studentsOwing: summary.accounts.filter((x) => x.closingBalancePaise > 0).length, accounts: summary.accounts },
  };
}

const notificationList = (s: DemoState, kitchen: boolean) => {
  const items = kitchen
    ? s.notifications.filter((n) => n.kind === "menu_published" || n.kind === "shortage_reported").map((n) => ({ ...n, link: n.kind === "menu_published" ? "/kitchen/menu" : "/kitchen/today" }))
    : s.notifications;
  return { items, unread: items.filter((n) => !n.read).length, nextCursor: null };
};
function markRead({ s, body }: Ctx) {
  const ids = Array.isArray(body["ids"]) ? new Set(body["ids"]) : null;
  s.notifications = s.notifications.map((n) => (!ids || ids.has(n.id) ? { ...n, read: true } : n));
  return { unread: s.notifications.filter((n) => !n.read).length };
}

// ── Routes ──────────────────────────────────────────────────────────────────────────────────────
type Handler = (ctx: Ctx) => unknown;
/** ":" matches one path segment and is passed to the handler. */
const routes: [string, string, Handler][] = [];
const on = (method: string, path: string, handler: Handler) => routes.push([method, path, handler]);
const M = `/messes/${MESS_ID}`;

on("GET", "/auth/me", (): CurrentUserResponse => {
  const role = demoRole()!;
  return {
    user: { id: id(40, role === "MESSWALA" ? 1 : 2), email: "demo@demo.invalid", name: role === "MESSWALA" ? OWNER_NAME : `${STAFF_NAMES[0]} (demo)` },
    language: "en",
    memberships: [{ messId: MESS_ID, messName: MESS_NAME, messStatus: "ACTIVE", role }],
  };
});
on("POST", "/auth/logout", () => stopDemo());
on("GET", "/auth/demo", () => ({ enabled: false }));
on("GET", "/auth/profile", () => (demoRole() === "MESSWALA" ? { name: OWNER_NAME, email: "demo@demo.invalid", phone: null, createdAt: "2026-01-01T00:00:00.000Z" } : refuse(403, "FORBIDDEN", "Messwala only")));
on("GET", "/public/menus/:", ({ s, params }) => {
  if (params[0] !== "demo-menu-link") return notFound();
  const all = published(s);
  return { ...all, mess: { name: MESS_NAME }, range: { from: s.today, to: addDays(s.today, PUBLISHED_AHEAD), earliest: s.today, latest: addDays(s.today, PUBLISHED_AHEAD) } };
});

// Messwala
on("GET", M, () => ({ id: MESS_ID, name: MESS_NAME, status: "ACTIVE", timeZone: TIME_ZONE, city: "Pune", createdAt: "2026-01-01T00:00:00.000Z" }));
on("GET", `${M}/today`, ({ s }) => todayView(s));
on("GET", `${M}/meal-types`, ({ s }) => ({ ...clock(s), items: MEALS.map((m, i) => ({ id: m.id, name: m.name, defaultKey: m.key, sortOrder: i, archived: false, currentWindow: windowOf(m), upcomingWindows: [] })) }));
on("GET", `${M}/meal-types/:/service-windows`, ({ params }) => ({ mealTypeId: params[0], timeZone: TIME_ZONE, items: [windowOf(found(MEALS.find((m) => m.id === params[0])))] }));
on("GET", `${M}/menu-settings`, () => ({ defaultTemplateId: id(21, 1), updatedAt: null }));
on("GET", `${M}/menu-templates`, () => {
  const { meals: _meals, ...summary } = templateDetail();
  return { defaultTemplateId: id(21, 1), items: [summary] };
});
on("GET", `${M}/menu-templates/:`, ({ params }) => (params[0] === id(21, 1) ? templateDetail() : notFound()));
on("GET", `${M}/menu-days`, ({ s, query }) => {
  const from = str(query["from"]) ?? s.today;
  const to = str(query["to"]) ?? addDays(from, 6);
  const days = [];
  for (let d = from; d <= to && days.length < 62; d = addDays(d, 1)) {
    days.push({ date: d, weekday: weekday(d), meals: MEALS.map((m) => ({ mealTypeId: m.id, phase: service(d, m).phase, locksAt: service(d, m).locksAt, served: true, hasOverride: false, current: isPublished(s, d) ? { version: 1, state: "PUBLISHED" } : null, pendingChanges: false })) });
  }
  return { ...clock(s), template: { id: id(21, 1), name: "Standard Week", revision: 1 }, mealTypes: MEALS.map((m, i) => ({ id: m.id, name: m.name, key: m.key, sortOrder: i })), days };
});
on("GET", `${M}/menu-days/:`, ({ s, params }) => menuDay(s, params[0]!));
on("GET", `${M}/published-menus`, ({ s, query }) => published(s, str(query["from"]), str(query["to"])));
on("GET", `${M}/published-menus/:/meals/:/versions`, ({ s, params }) => ({
  date: params[0], mealTypeId: params[1],
  items: isPublished(s, params[0]!) ? [{ version: 1, previousVersion: null, state: "PUBLISHED", source: "TEMPLATE", publishedAt: at(addDays(s.today, -4), "18:00"), publishedByName: OWNER_NAME, publicationId: id(24, 1), changeNote: null, contentHash: "demo", itemCount: dishes(params[0]!, MEALS.findIndex((m) => m.id === params[1])).length }] : [],
}));
on("GET", `${M}/published-menus/:/meals/:/versions/:`, ({ s, params }) => {
  const mi = MEALS.findIndex((m) => m.id === params[1]);
  const meal = found(MEALS[mi]);
  const items = dishes(params[0]!, mi);
  return { version: 1, previousVersion: null, state: "PUBLISHED", source: "TEMPLATE", publishedAt: at(addDays(s.today, -4), "18:00"), publishedByName: OWNER_NAME, publicationId: id(24, 1), changeNote: null, contentHash: "demo", itemCount: items.length, date: params[0], mealTypeId: meal.id, mealTypeName: meal.name, mealTypeKey: meal.key, note: null, items };
});
const publication = (s: DemoState) => ({ id: id(24, 1), kind: "PUBLISH" as const, from: addDays(s.today, -PUBLISHED_BACK), to: addDays(s.today, PUBLISHED_AHEAD), templateId: id(21, 1), templateName: "Standard Week", closedDays: "skip" as const, changeNote: null, createdCount: 21, unchangedCount: 0, skippedCount: 0, publishedByName: OWNER_NAME, createdAt: at(addDays(s.today, -4), "18:00") });
on("GET", `${M}/menu-publications`, ({ s }) => ({ items: [publication(s)], total: 1, limit: 20, offset: 0 }));
on("GET", `${M}/menu-publications/:`, ({ s }) => ({ ...publication(s), meals: publishedDays(s, publication(s).from, publication(s).to).flatMap((d) => d.meals.map((m) => ({ date: d.date, mealTypeId: m.mealTypeId, mealTypeName: m.name, version: 1, state: "PUBLISHED" }))) }));
on("GET", `${M}/menu-share`, () => ({ enabled: true, token: "demo-menu-link" }));
on("GET", `${M}/join-link`, () => ({ enabled: false, token: null, expiresAt: null, whatsappNumber: null }));
on("GET", `${M}/join-requests`, () => ({ items: [], unverified: 0 }));

on("GET", `${M}/students`, ({ s, query }) => {
  const status = str(query["status"]) ?? "active";
  const q = (str(query["q"]) ?? "").trim().toLowerCase();
  const limit = Number(query["limit"] ?? 25);
  const offset = Number(query["offset"] ?? 0);
  const none = str(query["subscription"]) === "none";
  const list = s.students
    .filter((x) => status === "all" || x.status === status.toUpperCase())
    .filter((x) => !q || x.name.toLowerCase().includes(q) || x.phone.includes(q))
    .filter((x) => !none || (x.status === "ACTIVE" && !s.subscriptions.some((sub) => sub.memberId === x.id)))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { items: list.slice(offset, offset + limit).map(publicStudent), total: list.length, limit, offset, ...(none ? { subscriptionDate: s.today } : {}) };
});
on("GET", `${M}/students/:`, ({ s, params }) => studentDetail(s, params[0]!));
on("GET", `${M}/students/:/whatsapp`, ({ s, params }) => {
  const m = studentById(s, params[0]!);
  return { state: m.status !== "ACTIVE" ? "INACTIVE" : m.whatsappConfirmed ? "CONFIRMED" : "NOT_INVITED", confirmedAt: m.whatsappConfirmedAt, optedOutAt: null, invite: null, consents: m.whatsappConfirmedAt ? [{ kind: "OPT_IN", source: "STUDENT_WHATSAPP", at: m.whatsappConfirmedAt, recordedByName: null }] : [], messages: s.messages.filter((x) => x.memberId === m.id).reverse(), deliveryEnabled: false };
});
on("GET", `${M}/students/:/meal-passes/open`, ({ s, params }) => {
  const m = studentById(s, params[0]!);
  return { timeZone: TIME_ZONE, eligible: m.status === "ACTIVE", meals: m.status !== "ACTIVE" ? [] : MEALS.filter((meal, mi) => eats(s, m, mi) && now() < at(s.today, meal.ends)).map((meal) => ({ date: s.today, mealTypeId: meal.id, mealName: meal.name, startsAt: at(s.today, meal.starts), endsAt: at(s.today, meal.ends), livePass: null, collected: collectedToday(s, meal.id).some((c) => c.memberId === m.id) })) };
});
on("POST", `${M}/students/:/meal-passes`, ({ s, params, body }) => {
  const m = studentById(s, params[0]!);
  const meal = found(MEALS.find((x) => x.id === body["mealTypeId"]));
  const token = issueDemoPass(m.id, meal.id);
  const rows = fakeQrRows(token);
  return { passId: id(25, s.passes.size), token, qr: { size: rows.length, rows }, studentName: m.name, date: s.today, mealTypeId: meal.id, mealName: meal.name, validFrom: at(s.today, meal.starts), validUntil: at(s.today, meal.ends), replaced: 0 };
});
on("GET", `${M}/whatsapp/auto-messages`, ({ s }) => ({ settings: { dailyMenu: false, closures: false, menuChanges: false, feeReminders: false }, students: activeStudents(s).length, reachable: 0 }));
on("GET", `${M}/whatsapp/connection`, () => ({ signup: null, connection: null }));
on("GET", `${M}/whatsapp/chats`, () => ({ items: [] }));
on("GET", `${M}/whatsapp/messages`, ({ s, query }) => messagesView(s, str(query["status"])));
// No number can be linked from the demo: it always shows as not linked.
on("GET", "/whatsapp/owner-link", () => ({ linked: false, phoneMasked: null, linkedAt: null, lastUsedAt: null, deliveryEnabled: false }));
on("GET", `${M}/members`, ({ s }) => [...s.staff, ...s.students.map((x) => ({ id: x.id, name: x.name, email: null, phone: x.phone, role: "STUDENT", createdAt: x.enrolledAt, deactivatedAt: x.deactivatedAt, wrongNumberAt: null, replacesMemberId: null }))]);

on("GET", `${M}/meal-collections`, ({ s, query }) => {
  const date = str(query["date"]) ?? s.today;
  const meal = str(query["mealTypeId"]);
  const items = s.collections.filter((c) => c.date === date && (!meal || c.mealTypeId === meal)).reverse();
  return { date, timeZone: TIME_ZONE, items, totals: { active: items.filter((c) => !c.void).length, voided: items.filter((c) => c.void).length } };
});
on("GET", `${M}/meal-collections/:`, ({ s, params }) => found(s.collections.find((c) => c.id === params[0])));
on("GET", `${M}/shortages`, ({ s, query }) => ({ deliveryEnabled: false, date: str(query["date"]) ?? s.today, timeZone: TIME_ZONE, items: s.shortages.filter((x) => x.date === (str(query["date"]) ?? s.today)) }));
const decide = (status: "AUTHORIZED" | "DISMISSED"): Handler => ({ s, params }) => {
  const shortage = found(s.shortages.find((x) => x.id === params[0]));
  Object.assign(shortage, { status, decidedByName: OWNER_NAME, decidedAt: now() });
  if (status === "AUTHORIZED") {
    const waiting = activeStudents(s).filter((m) => m.whatsappConfirmed && !collectedToday(s, shortage.mealTypeId).some((c) => c.memberId === m.id));
    waiting.forEach((m) => simulateMessage(m.id, "SHORTAGE_NOTICE", shortage.mealName));
    shortage.targetCount = waiting.length;
  }
  return shortage;
};
// The demo keeps no kitchen reports and sends no notifications.
on("GET", `${M}/shortage-reports`, () => ({ items: [] }));
on("GET", `${M}/meal-requests`, () => ({ requests: [], alternatives: [] }));
on("GET", `${M}/announcements`, () => ({ deliveryEnabled: false, items: [] }));
on("GET", `${M}/shortages/:/recipients`, ({ s, params }) => {
  const shortage = found(s.shortages.find((x) => x.id === params[0]));
  const waiting = activeStudents(s).filter((m) => !collectedToday(s, shortage.mealTypeId).some((c) => c.memberId === m.id));
  return { deliveryEnabled: false, waiting: 0, students: waiting.map((m) => ({ memberId: m.id, studentName: m.name, reason: m.whatsappConfirmed ? "DELIVERY_OFF" : "NO_WHATSAPP" })) };
});
on("POST", `${M}/shortages/:/authorize`, decide("AUTHORIZED"));
on("POST", `${M}/shortages/:/dismiss`, decide("DISMISSED"));

on("GET", `${M}/closures`, ({ s }) => ({ timeZone: TIME_ZONE, businessDate: s.today, from: s.today, to: addDays(s.today, 90), closures: [], weeklyOffs: [] }));
on("GET", `${M}/notifications`, ({ s }) => notificationList(s, false));
on("POST", `${M}/notifications/read`, markRead);
on("GET", `${M}/activity`, ({ s, query }) => {
  const category = str(query["category"]);
  const prefix: Record<string, string> = { students: "member.", menus: "menu", meals: "meal", billing: "billing", inventory: "inventory.", mess: "attendance.", whatsapp: "whatsapp.", closures: "closure." };
  return { timeZone: TIME_ZONE, items: s.activity.filter((a) => !category || a.action.startsWith(prefix[category] ?? category)), nextCursor: null };
});
on("GET", `${M}/analytics`, analytics);
on("GET", `${M}/reports/monthly`, monthlyReport);
on("GET", `${M}/assistant`, () => ({ enabled: false }));
on("GET", `${M}/whatsapp-agent`, () => ({ enabled: false, available: false, connected: false, limits: { perSenderPerMinute: 5, perSenderPerDay: 40, perMessPerDay: 300, perMessTokensPerDay: 300_000 }, today: { messages: 0, tokens: 0 } }));

on("GET", `${M}/attendance`, ({ s, query }) => {
  const date = str(query["date"]) ?? s.today;
  return { date, businessDate: s.today, staff: s.staff.slice(1).map((m) => ({ memberId: m.id, name: m.name, active: true, record: s.attendance.find((a) => a.memberId === m.id && a.date === date) ?? null })) };
});
on("GET", `${M}/attendance/month`, ({ s, query }) => {
  const month = str(query["month"]) ?? s.today.slice(0, 7);
  const records = s.attendance.filter((a) => a.date.startsWith(month));
  const count = (memberId: string, status: string) => records.filter((a) => a.memberId === memberId && a.status === status).length;
  return { month, records, summary: s.staff.slice(1).map((m) => ({ memberId: m.id, name: m.name, present: count(m.id, "PRESENT"), absent: count(m.id, "ABSENT"), onLeave: count(m.id, "ON_LEAVE") })) };
});
on("POST", `${M}/attendance`, ({ s, body }) => {
  const m = found(s.staff.find((x) => x.id === body["memberId"]));
  const date = str(body["date"]) ?? s.today;
  if (s.attendance.some((a) => a.memberId === m.id && a.date === date)) refuse(409, "ALREADY_MARKED", "Already marked");
  const record = { id: id(16, s.attendance.length + 1), memberId: m.id, name: m.name, date, status: str(body["status"]) as "PRESENT", markedByName: OWNER_NAME, updatedAt: now(), corrected: false };
  s.attendance.push(record);
  return record;
});
on("PUT", `${M}/attendance/records/:`, ({ s, params, body }) => {
  const record = found(s.attendance.find((a) => a.id === params[0]));
  return Object.assign(record, { status: str(body["status"]), corrected: true, updatedAt: now() });
});

on("GET", `${M}/inventory/items`, ({ s }) => ({ businessDate: s.today, timeZone: TIME_ZONE, items: s.items.map((i) => itemView(s, i)), lowCount: s.items.filter((i) => i.balance <= i.low).length }));
on("GET", `${M}/inventory/items/:`, ({ s, params }) => itemView(s, found(s.items.find((i) => i.id === params[0]))));
on("GET", `${M}/inventory/movements`, ({ s, query }) => ({ items: s.movements.filter((m) => !query["itemId"] || m.itemId === query["itemId"]).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 60).map((m) => movementView(s, m)), nextCursor: null }));
on("POST", `${M}/inventory/items/:/movements`, moveStock);
// Fictional expiry reminders to look at; clearing them is switched off in the demo.
on("GET", `${M}/inventory/batches`, ({ s }) => ({
  businessDate: s.today,
  items: ([[9, -1, "EXPIRED"], [8, 3, "EXPIRING"], [10, 20, "LATER"]] as const).map(([index, days, state], i) => {
    const item = s.items[index]!;
    return { id: id(27, i + 1), itemId: item.id, itemName: item.name, unit: item.unit, quantity: fmt(item.balance), inStock: fmt(item.balance), receivedOn: addDays(s.today, -5), expiresOn: addDays(s.today, days), state };
  }),
}));

// Expenses: a few fictional entries to look at; adding and scanning are switched off in the demo.
const demoExpenses = (s: DemoState) =>
  ([["Demo Market Yard", "VEGETABLES", "CASH", 184_000, 1], ["Demo Wholesale Traders", "GROCERY", "UPI", 1_245_000, 4], ["Demo Gas Agency", "GAS_FUEL", "BANK_TRANSFER", 372_000, 6], ["Demo Dairy", "DAIRY", "CREDIT", 96_000, 2]] as const).map(
    ([vendor, category, paymentMethod, totalPaise, ago], i) => ({ id: id(26, i + 1), vendor, spentOn: addDays(s.today, -ago), category, paymentMethod, currency: "INR", totalPaise, taxPaise: 0, notes: null, invoiceNumber: null, gstin: null, hasReceipt: false, voided: false, version: 1, createdAt: at(addDays(s.today, -ago), "11:00") }),
  );
on("GET", `${M}/expenses`, ({ s, query }) => {
  const items = demoExpenses(s).filter((e) => (!query["category"] || e.category === query["category"]) && (!query["vendor"] || e.vendor.toLowerCase().includes(String(query["vendor"]).toLowerCase())) && (!query["from"] || e.spentOn >= String(query["from"])) && (!query["to"] || e.spentOn <= String(query["to"])));
  return { items, totalPaise: items.reduce((a, e) => a + e.totalPaise, 0), foreign: [], truncated: false };
});
on("GET", `${M}/expenses/summary`, ({ s, query }) => {
  const month = str(query["month"]) ?? s.today.slice(0, 7);
  const items = demoExpenses(s).filter((e) => e.spentOn.startsWith(month));
  return { month, totalPaise: items.reduce((a, e) => a + e.totalPaise, 0), count: items.length, byCategory: items.map((e) => ({ category: e.category, totalPaise: e.totalPaise, count: 1 })), foreign: [] };
});
on("GET", `${M}/expenses/:`, ({ s, params }) => ({ ...found(demoExpenses(s).find((e) => e.id === params[0])), receiptId: null, voidReason: null, lines: [], history: [] }));

const B = `${M}/billing`;
// No UPI ID in the demo: a made-up one could belong to a real person.
on("GET", `${B}/upi`, () => ({ accounts: [], payment: null }));
on("GET", `${B}/accounts/:/upi`, ({ s, params }) => ({ messName: MESS_NAME, studentName: studentById(s, params[0]!).name, duePaise: Math.max(0, balanceOf(s, params[0]!)), payment: null }));
on("GET", `${B}/policy`, ({ s }) => {
  const current = { id: id(8, 1), effectiveFrom: `${s.cycles[0]!.month}-01`, skipCreditBps: 5_000, closureCreditBps: 10_000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG", feeTiming: "PREPAID", createdAt: "2026-01-01T00:00:00.000Z", createdByName: OWNER_NAME };
  return { timeZone: TIME_ZONE, businessDate: s.today, current, upcoming: [], history: [current], defaults: { skipCreditBps: 5_000, closureCreditBps: 10_000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG", feeTiming: "PREPAID" } };
});
on("GET", `${B}/plans`, ({ s }) => ({ plans: s.plans.map((p) => planDetail(s, p.planId)) }));
on("GET", `${B}/plans/:`, ({ s, params }) => planDetail(s, params[0]!));
on("GET", `${B}/plans/:/versions/:/breakdown`, ({ s, params, query }) => {
  const plan = planDetail(s, params[0]!);
  const meals = plan.currentVersion.meals.map((m) => ({ mealTypeId: m.mealTypeId, scheduled: 30, ratePaise: m.ratePaise, amountPaise: m.ratePaise * 30 }));
  const mealPartPaise = Math.min(plan.currentVersion.pricePaise, meals.reduce((a, m) => a + m.amountPaise, 0));
  return { planVersionId: plan.currentVersion.id, month: str(query["month"]) ?? s.today.slice(0, 7), pricePaise: plan.currentVersion.pricePaise, scheduledMeals: meals.length * 30, mealPartPaise, fixedPartPaise: plan.currentVersion.pricePaise - mealPartPaise, meals };
});
on("GET", `${B}/items`, () => ({ items: [billingItem()] }));
on("GET", `${B}/subscriptions`, ({ s, query }) => ({ businessDate: s.today, subscriptions: s.subscriptions.filter((x) => (!query["memberId"] || x.memberId === query["memberId"]) && (query["status"] === "all" || x.status === "ACTIVE" || x.status === "UPCOMING")) }));
on("GET", `${B}/accounts`, ({ s, query }) => {
  const status = str(query["status"]) ?? "all";
  const all = s.students.map((m) => accountOf(s, m));
  const accounts = all.filter((a) => status === "all" || (status === "due" ? a.balancePaise > 0 : status === "credit" ? a.balancePaise < 0 : a.balancePaise === 0));
  return { accounts, totals: { duePaise: all.reduce((a, x) => a + Math.max(0, x.balancePaise), 0), creditPaise: all.reduce((a, x) => a + Math.max(0, -x.balancePaise), 0) } };
});
on("GET", `${B}/accounts/:`, ({ s, params }) => {
  const account = accountOf(s, studentById(s, params[0]!));
  return { account, duePaise: Math.max(0, account.balancePaise), creditPaise: Math.max(0, -account.balancePaise), entries: s.ledger.filter((e) => e.memberId === account.memberId).reverse(), payments: s.payments.filter((p) => p.memberId === account.memberId).map((p) => ({ ...p, refundablePaise: p.amountPaise })).reverse(), refunds: [] };
});
on("POST", `${B}/accounts/:/payments/check`, () => ({ matches: [] }));
on("POST", `${B}/accounts/:/payments`, recordPayment);
on("GET", `${B}/payments/today`, ({ s }) => {
  const today = s.payments.filter((p) => p.receivedOn === s.today);
  return { businessDate: s.today, timeZone: TIME_ZONE, payments: { count: today.length, amountPaise: today.reduce((a, p) => a + p.amountPaise, 0) }, refunds: { count: 0, amountPaise: 0 } };
});
on("GET", `${B}/renewals`, ({ s }) => {
  const missing = activeStudents(s).filter((m) => !s.subscriptions.some((x) => x.memberId === m.id));
  return { businessDate: s.today, windowDays: 7, summary: { activeStudents: activeStudents(s).length, activeSubscriptions: s.subscriptions.length, withoutSubscription: missing.length, withoutSubscriptionSample: missing.map((m) => ({ memberId: m.id, studentName: m.name })) }, endingSoon: [], endedRecently: [] };
});
on("GET", `${B}/ledger/recent`, ({ s, query }) => ({ entries: [...s.ledger].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, Number(query["limit"] ?? 10)).map((e) => ({ ...e, studentName: studentById(s, e.memberId).name })) }));
on("GET", `${B}/meal-adjustments`, ({ s, query }) => {
  const from = str(query["from"]) ?? s.today;
  const to = str(query["to"]) ?? s.today;
  return { timeZone: TIME_ZONE, from, to, items: s.skips.filter((k) => k.date >= from && k.date <= to && (!query["memberId"] || k.memberId === query["memberId"])) };
});
on("GET", `${B}/cycles`, ({ s }) => ({ timeZone: TIME_ZONE, businessDate: s.today, cycles: [...s.cycles].reverse(), nextMonthToOpen: shiftMonth(s.today.slice(0, 7), 1) }));
on("GET", `${B}/summary`, ({ s, query }) => cycleSummary(s, str(query["cycle"])));
on("GET", `${B}/cycles/:/reconciliation`, ({ s, params }) => {
  const idx = s.cycles.findIndex((c) => c.id === params[0]);
  const cycle = found(s.cycles[idx]);
  const entries = s.ledger.filter((e) => e.postedCycleId === cycle.id);
  const totals = totalsFor(s, new Set(s.students.map((x) => x.id)), idx);
  const byType = [...new Set(entries.map((e) => e.type))].map((type) => ({ type, count: entries.filter((e) => e.type === type).length, amountPaise: entries.filter((e) => e.type === type).reduce((a, e) => a + e.amountPaise, 0) }));
  return { cycle, uncoveredPolicy: "FLAG", uncoveredCollections: [], openUncoveredCount: 0, byType, lateCorrections: [], pendingEvents: [], balanced: true, openingTotalPaise: totals.openingBalancePaise, postedTotalPaise: totals.closingBalancePaise - totals.openingBalancePaise, closingTotalPaise: totals.closingBalancePaise };
});
on("GET", `${B}/statements/:`, ({ s, params }) => {
  for (let c = 0; c < s.cycles.length; c += 1) {
    const idx = s.students.findIndex((_, i) => statementId(c, i) === params[0]);
    if (idx < 0) continue;
    const m = s.students[idx]!;
    const cycle = s.cycles[c]!;
    return { id: params[0], cycleId: cycle.id, month: cycle.month, memberId: m.id, studentName: m.name, createdAt: cycle.closedAt ?? now(), lines: s.ledger.filter((e) => e.memberId === m.id && e.postedCycleId === cycle.id), ...totalsFor(s, new Set([m.id]), c) };
  }
  return notFound();
});

// Kitchen
on("GET", "/kitchen/published-menus", ({ s }) => published(s));
on("GET", "/kitchen/today", ({ s }) => ({ ...todayView(s), attention: [] }));
on("GET", "/kitchen/meal-requests", ({ s }) => ({ today: s.today, items: [] }));
on("GET", "/kitchen/collections/summary", ({ s }) => ({ ...clock(s), date: s.today, meals: MEALS.map((m) => ({ mealTypeId: m.id, name: m.name, collected: collectedToday(s, m.id).length, closed: false })) }));
on("POST", "/kitchen/collections", collect);
on("POST", "/kitchen/cooking", ({ s, body }) => {
  const meal = found(MEALS.find((m) => m.id === body["mealTypeId"]));
  const status = str(body["status"]) as "COOKING";
  const changed = s.cooking.get(meal.id) !== status;
  s.cooking.set(meal.id, status);
  return { ...cookingView(s, meal.id), mealTypeId: meal.id, date: s.today, changed };
});
on("GET", "/kitchen/shortages", ({ s }) => ({ deliveryEnabled: false, date: s.today, timeZone: TIME_ZONE, items: s.shortages }));
on("POST", "/kitchen/shortages", ({ s, body }) => {
  const meal = found(MEALS.find((m) => m.id === body["mealTypeId"]));
  const shortage = { id: id(17, s.shortages.length + 1), date: s.today, mealTypeId: meal.id, mealName: meal.name, itemNames: Array.isArray(body["itemNames"]) ? (body["itemNames"] as string[]) : [], status: "REPORTED" as const, reportedByName: STAFF_NAMES[0]!, reportedAt: now(), decidedByName: null, decidedAt: null, targetCount: null, notices: null };
  s.shortages.push(shortage);
  return shortage;
});
on("GET", "/kitchen/notifications", ({ s }) => notificationList(s, true));
on("POST", "/kitchen/notifications/read", markRead);
on("GET", "/kitchen/assistant", () => ({ enabled: false }));
on("GET", "/kitchen/attendance", () => {
  const date = new Date().toISOString().slice(0, 10);
  return { date, today: null, month: { month: date.slice(0, 7), present: 0, absent: 0, onLeave: 0, records: [] } };
});

const matchPath = (pattern: string, path: string): string[] | null => {
  const a = pattern.split("/");
  const b = path.split("/");
  if (a.length !== b.length) return null;
  const params: string[] = [];
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] === ":") params.push(decodeURIComponent(b[i]!));
    else if (a[i] !== b[i]) return null;
  }
  return params;
};

export async function demoRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? "GET";
  const role = demoRole();
  // The same split the server enforces: each role reaches only its own routes.
  if ((path.startsWith("/messes") && role !== "MESSWALA") || (path.startsWith("/kitchen") && role !== "KITCHEN_STAFF")) refuse(403, "FORBIDDEN", "Not allowed for this role");
  for (const [m, pattern, handler] of routes) {
    const params = m === method ? matchPath(pattern, path) : null;
    if (!params) continue;
    const result = handler({ s: demoState(), params, query: options.query ?? {}, body: (options.body ?? {}) as Body });
    // A copy, as over the network: the screens must never hold (or change) the demo's own objects.
    return (result === undefined ? undefined : structuredClone(result)) as T;
  }
  return refuse(403, "DEMO_UNAVAILABLE", "This action is switched off in the demo") as never;
}
