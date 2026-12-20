import {
  EXPENSE_CATEGORIES,
  EXPENSE_CATEGORY_LABELS,
  EXPENSE_PAYMENT_LABELS,
  EXPENSE_PAYMENT_METHODS,
  PAYMENT_METHODS,
  PERMISSIONS,
  STOCK_UNIT_LABELS,
  createExpenseSchema,
  parseQuantity,
  recordPaymentRequestSchema,
  recordStockMovementSchema,
  serviceWindowRequestSchema,
  setMessCityRequestSchema,
  setOverrideRequestSchema,
  updateExpenseSchema,
  type ExpenseDetailView,
  type Permission,
  type StockUnit,
  updateShortageReportSchema,
  createClosureRequestSchema,
  decideMealRequestSchema,
} from "@aaharvatika/shared";
import { z } from "zod";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import { createAnalyticsService } from "../analytics/analytics.service.js";
import { createAttendanceService } from "../attendance/attendance.service.js";
import { recordAudit } from "../audit/audit.service.js";
import { readMessToday, type BillingOptions } from "../billing/billing-tx.js";
import { createLedgerService } from "../billing/ledger.service.js";
import { createClosureService } from "../closures/closure.service.js";
import { createExpenseService } from "../expenses/expense.service.js";
import { createInventoryService } from "../inventory/inventory.service.js";
import { createMealsService } from "../meals/meals.service.js";
import { createMealTypeService } from "../menus/meal-type.service.js";
import { createMenuDayService } from "../menus/menu-day.service.js";
import { createPublicationService } from "../menus/publication.service.js";
import { addDays } from "../menus/domain/calendar.js";
import { readClock } from "../menus/menu-tx.js";
import { createMessService } from "../mess/mess.service.js";
import { createShortageReportService, reportLine } from "../shortage-reports/shortage-report.service.js";
import { newInviteCode } from "../whatsapp/domain.js";
import { rupees } from "../whatsapp/info-text.js";
import { createMealRequestService } from "../meal-requests/meal-request.service.js";
import { WHATSAPP_OWNER_ACTION_TTL_MINUTES, type OwnerAccess, type OwnerOperationKind } from "../whatsapp/owner-info.js";
import type { AgentTool, ToolCaller } from "./tool-gate.js";

/**
 * The messwala's assistant tools (Phase 3.3). No second business layer: every read and write goes through the same
 * service the dashboard route uses, with the tenant built from the live membership.
 *
 * A read returns server-written text. A write NEVER writes: it resolves the target, stores one pending action and asks
 * for `YES <code>`. The confirmed action runs from the keyword path (owner.service.ts), which calls `execute` here.
 * The model supplies words and numbers only; it never supplies an id, a mess or a confirmation code.
 */

/** Said to the owner instead of preparing a change (unknown or ambiguous target, impossible value). */
class Ask extends Error {}

type Params = Record<string, string>;
interface Prepared {
  params: Params;
  /** What will happen, in the server's words. Shown when asking and when reporting the result. */
  summary: string;
}

const MAX_LINES = 12;
const clean = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 80);
const dateLabel = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const monthLabel = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", month: "long", year: "numeric" });
const lastDay = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
const list = (lines: readonly string[], empty: string) =>
  lines.length === 0 ? empty : lines.length > MAX_LINES ? [...lines.slice(0, MAX_LINES), `…and ${lines.length - MAX_LINES} more on the dashboard.`].join("\n") : lines.join("\n");
const toPaise = (amount: number) => Math.round(amount * 100);

/** Exactly one match, or a question. Never picks between two. */
function one<T>(items: readonly T[], nameOf: (item: T) => string, query: string, what: string, describe: (item: T) => string = nameOf): T {
  const q = query.trim().toLowerCase();
  const exact = items.filter((i) => nameOf(i).toLowerCase() === q);
  const hits = exact.length > 0 ? exact : items.filter((i) => nameOf(i).toLowerCase().includes(q));
  if (hits.length === 1) return hits[0]!;
  if (hits.length === 0) throw new Ask(`I found no ${what} called "${clean(query)}".`);
  throw new Ask(`More than one ${what} matches "${clean(query)}":\n${list(hits.map((h) => `• ${clean(describe(h))}`), "")}\nSend it again with the full name (and amount or date if they look alike), or use the dashboard.`);
}

const name = z.string().trim().min(2).max(60);
const amount = z.number().positive().max(10_000_000);
const none = z.strictObject({});
const day = z.enum(["today", "tomorrow"]).default("today");
const past = z.enum(["today", "yesterday"]).default("today");
const monthArgs = z.strictObject({ month_number: z.number().int().min(1).max(12).optional(), year: z.number().int().min(2020).max(2100).optional() });

export function createOwnerOperations(prisma: PrismaClient, options: BillingOptions = {}) {
  const clocked = options.clock ? { clock: options.clock } : {};
  const expenses = createExpenseService(prisma, { ocr: { recognize: () => Promise.reject(new Error("No receipts over chat")) }, ...clocked });
  const ledger = createLedgerService(prisma, options);
  const analytics = createAnalyticsService(prisma, ledger, options);
  const attendance = createAttendanceService(prisma, clocked);
  const inventory = createInventoryService(prisma, clocked);
  const meals = createMealsService(prisma, options);
  const mealTypes = createMealTypeService(prisma, options);
  const menuDays = createMenuDayService(prisma, options);
  const publications = createPublicationService(prisma, options);
  const closures = createClosureService(prisma, options);
  const messes = createMessService(prisma);
  const reports = createShortageReportService(prisma, clocked);
  const requests = createMealRequestService(prisma, options);

  const today = async (messId: string) => (await readMessToday(prisma, messId, options)).businessDate;
  const dateFor = async (messId: string, which: "today" | "tomorrow" | "yesterday") => addDays(await today(messId), which === "today" ? 0 : which === "tomorrow" ? 1 : -1);
  const monthOf = async (messId: string, input: z.infer<typeof monthArgs>) => {
    const now = (await today(messId)).slice(0, 7);
    if (input.month_number === undefined) return now;
    const mm = String(input.month_number).padStart(2, "0");
    // A month with no year is the latest one that has begun.
    const year = input.year ?? Number(now.slice(0, 4)) - (mm > now.slice(5) ? 1 : 0);
    return `${year}-${mm}`;
  };
  // ── Resolving what the owner named (always inside their own mess) ─────────────────────────────────────

  async function people(messId: string, role: "STUDENT" | "KITCHEN_STAFF") {
    const rows = await prisma.messMember.findMany({ where: { messId, role, deactivatedAt: null }, select: { id: true, displayName: true, user: { select: { name: true } } } });
    return rows.map((r) => ({ id: r.id, name: r.displayName ?? r.user.name }));
  }
  const student = async (messId: string, query: string) => one(await people(messId, "STUDENT"), (p) => p.name, query, "student");
  const staffMember = async (messId: string, query: string) => one(await people(messId, "KITCHEN_STAFF"), (p) => p.name, query, "staff member");

  async function expense(access: OwnerAccess, query: string, ofAmount?: number) {
    const from = addDays(await today(access.messId), -92);
    const found = (await expenses.list(access.tenant, { from })).items.filter(
      (e) => !e.voided && (ofAmount === undefined || e.totalPaise === toPaise(ofAmount)),
    );
    const label = (e: (typeof found)[number]) => `${e.vendor} ${rupees(e.totalPaise)} on ${dateLabel(e.spentOn)}`;
    return one(found, (e) => e.vendor, query, "expense in the last three months", label);
  }

  async function mealType(access: OwnerAccess, query: string) {
    return one((await mealTypes.list(access.tenant, { includeArchived: false })).items, (t) => t.name, query, "meal");
  }

  async function item(access: OwnerAccess, query: string) {
    return one((await inventory.list(access.tenant, "exclude")).items, (i) => i.name, query, "stock item");
  }

  // ── Reads ─────────────────────────────────────────────────────────────────────────────────────────────

  async function expenseReport(access: OwnerAccess, period: "today" | "this_month" | "last_month") {
    const now = await today(access.messId);
    const month = period === "last_month" ? addDays(`${now.slice(0, 7)}-01`, -1).slice(0, 7) : now.slice(0, 7);
    const range = period === "today" ? { from: now, to: now } : { from: `${month}-01`, to: lastDay(month) };
    const result = await expenses.list(access.tenant, range);
    const items = result.items.filter((e) => !e.voided);
    const byCategory = new Map<string, number>();
    for (const e of items) byCategory.set(e.category, (byCategory.get(e.category) ?? 0) + e.totalPaise);
    const head = `${clean(access.messName)} · expenses ${period === "today" ? dateLabel(now) : monthLabel(month)}: ${rupees(result.totalPaise)} (${items.length}${result.truncated ? "+" : ""})`;
    if (items.length === 0) return head;
    const categories = [...byCategory].sort((a, b) => b[1] - a[1]).map(([c, total]) => `${EXPENSE_CATEGORY_LABELS[c as keyof typeof EXPENSE_CATEGORY_LABELS]}: ${rupees(total)}`);
    return `${head}\nBy category:\n${categories.join("\n")}\nLatest:\n${list(items.slice(0, 8).map((e) => `${dateLabel(e.spentOn)} · ${clean(e.vendor)} · ${rupees(e.totalPaise)}`), "")}`;
  }

  async function expenseDetail(access: OwnerAccess, query: string, ofAmount?: number) {
    const e = await expenses.get(access.tenant, (await expense(access, query, ofAmount)).id);
    const lines = e.lines.map((l) => `• ${clean(l.name)}${l.quantity ? ` × ${l.quantity}` : ""}: ${rupees(l.amountPaise)}`);
    return [
      `${clean(access.messName)} · ${clean(e.vendor)}`,
      `${rupees(e.totalPaise)} on ${dateLabel(e.spentOn)}, ${EXPENSE_CATEGORY_LABELS[e.category]}, paid: ${EXPENSE_PAYMENT_LABELS[e.paymentMethod]}`,
      ...(e.notes ? [`Note: ${clean(e.notes)}`] : []),
      ...(lines.length ? [list(lines, "")] : []),
    ].join("\n");
  }

  async function monthlyReport(access: OwnerAccess, input: z.infer<typeof monthArgs>) {
    const { messId, tenant } = access;
    const month = await monthOf(messId, input);
    const now = await today(messId);
    const from = `${month}-01`;
    if (from > now) return `${monthLabel(month)} has not started.`;
    const to = lastDay(month) < now ? lastDay(month) : now;
    const out = [`${clean(access.messName)} · ${monthLabel(month)}${to === now ? ` (up to ${dateLabel(now)})` : ""}`];

    const spent = await expenses.summary(tenant, month);
    const { totals } = await analytics.read(tenant, { from, to });
    const methods = await prisma.$queryRaw<{ method: string; n: number; total: bigint }[]>`
      SELECT p.method::text AS method, count(*)::int AS n, sum(p.amount_paise)::bigint AS total
        FROM payments p
       WHERE p.mess_id = ${messId}::uuid AND p.received_on BETWEEN ${from}::date AND ${to}::date
         AND NOT EXISTS (SELECT 1 FROM ledger_entries e
                           JOIN ledger_entries r ON r.mess_id = e.mess_id AND r.reverses_entry_id = e.id
                          WHERE e.mess_id = p.mess_id AND e.payment_id = p.id AND e.entry_type = 'PAYMENT')
       GROUP BY 1 ORDER BY 1`;
    out.push(
      `Received: ${rupees(totals.receivedPaise)}, refunded ${rupees(totals.refundedPaise)}, net cash ${rupees(totals.receivedPaise - totals.refundedPaise)}`,
      `Billed to students: ${rupees(totals.billedPaise)}`,
      methods.length ? `Payments by method: ${methods.map((m) => `${m.method.replace("_", " ")} ${rupees(Number(m.total))} (${m.n})`).join(", ")}` : "Payments: none",
    );
    const due = await ledger.listAccounts(tenant, "due");
    out.push(`Pending dues (as of now): ${rupees(due.totals.duePaise)}`);
    out.push(`Expenses: ${rupees(spent.totalPaise)} (${spent.count})`);

    const staff = (await attendance.month(tenant, month)).summary;
    out.push(staff.length ? `Staff attendance:\n${list(staff.map((s) => `${clean(s.name)}: present ${s.present}, absent ${s.absent}, leave ${s.onLeave}`), "")}` : "Staff attendance: none recorded");
    const stock = await inventory.list(tenant, "exclude");
    out.push(`Inventory (now): ${stock.items.length} items, ${stock.lowCount} low`);
    return out.join("\n");
  }

  async function mealCounts(access: OwnerAccess, which: "today" | "yesterday") {
    const date = await dateFor(access.messId, which);
    const items = (await meals.list(access.tenant, { date })).items.filter((i) => !i.void);
    const byMeal = new Map<string, string[]>();
    for (const i of items) byMeal.set(i.mealName, [...(byMeal.get(i.mealName) ?? []), clean(i.studentName)]);
    const lines = [...byMeal].map(([meal, names]) => `${clean(meal)}: ${names.length} — ${names.slice(0, 15).join(", ")}${names.length > 15 ? "…" : ""}`);
    return `${clean(access.messName)} · meals collected ${dateLabel(date)}: ${items.length}\n${list(lines, "Nothing collected yet.")}`;
  }

  async function studentMeals(access: OwnerAccess, query: string) {
    const s = await student(access.messId, query);
    const now = await today(access.messId);
    const rows = await prisma.mealCollection.findMany({
      where: { messId: access.messId, memberId: s.id, void: { is: null }, date: { gte: new Date(`${now.slice(0, 7)}-01T00:00:00Z`) } },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
      select: { date: true, publishedMeal: { select: { mealTypeName: true } } },
    });
    const days = new Set(rows.map((r) => r.date.toISOString()));
    return `${clean(s.name)} · ${monthLabel(now.slice(0, 7))}: ${rows.length} meals collected on ${days.size} days\n${list(rows.map((r) => `${dateLabel(r.date.toISOString().slice(0, 10))} · ${clean(r.publishedMeal.mealTypeName)}`), "")}`.trim();
  }

  async function studentPayments(access: OwnerAccess, query: string) {
    const s = await student(access.messId, query);
    const account = await ledger.getAccount(access.tenant, s.id);
    const balance = account.duePaise > 0 ? `owes ${rupees(account.duePaise)}` : account.creditPaise > 0 ? `has a credit of ${rupees(account.creditPaise)}` : "has nothing due";
    const lines = account.payments.map((p) => `${dateLabel(p.receivedOn)} · ${rupees(p.amountPaise)} ${p.method.replace("_", " ")}${p.reversed ? " (reversed)" : p.refundedPaise ? ` (refunded ${rupees(p.refundedPaise)})` : ""}`);
    return `${clean(access.messName)} · ${clean(s.name)} ${balance}.\nPayments:\n${list(lines, "None recorded.")}`;
  }

  async function settings(access: OwnerAccess) {
    const [mess, types, calendar] = await Promise.all([messes.getMess(access.tenant), mealTypes.list(access.tenant, { includeArchived: false }), closures.list(access.tenant, {})]);
    const days = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    const timings = types.items.map((t) => {
      const w = t.currentWindow;
      const next = t.upcomingWindows[0];
      return `${clean(t.name)}: ${w ? `${w.startsAt}–${w.endsAt}` : "no timing set"}${next ? ` (from ${dateLabel(next.effectiveFrom)}: ${next.startsAt}–${next.endsAt})` : ""}`;
    });
    const offs = calendar.weeklyOffs.filter((o) => !o.effectiveUntil || o.effectiveUntil >= calendar.businessDate).map((o) => `${days[o.weekday] ?? o.weekday}${o.mealName ? ` ${clean(o.mealName)}` : ""}`);
    const closed = calendar.closures.filter((c) => !c.lifted && c.date >= calendar.businessDate).map((c) => `${dateLabel(c.date)}${c.mealName ? ` ${clean(c.mealName)}` : ""}: ${clean(c.reason)}`);
    return [
      `${clean(mess.name)}${mess.city ? `, ${clean(mess.city)}` : ""} · time zone ${mess.timeZone}`,
      "Meal timings:",
      list(timings, "No meals set up."),
      `Weekly off: ${offs.join(", ") || "none"}`,
      `Upcoming closures: ${closed.slice(0, 5).join("; ") || "none"}`,
    ].join("\n");
  }

  async function stockList(access: OwnerAccess) {
    const { items } = await inventory.list(access.tenant, "exclude");
    return `${clean(access.messName)} · stock\n${list(items.map((i) => `${clean(i.name)}: ${i.balance} ${STOCK_UNIT_LABELS[i.unit as StockUnit]}${i.low ? " (low)" : ""}`), "No stock items yet.")}`;
  }

  async function expiry(access: OwnerAccess) {
    const due = (await inventory.batches(access.tenant)).items.filter((b) => b.state !== "LATER");
    return `${clean(access.messName)} · expiry alerts\n${list(due.map((b) => `${clean(b.itemName)}: ${b.quantity} ${STOCK_UNIT_LABELS[b.unit]} ${b.state === "EXPIRED" ? "EXPIRED" : "expires"} ${dateLabel(b.expiresOn)}`), "Nothing is expired or expiring soon.")}`;
  }

  async function staffHistory(access: OwnerAccess, query: string | undefined, input: z.infer<typeof monthArgs>) {
    const month = await monthOf(access.messId, input);
    const data = await attendance.month(access.tenant, month);
    if (query === undefined) {
      return `${clean(access.messName)} · staff attendance ${monthLabel(month)}\n${list(data.summary.map((s) => `${clean(s.name)}: present ${s.present}, absent ${s.absent}, leave ${s.onLeave}`), "Nothing recorded.")}`;
    }
    const who = await staffMember(access.messId, query);
    const records = data.records.filter((r) => r.memberId === who.id);
    return `${clean(who.name)} · ${monthLabel(month)}\n${list(records.map((r) => `${dateLabel(r.date)}: ${r.status.replace("_", " ").toLowerCase()}`).reverse(), "Nothing recorded.")}`;
  }

  // ── Writes: prepare (now), execute (after YES) ────────────────────────────────────────────────────────

  async function propose(caller: ToolCaller, access: OwnerAccess, kind: OwnerOperationKind, prepared: Prepared): Promise<string> {
    const { now } = await readClock(prisma, "UTC", options);
    const code = newInviteCode().slice(0, 4);
    await prisma.$transaction(async (tx) => {
      // One waiting request per number: a new one replaces it.
      await tx.whatsAppOwnerAction.updateMany({ where: { linkId: caller.linkId, consumedAt: null, cancelledAt: null }, data: { cancelledAt: now, result: "SUPERSEDED", code: null } });
      const action = await tx.whatsAppOwnerAction.create({
        data: {
          linkId: caller.linkId,
          userId: caller.userId,
          messId: access.messId,
          kind,
          params: { ...prepared.params, summary: prepared.summary } as Prisma.InputJsonObject,
          code,
          createdAt: now,
          expiresAt: new Date(now.getTime() + WHATSAPP_OWNER_ACTION_TTL_MINUTES * 60_000),
        },
        select: { id: true },
      });
      await recordAudit(tx, { action: "whatsapp.owner_action_requested", actorUserId: caller.userId, messId: access.messId, targetType: "mess", targetId: access.messId, metadata: { actionId: action.id, kind, refused: null } });
    });
    return `${clean(access.messName)}: please confirm.\n${prepared.summary}\n\nReply YES ${code} within ${WHATSAPP_OWNER_ACTION_TTL_MINUTES} minutes, or NO. Nothing has changed yet.`;
  }

  /** What an existing expense would be saved as, with the given changes. */
  const asUpdate = (e: ExpenseDetailView, changes: Partial<{ totalPaise: number; category: string }>) =>
    updateExpenseSchema.parse({
      vendor: e.vendor,
      spentOn: e.spentOn,
      category: changes.category ?? e.category,
      paymentMethod: e.paymentMethod,
      taxPaise: e.taxPaise,
      totalPaise: changes.totalPaise ?? e.totalPaise,
      notes: e.notes,
      lines: e.lines.map((l) => ({ name: l.name, quantity: l.quantity, unitPricePaise: l.unitPricePaise, amountPaise: l.amountPaise })),
      acknowledgeTotalMismatch: true,
      allowDuplicate: true,
      expectedVersion: e.version,
    });

  const draftsElsewhere = async (access: OwnerAccess, date: string, mealTypeId: string) => {
    const preview = await publications.preview(access.tenant, { from: date, to: date, templateId: null, closedDays: "skip" });
    return { preview, others: preview.days.flatMap((d) => d.meals).filter((m) => m.mealTypeId !== mealTypeId && (m.status === "NEW" || m.status === "CHANGED")) };
  };

  interface Write<S extends z.ZodObject> {
    name: string;
    description: string;
    permission: Permission;
    input: S;
    kind: OwnerOperationKind;
    prepare: (access: OwnerAccess, input: z.infer<S>) => Promise<Prepared>;
  }
  const write = <S extends z.ZodObject>(w: Write<S>): AgentTool => ({
    role: "MESSWALA",
    writes: true,
    permission: w.permission,
    name: w.name,
    description: w.description,
    input: w.input,
    run: (access, input, caller) => answer(async () => propose(caller, access, w.kind, await w.prepare(access, input as z.infer<S>))),
  });

  /** A question the server has for the owner, or a refusal a service gave, is an answer, not a failure to retry. */
  async function answer(work: () => Promise<string>): Promise<string> {
    try {
      return await work();
    } catch (err) {
      if (err instanceof Ask) return err.message;
      if (err instanceof z.ZodError) return `That value is not allowed: ${clean(err.issues[0]?.message ?? "check it")}. Nothing was changed.`;
      if (err instanceof AppError && err.statusCode < 500) return `${clean(err.message)}. Nothing was changed.`;
      throw err;
    }
  }

  const read = <S extends z.ZodObject>(toolName: string, permission: Permission, description: string, input: S, run: (access: OwnerAccess, input: z.infer<S>) => Promise<string>): AgentTool => ({
    role: "MESSWALA",
    permission,
    name: toolName,
    description,
    input,
    run: (access, args) => answer(() => run(access, args as z.infer<S>)),
  });

  const tools: AgentTool[] = [
    read("expense_report", PERMISSIONS.EXPENSES_MANAGE, "Expenses and category totals for today, this month or last month.", z.strictObject({ period: z.enum(["today", "this_month", "last_month"]).default("this_month") }), (a, i) => expenseReport(a, i.period)),
    read("expense_details", PERMISSIONS.EXPENSES_MANAGE, "The details of one expense, found by its shop or description (and amount in rupees if given).", z.strictObject({ name, amount: amount.optional() }), (a, i) => expenseDetail(a, i.name, i.amount)),
    read("monthly_report", PERMISSIONS.BILLING_VIEW, "A month's money received, billed, dues, expenses, staff attendance and stock. month_number is 1-12; omit for the current month.", monthArgs, monthlyReport),
    read("meals_collected", PERMISSIONS.MEALS_VIEW, "How many of each meal were collected today or yesterday, and by which students.", z.strictObject({ day: past }), (a, i) => mealCounts(a, i.day)),
    read("student_meals", PERMISSIONS.MEALS_VIEW, "One student's attendance: the meals they collected this month.", z.strictObject({ name }), (a, i) => studentMeals(a, i.name)),
    read("student_payments", PERMISSIONS.BILLING_VIEW, "One student's payment history and pending amount.", z.strictObject({ name }), (a, i) => studentPayments(a, i.name)),
    read("mess_settings", PERMISSIONS.MENUS_MANAGE, "The mess's name, city, time zone, meal timings, weekly off and closures.", none, settings),
    read("stock_list", PERMISSIONS.INVENTORY_MANAGE, "All stock items and how much of each there is.", none, stockList),
    read("expiry_alerts", PERMISSIONS.INVENTORY_MANAGE, "Stock that has expired or is expiring soon.", none, expiry),
    read("staff_history", PERMISSIONS.ATTENDANCE_MANAGE, "A month of staff attendance, for everyone or one named staff member. month_number 1-12 is optional.", z.strictObject({ name: name.optional(), ...monthArgs.shape }), (a, i) => staffHistory(a, i.name, { month_number: i.month_number, year: i.year })),

    write({
      name: "record_expense",
      description: "Record a new expense the owner paid. amount is in rupees. description is what or where it was, in their words.",
      permission: PERMISSIONS.EXPENSES_MANAGE,
      kind: "EXPENSE_ADD",
      input: z.strictObject({ amount, category: z.enum(EXPENSE_CATEGORIES), description: name.optional(), paid_by: z.enum(EXPENSE_PAYMENT_METHODS).optional() }),
      prepare: async (access, i) => {
        const spentOn = await today(access.messId);
        const vendor = i.description ?? EXPENSE_CATEGORY_LABELS[i.category];
        const params = { vendor, spentOn, category: i.category, paymentMethod: i.paid_by ?? "OTHER", totalPaise: String(toPaise(i.amount)) };
        createExpenseSchema.parse({ ...params, totalPaise: toPaise(i.amount), notes: null });
        const same = await prisma.expense.count({ where: { messId: access.messId, voidedAt: null, spentOn: new Date(`${spentOn}T00:00:00Z`), totalPaise: BigInt(toPaise(i.amount)), vendor: { equals: vendor, mode: "insensitive" } } });
        return {
          params,
          summary: `Record ${rupees(toPaise(i.amount))} as ${EXPENSE_CATEGORY_LABELS[i.category]} ("${clean(vendor)}"), paid: ${EXPENSE_PAYMENT_LABELS[i.paid_by ?? "OTHER"]}, dated ${dateLabel(spentOn)}.${same ? " NOTE: the same expense is already recorded today; this adds another." : ""}`,
        };
      },
    }),
    write({
      name: "change_expense",
      description: "Change the amount or category of a recorded expense, found by its shop or description. amounts are in rupees.",
      permission: PERMISSIONS.EXPENSES_MANAGE,
      kind: "EXPENSE_EDIT",
      input: z.strictObject({ name, current_amount: amount.optional(), new_amount: amount.optional(), new_category: z.enum(EXPENSE_CATEGORIES).optional() }),
      prepare: async (access, i) => {
        if (i.new_amount === undefined && i.new_category === undefined) throw new Ask("What should change: the amount or the category?");
        const e = await expenses.get(access.tenant, (await expense(access, i.name, i.current_amount)).id);
        if (i.new_amount !== undefined && e.lines.length > 0) throw new Ask("That expense has item lines. Change its amount on the dashboard so the items stay correct.");
        const changes = { ...(i.new_amount === undefined ? {} : { totalPaise: toPaise(i.new_amount) }), ...(i.new_category ? { category: i.new_category } : {}) };
        asUpdate(e, changes);
        const what = [
          ...(i.new_amount === undefined ? [] : [`amount ${rupees(e.totalPaise)} → ${rupees(toPaise(i.new_amount))}`]),
          ...(i.new_category ? [`category ${EXPENSE_CATEGORY_LABELS[e.category]} → ${EXPENSE_CATEGORY_LABELS[i.new_category]}`] : []),
        ].join(", ");
        return {
          params: { expenseId: e.id, version: String(e.version), ...(changes.totalPaise === undefined ? {} : { totalPaise: String(changes.totalPaise) }), ...(changes.category ? { category: changes.category } : {}) },
          summary: `Change the expense "${clean(e.vendor)}" of ${dateLabel(e.spentOn)}: ${what}.`,
        };
      },
    }),
    write({
      name: "delete_expense",
      description: "Delete a recorded expense, found by its shop or description (and amount in rupees if given).",
      permission: PERMISSIONS.EXPENSES_MANAGE,
      kind: "EXPENSE_DELETE",
      input: z.strictObject({ name, amount: amount.optional() }),
      prepare: async (access, i) => {
        const e = await expense(access, i.name, i.amount);
        return { params: { expenseId: e.id }, summary: `Delete the expense "${clean(e.vendor)}" ${rupees(e.totalPaise)} of ${dateLabel(e.spentOn)}. It stays in the history as deleted.` };
      },
    }),
    write({
      name: "record_payment",
      description: "Record money a student has already paid to the owner. amount is in rupees. Never guess the method.",
      permission: PERMISSIONS.PAYMENTS_RECORD,
      kind: "PAYMENT_ADD",
      input: z.strictObject({ student: name, amount, method: z.enum(PAYMENT_METHODS).optional() }),
      prepare: async (access, i) => {
        const s = await student(access.messId, i.student);
        if (!i.method) throw new Ask(`How did ${clean(s.name)} pay: cash, UPI, bank transfer or other? Send it again with that.`);
        const receivedOn = await today(access.messId);
        const amountPaise = toPaise(i.amount);
        recordPaymentRequestSchema.parse({ amountPaise, method: i.method, reference: null, receivedOn });
        const account = await ledger.getAccount(access.tenant, s.id);
        const again = await ledger.checkPayment(access.tenant, s.id, { amountPaise, method: i.method, reference: null });
        return {
          params: { memberId: s.id, amountPaise: String(amountPaise), method: i.method, receivedOn },
          summary: `Record a payment of ${rupees(amountPaise)} (${i.method.replace("_", " ")}) received today from ${clean(s.name)}. Pending before this: ${rupees(account.duePaise)}.${again.matches.length ? " NOTE: a similar payment is already recorded." : ""}`,
        };
      },
    }),
    write({
      name: "set_menu",
      description: "Set or add to the menu of one meal today or tomorrow, and publish it. items is a comma-separated list. mode is add to keep the current items.",
      permission: PERMISSIONS.MENUS_MANAGE,
      kind: "MENU_SET",
      input: z.strictObject({ day, meal: name, items: z.string().trim().min(2).max(400), mode: z.enum(["replace", "add"]).default("replace") }),
      prepare: async (access, i) => {
        const date = await dateFor(access.messId, i.day);
        const type = await mealType(access, i.meal);
        const view = (await menuDays.day(access.tenant, date)).meals.find((m) => m.mealTypeId === type.id);
        if (!view?.editable) throw new Ask(`${clean(type.name)} on ${dateLabel(date)} is locked and can no longer change.`);
        if (!view.service) throw new Ask(`${clean(type.name)} has no meal timing yet, so it cannot be published. Set the timing first.`);
        const added = i.items.split(/[,\n+]| and /i).map((x) => x.trim()).filter(Boolean);
        const existing = i.mode === "add" ? (view.resolved?.items.map((x) => x.name) ?? []) : [];
        const names = [...existing, ...added.filter((x) => !existing.some((y) => y.toLowerCase() === x.toLowerCase()))];
        setOverrideRequestSchema.parse({ kind: "CONTENT", note: null, items: names.map((n) => ({ name: n })) });
        if ((await draftsElsewhere(access, date, type.id)).others.length) throw new Ask(`Other meals on ${dateLabel(date)} have unpublished changes. Publish or clear them on the dashboard first, so they are not published by accident.`);
        return {
          params: { date, mealTypeId: type.id, items: JSON.stringify(names) },
          summary: `Publish ${clean(type.name)} for ${dateLabel(date)}: ${names.map(clean).join(", ")}. Students will see it.`,
        };
      },
    }),
    write({
      name: "remove_menu",
      description: "Mark one meal as not served today or tomorrow.",
      permission: PERMISSIONS.MENUS_MANAGE,
      kind: "MENU_REMOVE",
      input: z.strictObject({ day, meal: name }),
      prepare: async (access, i) => {
        const date = await dateFor(access.messId, i.day);
        const type = await mealType(access, i.meal);
        const view = (await menuDays.day(access.tenant, date)).meals.find((m) => m.mealTypeId === type.id);
        if (!view?.editable) throw new Ask(`${clean(type.name)} on ${dateLabel(date)} is locked and can no longer change.`);
        if (view.current?.state === "PUBLISHED") throw new Ask(`${clean(type.name)} for ${dateLabel(date)} is already published. Use a closure or withdraw it from the dashboard.`);
        return { params: { date, mealTypeId: type.id }, summary: `Mark ${clean(type.name)} on ${dateLabel(date)} as not served (before publishing).` };
      },
    }),
    write({
      name: "add_stock",
      description: "Add stock that arrived. quantity is a number in the item's own unit. expires_in_days only if they say when it expires.",
      permission: PERMISSIONS.INVENTORY_MANAGE,
      kind: "STOCK_ADD",
      input: z.strictObject({ item: name, quantity: z.number().positive(), expires_in_days: z.number().int().min(0).max(1_000).optional() }),
      prepare: async (access, i) => {
        const found = await item(access, i.item);
        const occurredOn = await today(access.messId);
        const expiresOn = i.expires_in_days === undefined ? null : addDays(occurredOn, i.expires_in_days);
        const quantity = String(i.quantity);
        recordStockMovementSchema.parse({ kind: "STOCK_IN", quantity, occurredOn, expiresOn, reason: null });
        return {
          params: { itemId: found.id, quantity, occurredOn, ...(expiresOn ? { expiresOn } : {}) },
          summary: `Add ${quantity} ${STOCK_UNIT_LABELS[found.unit as StockUnit]} of ${clean(found.name)} (now ${found.balance})${expiresOn ? `, expiring ${dateLabel(expiresOn)}` : ""}.`,
        };
      },
    }),
    write({
      name: "use_stock",
      description: "Record stock that was used. quantity is a number in the item's own unit.",
      permission: PERMISSIONS.INVENTORY_MANAGE,
      kind: "STOCK_USAGE",
      input: z.strictObject({ item: name, quantity: z.number().positive() }),
      prepare: async (access, i) => {
        const found = await item(access, i.item);
        const quantity = String(i.quantity);
        const milli = parseQuantity(quantity);
        if (milli === null) throw new Ask("That quantity is not allowed. Use at most three decimals.");
        if (milli > (parseQuantity(found.balance.replace(/^-.*/, "0")) ?? 0)) throw new Ask(`Only ${found.balance} ${STOCK_UNIT_LABELS[found.unit as StockUnit]} of ${clean(found.name)} is in stock.`);
        return { params: { itemId: found.id, quantity }, summary: `Record ${quantity} ${STOCK_UNIT_LABELS[found.unit as StockUnit]} of ${clean(found.name)} as used (now ${found.balance}).` };
      },
    }),
    write({
      name: "mark_staff_attendance",
      description: "Mark or correct a named kitchen staff member's attendance for today or yesterday.",
      permission: PERMISSIONS.ATTENDANCE_MANAGE,
      kind: "ATTENDANCE_MARK",
      input: z.strictObject({ name, status: z.enum(["PRESENT", "ABSENT", "ON_LEAVE"]), day: past }),
      prepare: async (access, i) => {
        const who = await staffMember(access.messId, i.name);
        const date = await dateFor(access.messId, i.day);
        const record = (await attendance.day(access.tenant, date)).staff.find((s) => s.memberId === who.id)?.record ?? null;
        const words = (s: string) => s.replace("_", " ").toLowerCase();
        if (record?.status === i.status) throw new Ask(`${clean(who.name)} is already marked ${words(i.status)} for ${dateLabel(date)}.`);
        return {
          params: { memberId: who.id, date, status: i.status, ...(record ? { recordId: record.id } : {}) },
          summary: record
            ? `Correct ${clean(who.name)} on ${dateLabel(date)} from ${words(record.status)} to ${words(i.status)}.`
            : `Mark ${clean(who.name)} ${words(i.status)} on ${dateLabel(date)}.`,
        };
      },
    }),
    write({
      name: "cancel_meal_collection",
      description: "Cancel a wrongly recorded meal collection of one student for today or yesterday.",
      permission: PERMISSIONS.MEALS_VOID,
      kind: "COLLECTION_VOID",
      input: z.strictObject({ student: name, meal: name, day: past }),
      prepare: async (access, i) => {
        const s = await student(access.messId, i.student);
        const type = await mealType(access, i.meal);
        const date = await dateFor(access.messId, i.day);
        const found = (await meals.list(access.tenant, { date, mealTypeId: type.id })).items.find((c) => c.memberId === s.id && !c.void);
        if (!found) throw new Ask(`${clean(s.name)} has no ${clean(type.name)} collection on ${dateLabel(date)}.`);
        return { params: { collectionId: found.id }, summary: `Cancel the ${clean(type.name)} collection of ${clean(s.name)} on ${dateLabel(date)}.` };
      },
    }),
    write({
      name: "set_meal_timing",
      description: "Change when a meal is served, from tomorrow. starts and ends are 24-hour HH:MM.",
      permission: PERMISSIONS.MENUS_MANAGE,
      kind: "MEAL_TIMING",
      input: z.strictObject({ meal: name, starts: z.string().max(5), ends: z.string().max(5) }),
      prepare: async (access, i) => {
        const type = await mealType(access, i.meal);
        const effectiveFrom = await dateFor(access.messId, "tomorrow");
        serviceWindowRequestSchema.parse({ startsAt: i.starts, endsAt: i.ends, effectiveFrom });
        const was = type.currentWindow ? `${type.currentWindow.startsAt}–${type.currentWindow.endsAt}` : "not set";
        return { params: { mealTypeId: type.id, startsAt: i.starts, endsAt: i.ends, effectiveFrom }, summary: `Serve ${clean(type.name)} ${i.starts}–${i.ends} from ${dateLabel(effectiveFrom)} (now ${was}). This affects cut-off times.` };
      },
    }),
    write({
      name: "set_mess_city",
      description: "Change the city shown for the mess.",
      permission: PERMISSIONS.MENUS_MANAGE,
      kind: "MESS_CITY",
      input: z.strictObject({ city: name }),
      prepare: async (_access, i) => {
        const { city } = setMessCityRequestSchema.parse({ city: i.city });
        return { params: { city: city ?? "" }, summary: `Set the mess's city to ${clean(city ?? "none")}.` };
      },
    }),
  ];

  /**
   * Runs one confirmed action. Returns "DONE" or a short result code; throws AppError when a service refuses (nothing
   * was written then). Every service checks its own rules and tenant again.
   */
  async function execute(kind: OwnerOperationKind, access: OwnerAccess, raw: unknown, actor: { userId: string; ipAddress: undefined }, actionId: string): Promise<string> {
    const p = z.record(z.string(), z.string()).parse(raw);
    const need = (key: string) => {
      const value = p[key];
      if (value === undefined) throw new Error("BAD_PARAMS");
      return value;
    };
    const { tenant } = access;
    switch (kind) {
      case "STOCK_USAGE":
        await inventory.record(tenant, need("itemId"), recordStockMovementSchema.parse({ kind: "USAGE", quantity: need("quantity"), occurredOn: await today(access.messId), reason: "Recorded over WhatsApp" }), actor);
        return "DONE";
      case "STOCK_ADD":
        await inventory.record(tenant, need("itemId"), recordStockMovementSchema.parse({ kind: "STOCK_IN", quantity: need("quantity"), occurredOn: need("occurredOn"), expiresOn: p["expiresOn"] ?? null, reason: "Recorded over WhatsApp" }), actor);
        return "DONE";
      case "EXPENSE_ADD":
        await expenses.create(tenant, createExpenseSchema.parse({ vendor: need("vendor"), spentOn: need("spentOn"), category: need("category"), paymentMethod: need("paymentMethod"), totalPaise: Number(need("totalPaise")), notes: "Recorded over WhatsApp", allowDuplicate: true }), actor);
        return "DONE";
      case "EXPENSE_EDIT": {
        const e = await expenses.get(tenant, need("expenseId"));
        if (String(e.version) !== need("version")) return "CHANGED_MEANWHILE";
        await expenses.update(tenant, e.id, asUpdate(e, { ...(p["totalPaise"] ? { totalPaise: Number(p["totalPaise"]) } : {}), ...(p["category"] ? { category: p["category"] } : {}) }), actor);
        return "DONE";
      }
      case "EXPENSE_DELETE":
        await expenses.void(tenant, need("expenseId"), "Deleted over WhatsApp", actor);
        return "DONE";
      case "PAYMENT_ADD":
        // The action id is the idempotency key: one confirmation can never post two payments.
        await ledger.recordPayment(tenant, need("memberId"), `whatsapp-action:${actionId}`, recordPaymentRequestSchema.parse({ amountPaise: Number(need("amountPaise")), method: need("method"), reference: null, receivedOn: need("receivedOn") }), actor);
        return "DONE";
      case "MENU_REMOVE":
        await menuDays.setOverride(tenant, need("date"), need("mealTypeId"), { kind: "NOT_SERVED" }, actor);
        return "DONE";
      case "MENU_SET": {
        const date = need("date");
        const mealTypeId = need("mealTypeId");
        if ((await draftsElsewhere(access, date, mealTypeId)).others.length) return "OTHER_DRAFTS";
        const items = z.array(z.string()).parse(JSON.parse(need("items")));
        await menuDays.setOverride(tenant, date, mealTypeId, setOverrideRequestSchema.parse({ kind: "CONTENT", note: null, items: items.map((n) => ({ name: n })) }), actor);
        // From here a draft exists: a failure must not claim that nothing changed.
        try {
          const { preview, others } = await draftsElsewhere(access, date, mealTypeId);
          const mine = preview.days.flatMap((d) => d.meals).find((m) => m.mealTypeId === mealTypeId);
          if (others.length || !mine || !["NEW", "CHANGED", "UNCHANGED"].includes(mine.status)) return "SAVED_NOT_PUBLISHED";
          await publications.publish(tenant, { from: date, to: date, templateId: null, closedDays: "skip", digest: preview.digest, changeNote: "Updated over WhatsApp" }, actor);
          return "DONE";
        } catch {
          return "SAVED_NOT_PUBLISHED";
        }
      }
      case "ATTENDANCE_MARK": {
        const status = z.enum(["PRESENT", "ABSENT", "ON_LEAVE"]).parse(need("status"));
        if (p["recordId"]) await attendance.correct(tenant, p["recordId"], { status, reason: "Corrected over WhatsApp" }, actor);
        else await attendance.mark(tenant, { memberId: need("memberId"), date: need("date"), status }, actor);
        return "DONE";
      }
      case "COLLECTION_VOID":
        await meals.voidCollection(tenant, need("collectionId"), "Cancelled over WhatsApp", actor);
        return "DONE";
      case "MEAL_TIMING":
        await mealTypes.setServiceWindow(tenant, need("mealTypeId"), { startsAt: need("startsAt"), endsAt: need("endsAt"), effectiveFrom: need("effectiveFrom") }, actor);
        return "DONE";
      case "MEAL_CLOSE":
        await closures.create(tenant, createClosureRequestSchema.parse({ date: need("date"), kind: need("kind"), wholeDay: false, mealTypeIds: [need("mealTypeId")], reason: need("reason") }), actor);
        return "DONE";
      case "MEAL_REQUEST":
        await requests.decide(tenant, need("requestId"), decideMealRequestSchema.parse({ approve: need("approve") === "yes" }), actor);
        return "DONE";
      case "REPORT_STATUS":
        await reports.update(tenant, need("reportId"), updateShortageReportSchema.parse({ status: need("status") }), actor);
        return "DONE";
      case "MESS_CITY":
        await messes.setCity(tenant, setMessCityRequestSchema.parse({ city: need("city") || null }), actor);
        return "DONE";
    }
  }

  tools.push(
    write({
      name: "close_meal",
      description: "Actually cancel (close) one meal for today or tomorrow, so nobody can collect it. This does not message students. reason is why, in the owner's words.",
      permission: PERMISSIONS.MENUS_MANAGE,
      kind: "MEAL_CLOSE",
      input: z.strictObject({ meal: name, day: z.enum(["today", "tomorrow"]).default("today"), reason: z.string().trim().min(3).max(200).optional() }),
      prepare: async (access, i) => {
        const type = await mealType(access, i.meal);
        if (!i.reason) throw new Ask(`Why is ${clean(type.name)} cancelled? Send it again with the reason.`);
        const date = await dateFor(access.messId, i.day);
        const calendar = await closures.list(access.tenant, { from: date, to: date });
        if (calendar.closures.some((c) => !c.lifted && (c.mealTypeId === null || c.mealTypeId === type.id))) throw new Ask(`${clean(type.name)} on ${dateLabel(date)} is already closed.`);
        const [lock] = await prisma.$queryRaw<{ locked: boolean }[]>`SELECT COALESCE(meal_lock_instant(${access.messId}::uuid, ${type.id}::uuid, ${date}::date) <= ${(await readClock(prisma, "UTC", options)).now}, false) AS locked`;
        // Planned while the menu is still open (students are credited); an emergency once it has locked.
        const kind = lock?.locked && i.day === "today" ? "EMERGENCY" : "HOLIDAY";
        const collected = await prisma.mealCollection.count({ where: { messId: access.messId, date: new Date(`${date}T00:00:00Z`), mealTypeId: type.id, void: { is: null } } });
        return {
          params: { date, mealTypeId: type.id, kind, reason: i.reason },
          summary: `CLOSE ${clean(type.name)} on ${dateLabel(date)} (${kind === "HOLIDAY" ? "planned closure, students are credited per your billing policy" : "emergency closure, no closure credit"}). Reason: ${clean(i.reason)}. Nobody can collect it afterwards. ${collected} already collected stay recorded. Students are not messaged.`,
        };
      },
    }),
    {
      role: "MESSWALA",
      permission: PERMISSIONS.BILLING_MANAGE,
      name: "meal_requests",
      description: "Student customisation requests waiting for the owner's approval.",
      input: z.strictObject({}),
      run: async (access) => {
        const waiting = (await requests.list(access.tenant)).requests.filter((r) => r.status === "PENDING_APPROVAL");
        if (!waiting.length) return `${clean(access.messName)}: no student requests are waiting.`;
        return `${clean(access.messName)}: waiting for you\n${waiting.slice(0, 15).map((r) => `• ${clean(r.studentName)}, ${r.mealName} ${dateLabel(r.date)}: ${clean(r.request ?? "")}`).join("\n")}`;
      },
    },
    write({
      name: "decide_meal_request",
      description: "Approve or reject one waiting student request. student is the student's name.",
      permission: PERMISSIONS.BILLING_MANAGE,
      kind: "MEAL_REQUEST",
      input: z.strictObject({ student: name, action: z.enum(["approve", "reject"]) }),
      prepare: async (access, i) => {
        const found = (await requests.list(access.tenant)).requests.filter((r) => r.status === "PENDING_APPROVAL" && r.studentName.toLowerCase().includes(i.student.toLowerCase()));
        if (!found.length) throw new Ask(`There is no waiting request from "${clean(i.student)}".`);
        if (found.length > 1) throw new Ask(`More than one request matches. Use Meal requests in the dashboard.`);
        const r = found[0]!;
        return {
          params: { requestId: r.id, approve: i.action === "approve" ? "yes" : "no" },
          summary: `${i.action === "approve" ? "APPROVE" : "REJECT"} ${clean(r.studentName)}'s request for ${r.mealName} on ${dateLabel(r.date)}: "${clean(r.request ?? "")}". The student is told. Nothing is charged.`,
        };
      },
    }),
    write({
      name: "update_shortage_report",
      description: "Acknowledge, resolve or reject a shortage report the kitchen made. item is what was reported.",
      permission: PERMISSIONS.SHORTAGES_AUTHORIZE,
      kind: "REPORT_STATUS",
      input: z.strictObject({ item: name, action: z.enum(["acknowledge", "resolve", "reject"]) }),
      prepare: async (access, i) => {
        const open = await reports.list(access.tenant, { openOnly: true });
        const found = open.filter((r) => r.item.toLowerCase().includes(i.item.toLowerCase()));
        if (!found.length) throw new Ask(`There is no open report about "${clean(i.item)}".`);
        if (found.length > 1) throw new Ask(`More than one report matches:\n${found.map((r) => `• ${clean(reportLine(r))}`).join("\n")}\nUse the dashboard to pick one.`);
        const report = found[0]!;
        const status = i.action === "acknowledge" ? "ACKNOWLEDGED" : i.action === "resolve" ? "RESOLVED" : "REJECTED";
        return { params: { reportId: report.id, status }, summary: `Mark this report ${status.toLowerCase()}: ${clean(reportLine(report))}. Stock and students are not changed.` };
      },
    }),
  );

  return { tools, execute };
}

export type OwnerOperations = ReturnType<typeof createOwnerOperations>;
