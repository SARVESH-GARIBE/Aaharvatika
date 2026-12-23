import type { LedgerEntryType } from "@aaharvatika/shared";
import { z } from "zod";
import type { PrismaClient } from "../../config/database.js";
import { readMessToday, type BillingOptions } from "../billing/billing-tx.js";
import { createLedgerService } from "../billing/ledger.service.js";
import { createClosureLookup } from "../closures/closure-lookup.js";
import { createMealRequestService, refusalText, type Proposal } from "../meal-requests/meal-request.service.js";
import { addDays } from "../menus/domain/calendar.js";
import { toDbDate } from "../menus/menu-read.js";
import { readClock } from "../menus/menu-tx.js";
import { getPublishedMenus, singleDay } from "../menus/published-menu.service.js";
import { paymentPages, paymentsText, rupees } from "../whatsapp/info-text.js";
import { createStudentInfoReader } from "../whatsapp/student-info.js";
import type { AgentTool, StudentContext } from "./tool-gate.js";

/**
 * A student's own bill, what is available, and their requests. Every tool works on the membership the gate verified.
 * Availability is told only from what is official: closures, the published menu, shortage notices the messwala
 * authorised and announcements sent to this student. Kitchen reports and stock are never read here.
 */
const clean = (s: string) => s.replace(/[\p{Cc}\p{Cf}*_~`]/gu, "").replace(/\s+/g, " ").trim();
const dayLabel = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const clockTime = (iso: string, timeZone: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const signed = (paise: number) => (paise < 0 ? `−${rupees(-paise)}` : rupees(paise));

const ENTRY: Record<LedgerEntryType, string> = {
  PLAN_FEE: "Meal plan fee",
  FEE_PRORATION: "Fee adjustment for part of the month",
  SKIP_CREDIT: "Credit for skipped meals",
  CLOSURE_CREDIT: "Credit for closed days",
  ADDON_CHARGE: "Extras",
  REDUCTION_CREDIT: "Credit for smaller portions",
  PAYMENT: "Payments",
  REFUND: "Refunds",
  ADJUSTMENT: "Adjustments by the mess",
  REVERSAL: "Corrections",
};

export function createStudentTools(prisma: PrismaClient, options: BillingOptions = {}): AgentTool[] {
  const ledger = createLedgerService(prisma, options);
  const requests = createMealRequestService(prisma, options);
  const closures = createClosureLookup(prisma);
  const info = createStudentInfoReader(prisma, options);

  const day = z.enum(["today", "tomorrow"]).default("today");
  const name = z.string().trim().min(2).max(60);
  const none = z.strictObject({});

  const tenantOf = (c: StudentContext) => ({ messId: c.messId, membershipId: c.memberId, role: "STUDENT" as const, permissions: [] });
  const dateOf = async (c: StudentContext, d: "today" | "tomorrow") => {
    const { businessDate } = await readMessToday(prisma, c.messId, options);
    return d === "tomorrow" ? addDays(businessDate, 1) : businessDate;
  };
  const billingOn = async (c: StudentContext, date: string) => (await prisma.billingPolicy.count({ where: { messId: c.messId, effectiveFrom: { lte: toDbDate(date) } } })) > 0;
  const mealsOf = (messId: string) => prisma.mealType.findMany({ where: { messId, archivedAt: null }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } });

  /** The meal they named, or a question. Never picked for them. */
  async function pickMeal(c: StudentContext, meal: string | undefined): Promise<{ id: string; name: string } | string> {
    const meals = await mealsOf(c.messId);
    const found = meal ? meals.find((m) => m.name.toLowerCase() === meal.toLowerCase()) : undefined;
    return found ?? `${c.messName}: which meal: ${meals.map((m) => m.name).join(", ")}? Send it again with the meal.`;
  }

  async function propose(c: StudentContext, input: Proposal): Promise<string> {
    return requests.propose({ messId: c.messId, memberId: c.memberId, userId: c.userId, messName: c.messName }, input);
  }

  const availability = z.strictObject({ day, meal: name.optional(), item: name.optional() });
  const skip = z.strictObject({ day, meal: name.optional() });
  const undo = z.strictObject({ what: z.enum(["skip", "extra_meal"]), day, meal: name.optional() });
  const extra = z.strictObject({ day, meal: name.optional(), item: name.optional() });
  const customise = z.strictObject({ day, meal: name.optional(), request: z.string().trim().min(2).max(200) });

  return [
    {
      role: "STUDENT",
      name: "my_bill",
      description: "This month's bill of the person asking, broken down, with credits and adjustments.",
      input: none,
      run: async (c) => {
        const { businessDate } = await readMessToday(prisma, c.messId, options);
        if (!(await billingOn(c, businessDate))) return `${c.messName}: payments are not set up here yet. Please ask at the mess.`;
        const account = await ledger.getAccount(tenantOf(c), c.memberId);
        const month = businessDate.slice(0, 7);
        const totals = new Map<LedgerEntryType, number>();
        for (const e of account.entries) {
          // A reversed entry and its reversal cancel out, so neither is listed.
          if (e.reversedByEntryId || e.type === "REVERSAL" || !e.postedOn.startsWith(month)) continue;
          totals.set(e.type, (totals.get(e.type) ?? 0) + e.amountPaise);
        }
        const period = new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", month: "long", year: "numeric" });
        const lines = [...totals].map(([type, paise]) => `${ENTRY[type]}: ${signed(paise)}`);
        const now = account.duePaise > 0 ? `You owe ${rupees(account.duePaise)}.` : account.creditPaise > 0 ? `You have ${rupees(account.creditPaise)} credit.` : "Nothing is due.";
        return `${c.messName}: your bill for ${period}\n${lines.length ? lines.join("\n") : "No charges or payments this month."}\n\n${now} (includes earlier months)`;
      },
    },
    {
      role: "STUDENT",
      name: "my_payments",
      description: "Payment history of the person asking.",
      input: none,
      run: async (c) => {
        const payments = await info.paymentsOf(c.messId, c.memberId);
        const more = paymentPages(payments.length) > 1 ? "\n\nSend PAYMENTS to get the complete history." : "";
        return `${paymentsText(c.messName, payments)}${more}`;
      },
    },
    {
      role: "STUDENT",
      name: "meal_availability",
      description: "Whether meals or a dish are on, short, cancelled or closed today or tomorrow, and the approved alternatives.",
      input: availability,
      run: async (c, raw) => {
        const i = raw as z.infer<typeof availability>;
        const date = await dateOf(c, i.day);
        const view = singleDay(await getPublishedMenus(prisma, c.messId, { from: date, to: date }, { closures, clock: options }));
        const meals = (await mealsOf(c.messId)).filter((m) => !i.meal || m.name.toLowerCase() === i.meal.toLowerCase());
        const [shortages, told, alternatives] = await Promise.all([
          prisma.mealShortage.findMany({ where: { messId: c.messId, date: toDbDate(date), status: "AUTHORIZED" }, select: { mealTypeId: true, itemNames: true } }),
          prisma.announcement.findMany({ where: { messId: c.messId, date: toDbDate(date), messages: { some: { memberId: c.memberId } } }, orderBy: { createdAt: "asc" }, select: { mealTypeId: true, message: true } }),
          prisma.mealAlternative.findMany({ where: { messId: c.messId, retiredAt: null }, orderBy: { name: "asc" }, select: { mealTypeId: true, name: true } }),
        ]);
        const { now } = await readClock(prisma, "UTC", options);
        const lines: string[] = [];
        for (const meal of meals) {
          const shown = view.meals.find((m) => m.mealTypeId === meal.id);
          const closed = view.closure && (view.closure.wholeDay || view.closure.mealTypeIds.includes(meal.id));
          const parts: string[] = [];
          if (closed) parts.push(`CLOSED${view.closure!.reason ? `: ${clean(view.closure!.reason)}` : ""}`);
          else if (!shown) parts.push("menu not published yet");
          else {
            const start = new Date(shown.service.startsAt);
            const end = new Date(shown.service.endsAt);
            const when = `${clockTime(shown.service.startsAt, view.timeZone)}–${clockTime(shown.service.endsAt, view.timeZone)}`;
            parts.push(now > end ? `over (${when})` : now >= start ? `being served now (${when})` : `service ${when}`);
          }
          const short = shortages.filter((s) => s.mealTypeId === meal.id).flatMap((s) => (s.itemNames.length ? s.itemNames : ["the meal"]));
          const asked = i.item?.toLowerCase();
          if (!closed && short.length && !(asked && short.some((x) => x.toLowerCase().includes(asked)))) parts.push(`running short: ${[...new Set(short)].map(clean).join(", ")}`);
          if (!closed && i.item && shown) {
            const wanted = i.item.toLowerCase();
            const onMenu = shown.items.find((x) => x.name.toLowerCase().includes(wanted));
            parts.push(onMenu ? `${clean(onMenu.name)} is on the menu${short.some((s) => s.toLowerCase().includes(wanted)) ? " but running short" : ""}` : `${clean(i.item)} is not on the published menu`);
          }
          for (const a of told.filter((a) => a.mealTypeId === meal.id)) parts.push(`notice: ${clean(a.message)}`);
          const offered = alternatives.filter((a) => a.mealTypeId === meal.id).map((a) => clean(a.name));
          if (!closed && offered.length) parts.push(`approved alternatives: ${offered.join(", ")}`);
          lines.push(`${meal.name}: ${parts.join("; ")}`);
        }
        return lines.length ? `${c.messName}: ${i.day}, ${dayLabel(date)}\n${lines.join("\n")}` : `${c.messName}: there is no meal called "${clean(i.meal ?? "")}".`;
      },
    },
    {
      role: "STUDENT",
      name: "my_meal_requests",
      description: "The person's own recent requests (skips, extra meals, changes) and whether they were approved.",
      input: none,
      run: async (c) => {
        const rows = await prisma.mealRequest.findMany({
          where: { messId: c.messId, memberId: c.memberId, status: { in: ["DONE", "PENDING_APPROVAL", "APPROVED", "REJECTED", "REFUSED"] } },
          orderBy: { createdAt: "desc" },
          take: 8,
          select: { summary: true, status: true },
        });
        const word: Record<string, string> = { DONE: "done", PENDING_APPROVAL: "waiting for the messwala", APPROVED: "approved", REJECTED: "not approved", REFUSED: "not done" };
        return rows.length ? `${c.messName}: your requests\n${rows.map((r) => `• ${r.summary} — ${word[r.status]}`).join("\n")}` : `${c.messName}: you have no requests.`;
      },
    },
    {
      role: "STUDENT",
      name: "cancel_meal_change",
      description: "The person takes back their own skip (what = skip), or their own extra meal order (what = extra_meal), for one meal today or tomorrow.",
      input: undo,
      writes: true,
      run: async (c, raw) => {
        const i = raw as z.infer<typeof undo>;
        const meal = await pickMeal(c, i.meal);
        if (typeof meal === "string") return meal;
        return propose(c, { kind: i.what === "skip" ? "CANCEL_SKIP" : "CANCEL_EXTRA", date: await dateOf(c, i.day), mealTypeId: meal.id });
      },
    },
    {
      role: "STUDENT",
      name: "skip_meal",
      description: "The person will not eat one meal today or tomorrow. meal is breakfast, lunch or dinner as they said it.",
      input: skip,
      writes: true,
      run: async (c, raw) => {
        const i = raw as z.infer<typeof skip>;
        const meal = await pickMeal(c, i.meal);
        if (typeof meal === "string") return meal;
        return propose(c, { kind: "SKIP", date: await dateOf(c, i.day), mealTypeId: meal.id });
      },
    },
    {
      role: "STUDENT",
      name: "order_extra_meal",
      description: "The person wants an extra meal that their plan does not include. item only if they named one.",
      input: extra,
      writes: true,
      run: async (c, raw) => {
        const i = raw as z.infer<typeof extra>;
        const meal = await pickMeal(c, i.meal);
        if (typeof meal === "string") return meal;
        const date = await dateOf(c, i.day);
        if (!(await billingOn(c, date))) return `${c.messName}: ${refusalText("BILLING_NOT_ENABLED")}`;
        const items = await prisma.billingItem.findMany({
          where: { messId: c.messId, kind: "MEAL", archivedAt: null },
          select: { id: true, name: true, versions: { orderBy: { version: "desc" }, take: 1, select: { unitPricePaise: true, mealTypes: { where: { mealTypeId: meal.id }, select: { mealTypeId: true } } } } },
          orderBy: { name: "asc" },
        });
        const offered = items.filter((x) => x.versions[0]?.mealTypes.length);
        if (!offered.length) return `${c.messName}: no extra ${meal.name.toLowerCase()} is offered. Please ask at the mess.`;
        const picked = i.item ? offered.filter((x) => x.name.toLowerCase().includes(i.item!.toLowerCase())) : offered;
        if (picked.length !== 1) return `${c.messName}: which one for ${meal.name.toLowerCase()}?\n${offered.map((x) => `• ${clean(x.name)}: ${rupees(Number(x.versions[0]!.unitPricePaise))}`).join("\n")}\nSend it again with the name.`;
        return propose(c, { kind: "EXTRA_MEAL", date, mealTypeId: meal.id, itemId: picked[0]!.id });
      },
    },
    {
      role: "STUDENT",
      name: "customize_meal",
      description: "The person wants a meal changed or an alternative (for example no onion, Jain food). request is their wish in their words.",
      input: customise,
      writes: true,
      run: async (c, raw) => {
        const i = raw as z.infer<typeof customise>;
        const meal = await pickMeal(c, i.meal);
        if (typeof meal === "string") return meal;
        return propose(c, { kind: "SPECIAL", date: await dateOf(c, i.day), mealTypeId: meal.id, request: i.request });
      },
    },
  ];
}
