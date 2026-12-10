import {
  ANALYTICS_LIMITS,
  type AnalyticsBucket,
  type AnalyticsGranularity,
  type AnalyticsMealType,
  type AnalyticsQuery,
  type AnalyticsResponse,
  type AnalyticsTotals,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { readMessToday, type BillingOptions } from "../billing/billing-tx.js";
import type { LedgerService } from "../billing/ledger.service.js";
import { paiseToJson } from "../billing/money.js";
import { addDays } from "../menus/domain/calendar.js";
import { mealEligibleWhere } from "../students/eligibility.js";
import { csvDocument, rupees, type CsvValue } from "../reports/csv.js";

/**
 * Business analytics for one mess, read-only. Sources of truth:
 *  - MONEY: ledger postings, dated by `posted_on` (the mess's business date, stamped by the database). These are
 *    exactly the postings statements are built from. Monthly buckets follow the posting's BILLING CYCLE, as
 *    statements do. A reversal counts against the category of the entry it reverses, so a reversed payment is
 *    not cash and a reversed fee is not billed. BILLED and RECEIVED are never combined.
 *  - MEALS: meal collections by service date; voided ones are counted apart, never as served.
 *  - STUDENTS: memberships (new students by the date they were added, in the mess's time zone; a replacement
 *    for a wrong number is not new) and subscriptions (students on a plan on a given day).
 *  - BALANCES: the existing student accounts read.
 * Nothing before the mess's first business date is reported as zero: those buckets are marked "no data".
 */

type Money = { charges: bigint; credits: bigint; adjustments: bigint; payments: bigint; refunds: bigint; paymentCount: number };
type Day = Money & { served: number; voided: number; byMeal: Map<string, number>; newStudents: number };

const CHARGE = new Set(["PLAN_FEE", "FEE_PRORATION", "ADDON_CHARGE"]);
const CREDIT = new Set(["SKIP_CREDIT", "CLOSURE_CREDIT", "REDUCTION_CREDIT"]);

const emptyMoney = (): Money => ({ charges: 0n, credits: 0n, adjustments: 0n, payments: 0n, refunds: 0n, paymentCount: 0 });
const emptyDay = (): Day => ({ ...emptyMoney(), served: 0, voided: 0, byMeal: new Map(), newStudents: 0 });

/** Adds one ledger group to a money total, by the category of the (reversed) entry. */
function post(m: Money, type: string, amount: bigint, count: number, reversal: boolean): void {
  if (CHARGE.has(type)) m.charges += amount;
  else if (CREDIT.has(type)) m.credits += amount;
  else if (type === "PAYMENT") {
    m.payments += amount;
    m.paymentCount += reversal ? -count : count;
  } else if (type === "REFUND") m.refunds += amount;
  else m.adjustments += amount; // ADJUSTMENT (and anything else that corrects a balance)
}

function addInto(target: Day, source: Day): void {
  target.charges += source.charges;
  target.credits += source.credits;
  target.adjustments += source.adjustments;
  target.payments += source.payments;
  target.refunds += source.refunds;
  target.paymentCount += source.paymentCount;
  target.served += source.served;
  target.voided += source.voided;
  target.newStudents += source.newStudents;
  for (const [meal, n] of source.byMeal) target.byMeal.set(meal, (target.byMeal.get(meal) ?? 0) + n);
}

function totalsOf(d: Day): AnalyticsTotals {
  const billed = d.charges + d.credits + d.adjustments;
  const received = -d.payments;
  return {
    billedPaise: paiseToJson(billed),
    chargesPaise: paiseToJson(d.charges),
    creditsPaise: paiseToJson(d.credits),
    adjustmentsPaise: paiseToJson(d.adjustments),
    receivedPaise: paiseToJson(received),
    paymentCount: d.paymentCount,
    refundedPaise: paiseToJson(d.refunds),
    netCashPaise: paiseToJson(received - d.refunds),
    mealsServed: d.served,
    mealsVoided: d.voided,
    newStudents: d.newStudents,
  };
}

/** Percent change, one decimal; null when there is nothing comparable (no previous period, or it was zero). */
export function growthPct(current: number, previous: number | null | undefined): number | null {
  if (previous === null || previous === undefined || previous === 0) return null;
  return Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
const mondayOf = (date: string) => addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
const keyOf = (date: string, g: AnalyticsGranularity) => (g === "day" ? date : g === "week" ? mondayOf(date) : date.slice(0, 7));

/** Resolves and checks the requested range against the mess's today. */
export function resolveRange(q: AnalyticsQuery, businessDate: string): { from: string; to: string; days: number; granularity: AnalyticsGranularity } {
  const to = q.to === undefined || q.to > businessDate ? businessDate : q.to;
  const from = q.from ?? addDays(to, -(ANALYTICS_LIMITS.defaultDays - 1));
  if (from > to) throw AppError.badRequest("The start date must not be after the end date (or after today).");
  const days = daysBetween(from, to);
  if (days > ANALYTICS_LIMITS.maxDays) throw AppError.badRequest(`Choose at most ${ANALYTICS_LIMITS.maxDays} days.`);
  const granularity = q.granularity ?? (days <= 31 ? "day" : days <= 183 ? "week" : "month");
  if (granularity === "day" && days > ANALYTICS_LIMITS.maxDailyDays) {
    throw AppError.badRequest(`Daily figures are available for up to ${ANALYTICS_LIMITS.maxDailyDays} days. Choose weekly or monthly.`);
  }
  return { from, to, days, granularity };
}

export function createAnalyticsService(prisma: PrismaClient, ledger: LedgerService, options: BillingOptions = {}) {
  async function read(tenant: TenantContext, q: AnalyticsQuery): Promise<AnalyticsResponse> {
    const messId = tenant.messId;
    const { businessDate, timeZone } = await readMessToday(prisma, messId, options);
    const range = resolveRange(q, businessDate);
    const prevTo = addDays(range.from, -1);
    const prevFrom = addDays(range.from, -range.days);

    const [mess] = await prisma.$queryRaw<{ name: string; since: string }[]>`
      SELECT name, to_char((created_at AT TIME ZONE time_zone)::date, 'YYYY-MM-DD') AS since FROM messes WHERE id = ${messId}::uuid`;
    if (!mess) throw AppError.notFound("Mess not found");

    const ledgerRows = await prisma.$queryRaw<{ d: string; m: string; t: string; meal: string | null; rev: boolean; total: string; n: number }[]>`
      SELECT to_char(e.posted_on, 'YYYY-MM-DD') AS d,
             to_char(c.period_start, 'YYYY-MM') AS m,
             (CASE WHEN e.entry_type = 'REVERSAL' THEN COALESCE(o.entry_type::text, 'ADJUSTMENT') ELSE e.entry_type::text END) AS t,
             COALESCE(e.meal_type_id, o.meal_type_id)::text AS meal,
             (e.entry_type = 'REVERSAL') AS rev,
             sum(e.amount_paise)::text AS total,
             count(*)::int AS n
        FROM ledger_entries e
        JOIN billing_cycles c ON c.mess_id = e.mess_id AND c.id = e.posted_cycle_id
        LEFT JOIN ledger_entries o ON e.entry_type = 'REVERSAL' AND o.mess_id = e.mess_id AND o.id = e.reverses_entry_id
       WHERE e.mess_id = ${messId}::uuid AND e.posted_on BETWEEN ${prevFrom}::date AND ${range.to}::date
       GROUP BY 1, 2, 3, 4, 5`;
    const collectionRows = await prisma.$queryRaw<{ d: string; meal: string; served: number; voided: number }[]>`
      SELECT to_char(c.date, 'YYYY-MM-DD') AS d, c.meal_type_id::text AS meal,
             (count(*) FILTER (WHERE v.id IS NULL))::int AS served, count(v.id)::int AS voided
        FROM meal_collections c
        LEFT JOIN meal_collection_voids v ON v.mess_id = c.mess_id AND v.collection_id = c.id
       WHERE c.mess_id = ${messId}::uuid AND c.date BETWEEN ${prevFrom}::date AND ${range.to}::date
       GROUP BY 1, 2`;
    const enrollmentRows = await prisma.$queryRaw<{ d: string; n: number }[]>`
      SELECT to_char((m.created_at AT TIME ZONE ${timeZone})::date, 'YYYY-MM-DD') AS d, count(*)::int AS n
        FROM mess_members m
       WHERE m.mess_id = ${messId}::uuid AND m.role = 'STUDENT' AND m.replaces_member_id IS NULL
         AND (m.created_at AT TIME ZONE ${timeZone})::date BETWEEN ${prevFrom}::date AND ${range.to}::date
       GROUP BY 1`;

    // Per-day figures for the range and the previous period.
    const days = new Map<string, Day>();
    const dayOf = (d: string) => days.get(d) ?? (days.set(d, emptyDay()), days.get(d)!);
    // Money per meal type (credits and add-ons), in the range and the previous period.
    const mealMoney = new Map<string, { credits: bigint; addons: bigint }>();
    // Month buckets follow the posting's billing cycle; keep those postings apart.
    const byCycle = new Map<string, Day>();
    for (const r of ledgerRows) {
      const amount = BigInt(r.total);
      post(dayOf(r.d), r.t, amount, r.n, r.rev);
      if (range.granularity === "month" && r.d >= range.from) {
        const key = r.m >= range.from.slice(0, 7) && r.m <= range.to.slice(0, 7) ? r.m : r.d.slice(0, 7);
        const cycleDay = byCycle.get(key) ?? (byCycle.set(key, emptyDay()), byCycle.get(key)!);
        post(cycleDay, r.t, amount, r.n, r.rev);
      }
      if (r.meal && r.d >= range.from && (CREDIT.has(r.t) || r.t === "ADDON_CHARGE")) {
        const mm = mealMoney.get(r.meal) ?? { credits: 0n, addons: 0n };
        if (CREDIT.has(r.t)) mm.credits += amount;
        else mm.addons += amount;
        mealMoney.set(r.meal, mm);
      }
    }
    for (const r of collectionRows) {
      const day = dayOf(r.d);
      day.served += r.served;
      day.voided += r.voided;
      day.byMeal.set(r.meal, (day.byMeal.get(r.meal) ?? 0) + r.served);
    }
    for (const r of enrollmentRows) dayOf(r.d).newStudents += r.n;

    // Buckets over the range, clipped to it.
    const order: string[] = [];
    const buckets = new Map<string, { from: string; to: string; acc: Day }>();
    for (let d = range.from; d <= range.to; d = addDays(d, 1)) {
      const key = keyOf(d, range.granularity);
      const b = buckets.get(key);
      if (b) b.to = d;
      else {
        order.push(key);
        buckets.set(key, { from: d, to: d, acc: emptyDay() });
      }
      const day = days.get(d);
      if (!day) continue;
      const acc = buckets.get(key)!.acc;
      if (range.granularity === "month") {
        // Money comes from the cycle totals below; meals and students by date.
        acc.served += day.served;
        acc.voided += day.voided;
        acc.newStudents += day.newStudents;
        for (const [meal, n] of day.byMeal) acc.byMeal.set(meal, (acc.byMeal.get(meal) ?? 0) + n);
      } else addInto(acc, day);
    }
    if (range.granularity === "month") {
      for (const [key, money] of byCycle) {
        const target = buckets.get(key);
        if (!target) continue;
        target.acc.charges += money.charges;
        target.acc.credits += money.credits;
        target.acc.adjustments += money.adjustments;
        target.acc.payments += money.payments;
        target.acc.refunds += money.refunds;
        target.acc.paymentCount += money.paymentCount;
      }
    }

    const ends = order.map((k) => buckets.get(k)!.to);
    const [onPlanRows, cycles, mealTypes, active, onPlanNow, accounts] = await Promise.all([
      prisma.$queryRaw<{ d: string; n: number }[]>`
        SELECT to_char(x.d, 'YYYY-MM-DD') AS d, count(DISTINCT s.member_id)::int AS n
          FROM unnest(${ends}::date[]) AS x(d)
          LEFT JOIN subscriptions s ON s.mess_id = ${messId}::uuid AND s.starts_on <= x.d AND (s.ends_on IS NULL OR s.ends_on >= x.d)
         GROUP BY x.d`,
      prisma.billingCycle.findMany({
        where: { messId, periodStart: { gte: new Date(`${range.from.slice(0, 7)}-01T00:00:00Z`), lte: new Date(`${range.to.slice(0, 7)}-01T00:00:00Z`) } },
        select: { periodStart: true, state: true },
      }),
      prisma.mealType.findMany({ where: { messId }, select: { id: true, name: true, sortOrder: true, archivedAt: true }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }] }),
      prisma.messMember.count({ where: { messId, ...mealEligibleWhere } }),
      prisma.$queryRaw<{ n: number }[]>`
        SELECT count(DISTINCT member_id)::int AS n FROM subscriptions
         WHERE mess_id = ${messId}::uuid AND starts_on <= ${businessDate}::date AND (ends_on IS NULL OR ends_on >= ${businessDate}::date)`,
      ledger.listAccounts(tenant, "all"),
    ]);
    const onPlan = new Map(onPlanRows.map((r) => [r.d, r.n]));
    const cycleState = new Map(cycles.map((c) => [c.periodStart.toISOString().slice(0, 7), c.state]));

    const outBuckets: AnalyticsBucket[] = order.map((key) => {
      const b = buckets.get(key)!;
      return {
        key,
        from: b.from,
        to: b.to,
        hasData: b.to >= mess.since,
        ...totalsOf(b.acc),
        servedByMeal: Object.fromEntries(b.acc.byMeal),
        onPlanAtEnd: onPlan.get(b.to) ?? 0,
        cycleState: range.granularity === "month" ? (cycleState.get(key) ?? null) : null,
      };
    });

    const sum = (from: string, to: string) => {
      const acc = emptyDay();
      for (const [d, day] of days) if (d >= from && d <= to) addInto(acc, day);
      return acc;
    };
    const current = sum(range.from, range.to);
    const previousAvailable = prevTo >= mess.since;
    const previous = previousAvailable ? sum(prevFrom, prevTo) : null;
    const totals = totalsOf(current);
    const previousTotals = previous ? totalsOf(previous) : null;

    const mealOut: AnalyticsMealType[] = mealTypes
      .map((t) => {
        const served = current.byMeal.get(t.id) ?? 0;
        const previousServed = previous ? (previous.byMeal.get(t.id) ?? 0) : null;
        const money = mealMoney.get(t.id) ?? { credits: 0n, addons: 0n };
        return {
          id: t.id,
          name: t.name,
          archived: t.archivedAt !== null,
          served,
          previousServed,
          growthPct: growthPct(served, previousServed),
          creditsPaise: paiseToJson(money.credits),
          addonPaise: paiseToJson(money.addons),
        };
      })
      .filter((t) => !t.archived || t.served > 0 || (t.previousServed ?? 0) > 0 || t.creditsPaise !== 0 || t.addonPaise !== 0);

    return {
      mess: { name: mess.name },
      timeZone,
      businessDate,
      range,
      previous: { from: prevFrom, to: prevTo, available: previousAvailable, partial: previousAvailable && prevFrom < mess.since },
      historySince: mess.since,
      totals,
      previousTotals,
      growth: {
        billed: growthPct(totals.billedPaise, previousTotals?.billedPaise),
        received: growthPct(totals.receivedPaise, previousTotals?.receivedPaise),
        mealsServed: growthPct(totals.mealsServed, previousTotals?.mealsServed),
        newStudents: growthPct(totals.newStudents, previousTotals?.newStudents),
      },
      buckets: outBuckets,
      mealTypes: mealOut,
      students: { active, onPlanNow: onPlanNow[0]?.n ?? 0 },
      accounts: {
        duePaise: accounts.totals.duePaise,
        creditPaise: accounts.totals.creditPaise,
        owing: accounts.accounts.filter((a) => a.balancePaise > 0).length,
        inCredit: accounts.accounts.filter((a) => a.balancePaise < 0).length,
        settled: accounts.accounts.filter((a) => a.balancePaise === 0).length,
        total: accounts.accounts.length,
        topOwing: accounts.accounts.filter((a) => a.balancePaise > 0).sort((a, b) => b.balancePaise - a.balancePaise).slice(0, 5),
      },
    };
  }

  return {
    read,

    /** The same read as a spreadsheet: one row per bucket, then meal types and totals. Money in rupees. */
    async csv(tenant: TenantContext, q: AnalyticsQuery): Promise<{ filename: string; csv: string }> {
      const a = await read(tenant, q);
      const meals = a.mealTypes;
      const money = (t: AnalyticsTotals): CsvValue[] => [rupees(t.billedPaise), rupees(t.chargesPaise), rupees(t.creditsPaise), rupees(t.adjustmentsPaise), rupees(t.receivedPaise), t.paymentCount, rupees(t.refundedPaise), rupees(t.netCashPaise)];
      const moneyHead = ["Billed (net)", "Charges", "Credits", "Adjustments", "Received", "Payments", "Refunded", "Net cash"];
      const rows: CsvValue[][] = [
        (["Aaharvatika business analytics", a.mess.name]),
        (["Period", `${a.range.from} to ${a.range.to}`, `${a.range.granularity}ly`, `Time zone ${a.timeZone}`]),
        (["Billed is what students were charged (net of credits and corrections); received is cash. They are never added together."]),
        ([]),
        (["From", "To", ...moneyHead, "Meals served", "Voided", ...meals.map((m) => `${m.name} served`), "New students", "On a plan at end", "Billing cycle"]),
        ...a.buckets.map((b) =>
          b.hasData
            ? ([b.from, b.to, ...money(b), b.mealsServed, b.mealsVoided, ...meals.map((m) => b.servedByMeal[m.id] ?? 0), b.newStudents, b.onPlanAtEnd, b.cycleState ?? ""])
            : ([b.from, b.to, "No data: before the mess was created"]),
        ),
        ([]),
        (["Totals", "", ...moneyHead, "Meals served", "Voided", "New students"]),
        (["This period", "", ...money(a.totals), a.totals.mealsServed, a.totals.mealsVoided, a.totals.newStudents]),
        a.previousTotals
          ? ([`Previous period ${a.previous.from} to ${a.previous.to}`, "", ...money(a.previousTotals), a.previousTotals.mealsServed, a.previousTotals.mealsVoided, a.previousTotals.newStudents])
          : (["Previous period", "No data: before the mess was created"]),
        ([]),
        (["Meal", "Served", "Previous period", "Change %", "Credits", "Add-on charges"]),
        ...meals.map((m) => ([m.name, m.served, m.previousServed ?? "", m.growthPct ?? "", rupees(m.creditsPaise), rupees(m.addonPaise)])),
        ([]),
        (["Balances today", "Due", "In credit", "Students owing", "Students in credit", "Settled", "Accounts"]),
        (["", rupees(a.accounts.duePaise), rupees(a.accounts.creditPaise), a.accounts.owing, a.accounts.inCredit, a.accounts.settled, a.accounts.total]),
        (["Active students", a.students.active, "On a meal plan today", a.students.onPlanNow]),
      ];
      return { filename: `aaharvatika-analytics-${a.range.from}-to-${a.range.to}.csv`, csv: csvDocument(rows) };
    },
  };
}

export type AnalyticsService = ReturnType<typeof createAnalyticsService>;
