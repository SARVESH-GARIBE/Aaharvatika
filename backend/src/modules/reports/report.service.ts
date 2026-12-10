import type { MonthlyMealDay, MonthlyReportResponse } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { readMessToday, type BillingOptions } from "../billing/billing-tx.js";
import type { CycleService } from "../billing/cycle.service.js";
import { csvDocument, rupees, type CsvValue } from "./csv.js";

/**
 * The monthly report. Sources of truth, nothing recomputed:
 * - meals: meal_collections dated in the month (the meal's own date in the mess's calendar), active = not voided
 *   (the same rule as Today and the kitchen counts);
 * - money: CycleService.summary for the month's billing cycle (frozen statements when CLOSED, the ledger so far
 *   when OPEN). Due and credit totals are the sums of those accounts' closing balances.
 */

const lastDayOf = (month: string) => {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
};
const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

export function createReportService(prisma: PrismaClient, cycles: CycleService, options: BillingOptions = {}) {
  async function monthly(tenant: TenantContext, requested?: string): Promise<MonthlyReportResponse> {
    const messId = tenant.messId;
    const [{ businessDate, timeZone }, mess] = await Promise.all([
      readMessToday(prisma, messId, options),
      prisma.mess.findUniqueOrThrow({ where: { id: messId }, select: { name: true } }),
    ]);
    const month = requested ?? businessDate.slice(0, 7);
    const from = `${month}-01`;
    const to = lastDayOf(month);
    const state = businessDate > to ? "PAST" : businessDate < from ? "FUTURE" : "IN_PROGRESS";
    const throughDate = state === "PAST" ? to : state === "IN_PROGRESS" ? businessDate : null;

    const [types, counts, voided, cycle] = await Promise.all([
      prisma.mealType.findMany({ where: { messId }, orderBy: [{ archivedAt: { sort: "asc", nulls: "first" } }, { sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, archivedAt: true } }),
      prisma.$queryRaw<{ date: string; meal_type_id: string; n: number }[]>`
        SELECT to_char(c.date, 'YYYY-MM-DD') AS date, c.meal_type_id::text AS meal_type_id, count(*)::int AS n
          FROM meal_collections c
         WHERE c.mess_id = ${messId}::uuid AND c.date BETWEEN ${from}::date AND ${to}::date
           AND NOT EXISTS (SELECT 1 FROM meal_collection_voids v WHERE v.mess_id = c.mess_id AND v.collection_id = c.id)
         GROUP BY 1, 2`,
      prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n
          FROM meal_collections c
         WHERE c.mess_id = ${messId}::uuid AND c.date BETWEEN ${from}::date AND ${to}::date
           AND EXISTS (SELECT 1 FROM meal_collection_voids v WHERE v.mess_id = c.mess_id AND v.collection_id = c.id)`,
      prisma.billingCycle.findFirst({ where: { messId, periodStart: new Date(`${from}T00:00:00Z`) }, select: { id: true } }),
    ]);

    // Meal types that were served this month, plus every active type (an archived type appears only if served).
    const served = new Set(counts.map((c) => c.meal_type_id));
    const mealTypes = types.filter((t) => served.has(t.id) || t.archivedAt === null).map((t) => ({ id: t.id, name: t.name }));
    const byDay = new Map<string, Record<string, number>>();
    for (const c of counts) byDay.set(c.date, { ...(byDay.get(c.date) ?? {}), [c.meal_type_id]: c.n });
    const days: MonthlyMealDay[] = [];
    if (throughDate) {
      for (let d = from; d <= throughDate; d = nextDay(d)) {
        const row = Object.fromEntries(mealTypes.map((t) => [t.id, byDay.get(d)?.[t.id] ?? 0]));
        days.push({ date: d, counts: row, total: Object.values(row).reduce((a, b) => a + b, 0) });
      }
    }
    const totals = Object.fromEntries(mealTypes.map((t) => [t.id, counts.filter((c) => c.meal_type_id === t.id).reduce((a, c) => a + c.n, 0)]));

    let billing: MonthlyReportResponse["billing"] = null;
    if (cycle) {
      const s = await cycles.summary(tenant, cycle.id);
      const closings = s.accounts.map((a) => a.closingBalancePaise);
      billing = {
        cycleState: s.cycle.state === "CLOSED" ? "CLOSED" : "OPEN",
        basis: s.basis,
        totals: s.totals,
        duePaise: closings.filter((c) => c > 0).reduce((a, b) => a + b, 0),
        creditPaise: -closings.filter((c) => c < 0).reduce((a, b) => a + b, 0),
        studentsOwing: closings.filter((c) => c > 0).length,
        accounts: [...s.accounts].sort((a, b) => a.studentName.localeCompare(b.studentName)),
      };
    }

    return {
      mess: { name: mess.name },
      month,
      timeZone,
      businessDate,
      period: { from, to, state, throughDate },
      meals: { mealTypes, days, totals, total: Object.values(totals).reduce((a, b) => a + b, 0), voided: voided[0]?.n ?? 0 },
      billing,
    };
  }

  return {
    monthly,

    /** The same report as CSV (sections separated by blank rows; amounts in rupees). */
    async monthlyCsv(tenant: TenantContext, month?: string): Promise<{ month: string; csv: string }> {
      const r = await monthly(tenant, month);
      const rows: CsvValue[][] = [
        ["Aaharvatika monthly report"],
        ["Mess", r.mess.name],
        ["Month", r.month],
        ["Time zone", r.timeZone],
        ["Period", r.period.state === "PAST" ? "Complete" : r.period.state === "IN_PROGRESS" ? `In progress, through ${r.period.throughDate}` : "Not started"],
        [],
        ["Meals served (collections, voided excluded)"],
        ["Date", ...r.meals.mealTypes.map((t) => t.name), "Total"],
        ...r.meals.days.map((d) => [d.date, ...r.meals.mealTypes.map((t) => d.counts[t.id] ?? 0), d.total]),
        ["Total", ...r.meals.mealTypes.map((t) => r.meals.totals[t.id] ?? 0), r.meals.total],
        ["Voided collections", r.meals.voided],
        [],
      ];
      if (!r.billing) {
        rows.push(["Billing", "No billing month for this month"]);
      } else {
        const b = r.billing;
        const t = b.totals;
        rows.push(
          ["Billing (rupees)", b.basis === "FROZEN" ? "Final: the month is closed" : "Provisional: the month is still open"],
          ["Opening balance", rupees(t.openingBalancePaise)],
          ["Fees", rupees(t.feesPaise)],
          ["Meal credits", rupees(t.mealCreditsPaise)],
          ["Add-on charges", rupees(t.addonChargesPaise)],
          ["Payments received", rupees(-t.paymentsPaise)],
          ["Refunds", rupees(t.refundsPaise)],
          ["Corrections", rupees(t.correctionsPaise)],
          ["Closing balance (net)", rupees(t.closingBalancePaise)],
          ["Outstanding dues", rupees(b.duePaise)],
          ["Students owing", b.studentsOwing],
          ["Credit held", rupees(b.creditPaise)],
          [],
          ["Student accounts (rupees; positive = owes)"],
          ["Student", "Opening", "Fees", "Meal credits", "Add-ons", "Payments", "Refunds", "Corrections", "Closing"],
          ...b.accounts.map((a) => [
            a.studentName,
            rupees(a.openingBalancePaise),
            rupees(a.feesPaise),
            rupees(a.mealCreditsPaise),
            rupees(a.addonChargesPaise),
            rupees(a.paymentsPaise),
            rupees(a.refundsPaise),
            rupees(a.correctionsPaise),
            rupees(a.closingBalancePaise),
          ]),
        );
      }
      return { month: r.month, csv: csvDocument(rows) };
    },
  };
}

export type ReportService = ReturnType<typeof createReportService>;
