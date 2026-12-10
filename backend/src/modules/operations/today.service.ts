import { cookingTransitionAllowed, OUTBOX_MAX_ATTEMPTS, type AttentionItem, type CookingStatus, type CookingView, type SetCookingStatusRequest, type TodayItemNeed, type TodayMealView, type TodayResponse } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { createClosureLookup } from "../closures/closure-lookup.js";
import { closureCovers } from "../meals/domain.js";
import type { ClosureLookup } from "../menus/closures.js";
import { addDays } from "../menus/domain/calendar.js";
import { dayMealKey } from "../menus/domain/days.js";
import { lockInstant, phaseAt } from "../menus/domain/phase.js";
import { toDbDate, windowsOf } from "../menus/menu-read.js";
import { assertClockSeamAllowed, readClock, type MenuTxOptions } from "../menus/menu-tx.js";
import { getPublishedMenus, singleDay } from "../menus/published-menu.service.js";
import type { Actor } from "../mess/mess.service.js";
import { MEAL_ELIGIBLE_SQL } from "../students/eligibility.js";
import { EMPTY_COUNTS, cutoffAt, mealCounts, type RawMealCounts } from "./today.domain.js";

/**
 * Daily operations (Batch C): THE read behind the messwala Today dashboard and the kitchen's Today screen. It reuses
 * the published-menu read (menus, service status, live closure), the closure lookup (mess_closed_meals) and the
 * meal eligibility rule, and adds ONE counting statement for the date. Read-only, in one REPEATABLE READ
 * snapshot, so every figure on the page agrees with every other.
 */

type Tx = Prisma.TransactionClient;
export type TodayAudience = "MESSWALA" | "KITCHEN";

export interface TodayOptions extends MenuTxOptions {
  closures?: ClosureLookup;
}

interface CountRow {
  meal_type_id: string;
  scheduled: number;
  skipped: number;
  extra_meals: number;
  guests: number;
  collected: number;
  collected_expected: number;
  items: Array<{ itemId: string; name: string; extra: number; fewer: number }> | null;
}

/**
 * Per meal type of the mess, for one date — meal-eligible students only (students/eligibility.ts: STUDENT, active,
 * not a wrong number; WhatsApp opt-in plays no part):
 *   scheduled    distinct students whose subscription covers the date and whose plan schedules the meal that weekday;
 *   skipped      scheduled students with a live (not cancelled) SKIP;
 *   extra_meals  distinct students with a live EXTRA_MEAL who are NOT scheduled (never counted twice);
 *   guests       Σ quantity of GUEST_MEAL (never cancellable);
 *   collected    active (not voided) collections; collected_expected: of those, by expected students;
 *   items        per billing item, for EXPECTED students only: live EXTRA_ITEM / ITEM_REDUCTION units plus the standing
 *                portion change in force (newest per subscription, item and meal — the settlement's own rule).
 */
async function loadCounts(tx: Tx, messId: string, date: string): Promise<Map<string, RawMealCounts>> {
  const rows = await tx.$queryRaw<CountRow[]>`
    WITH eligible AS (
      SELECT id FROM mess_members WHERE mess_id = ${messId}::uuid AND ${MEAL_ELIGIBLE_SQL}
    ), sched AS (
      SELECT DISTINCT ON (s.member_id, m.meal_type_id) s.member_id, m.meal_type_id, s.id AS subscription_id
        FROM subscriptions s
        JOIN billing_plan_version_meals m ON m.mess_id = s.mess_id AND m.plan_version_id = s.plan_version_id
       WHERE s.mess_id = ${messId}::uuid AND s.member_id IN (SELECT id FROM eligible)
         AND subscription_dates(s.starts_on, s.ends_on) @> ${date}::date
         AND (m.weekdays::int & (1 << (extract(isodow FROM ${date}::date)::int - 1))) <> 0
       ORDER BY s.member_id, m.meal_type_id, s.starts_on DESC, s.id
    ), adj AS (
      SELECT a.member_id, a.meal_type_id, a.kind, a.quantity, a.item_version_id FROM meal_adjustments a
       WHERE a.mess_id = ${messId}::uuid AND a.date = ${date}::date AND a.cancelled_at IS NULL
    ), skipped AS (
      SELECT DISTINCT a.member_id, a.meal_type_id FROM adj a JOIN sched s USING (member_id, meal_type_id) WHERE a.kind = 'SKIP'
    ), extra_meal AS (
      SELECT DISTINCT a.member_id, a.meal_type_id FROM adj a
       WHERE a.kind = 'EXTRA_MEAL' AND a.member_id IN (SELECT id FROM eligible)
         AND NOT EXISTS (SELECT 1 FROM sched s WHERE s.member_id = a.member_id AND s.meal_type_id = a.meal_type_id)
    ), expected AS (
      SELECT s.member_id, s.meal_type_id, s.subscription_id FROM sched s
       WHERE NOT EXISTS (SELECT 1 FROM skipped k WHERE k.member_id = s.member_id AND k.meal_type_id = s.meal_type_id)
      UNION ALL
      SELECT member_id, meal_type_id, NULL::uuid FROM extra_meal
    ), coll AS (
      SELECT c.member_id, c.meal_type_id FROM meal_collections c
       WHERE c.mess_id = ${messId}::uuid AND c.date = ${date}::date
         AND NOT EXISTS (SELECT 1 FROM meal_collection_voids v WHERE v.mess_id = c.mess_id AND v.collection_id = c.id)
    ), standing AS (
      SELECT DISTINCT ON (c.subscription_id, v.item_id, c.meal_type_id) c.subscription_id, v.item_id, c.meal_type_id, c.quantity_delta
        FROM subscription_item_changes c
        JOIN billing_item_versions v ON v.mess_id = c.mess_id AND v.id = c.item_version_id
       WHERE c.mess_id = ${messId}::uuid AND c.effective_from <= ${date}::date
         AND c.subscription_id IN (SELECT subscription_id FROM expected WHERE subscription_id IS NOT NULL)
       ORDER BY c.subscription_id, v.item_id, c.meal_type_id, c.effective_from DESC, c.created_at DESC, c.id DESC
    ), item_units AS (
      SELECT a.meal_type_id, v.item_id,
             CASE WHEN a.kind = 'EXTRA_ITEM' THEN a.quantity ELSE 0 END AS extra,
             CASE WHEN a.kind = 'ITEM_REDUCTION' THEN a.quantity ELSE 0 END AS fewer
        FROM adj a
        JOIN expected e ON e.member_id = a.member_id AND e.meal_type_id = a.meal_type_id
        JOIN billing_item_versions v ON v.mess_id = ${messId}::uuid AND v.id = a.item_version_id
       WHERE a.kind IN ('EXTRA_ITEM', 'ITEM_REDUCTION')
      UNION ALL
      SELECT st.meal_type_id, st.item_id, greatest(st.quantity_delta, 0), greatest(-st.quantity_delta, 0)
        FROM standing st
        JOIN expected e ON e.subscription_id = st.subscription_id AND e.meal_type_id = st.meal_type_id
       WHERE st.quantity_delta <> 0
    ), items AS (
      SELECT u.meal_type_id, json_agg(json_build_object('itemId', u.item_id, 'name', i.name, 'extra', u.extra, 'fewer', u.fewer) ORDER BY i.name, u.item_id) AS items
        FROM (SELECT meal_type_id, item_id, sum(extra)::int AS extra, sum(fewer)::int AS fewer FROM item_units GROUP BY 1, 2) u
        JOIN billing_items i ON i.mess_id = ${messId}::uuid AND i.id = u.item_id
       GROUP BY u.meal_type_id
    )
    SELECT t.id::text AS meal_type_id,
           (SELECT count(*) FROM sched s WHERE s.meal_type_id = t.id)::int AS scheduled,
           (SELECT count(*) FROM skipped k WHERE k.meal_type_id = t.id)::int AS skipped,
           (SELECT count(*) FROM extra_meal x WHERE x.meal_type_id = t.id)::int AS extra_meals,
           (SELECT coalesce(sum(a.quantity), 0) FROM adj a WHERE a.kind = 'GUEST_MEAL' AND a.meal_type_id = t.id)::int AS guests,
           (SELECT count(*) FROM coll c WHERE c.meal_type_id = t.id)::int AS collected,
           (SELECT count(*) FROM coll c JOIN expected e ON e.member_id = c.member_id AND e.meal_type_id = c.meal_type_id
             WHERE c.meal_type_id = t.id)::int AS collected_expected,
           (SELECT it.items FROM items it WHERE it.meal_type_id = t.id) AS items
      FROM meal_types t WHERE t.mess_id = ${messId}::uuid`;
  return new Map(
    rows.map((r) => [
      r.meal_type_id,
      {
        scheduled: r.scheduled,
        skipped: r.skipped,
        extraMeals: r.extra_meals,
        guests: r.guests,
        collected: r.collected,
        collectedExpected: r.collected_expected,
        items: (r.items ?? []).map((i) => ({ itemId: i.itemId, name: i.name, extra: i.extra, fewer: i.fewer })),
      },
    ]),
  );
}

/** The billing policy in effect on the date (latest effective_from ≤ date), if any. */
async function policyOn(tx: Tx, messId: string, date: string): Promise<{ skipCutoffMinutes: number } | null> {
  const [row] = await tx.$queryRaw<{ skip_cutoff_minutes: number }[]>`
    SELECT skip_cutoff_minutes FROM billing_policies WHERE mess_id = ${messId}::uuid AND effective_from <= ${date}::date
     ORDER BY effective_from DESC, created_at DESC, id DESC LIMIT 1`;
  return row ? { skipCutoffMinutes: row.skip_cutoff_minutes } : null;
}

interface AttentionRow {
  unpublished_today: number;
  unpublished_tomorrow: number;
  ready_cycles: Array<{ id: string; month: string }> | null;
  month_cycle_missing: boolean;
  failed_events: number;
  uncovered: Array<{ cycleId: string; month: string; n: number }> | null;
  without_plan: number;
  shortages_reported: number;
}

/**
 * Messwala "needs attention": every item is a live condition of the database (nothing is stored), in one statement.
 * Today and tomorrow are the mess's business dates; `now` decides which of today's meals are still to come.
 */
async function loadAttention(tx: Tx, messId: string, today: string, now: Date): Promise<AttentionItem[]> {
  const tomorrow = addDays(today, 1);
  const [r] = await tx.$queryRaw<AttentionRow[]>`
    WITH unpublished AS (
      SELECT g.d, t.id, w.ends_at FROM (VALUES (${today}::date), (${tomorrow}::date)) AS g(d)
        JOIN meal_types t ON t.mess_id = ${messId}::uuid AND t.archived_at IS NULL
        CROSS JOIN LATERAL meal_window(t.mess_id, t.id, g.d) w
       WHERE NOT EXISTS (SELECT 1 FROM mess_closed_meals(${messId}::uuid, g.d, g.d) c WHERE c.meal_type_id = t.id)
         AND coalesce((SELECT p.state::text FROM published_meals p WHERE p.mess_id = t.mess_id AND p.date = g.d AND p.meal_type_id = t.id
                        ORDER BY p.version DESC LIMIT 1), 'NONE') <> 'PUBLISHED'
    ), eligible AS (
      SELECT id FROM mess_members WHERE mess_id = ${messId}::uuid AND ${MEAL_ELIGIBLE_SQL}
    ), flagged AS (
      SELECT cy.id, cy.period_start, cy.period_end FROM billing_cycles cy
        JOIN billing_policies p ON p.mess_id = cy.mess_id AND p.id = cy.policy_id
       WHERE cy.mess_id = ${messId}::uuid AND p.uncovered_collections = 'FLAG'
    ), uncovered AS (
      -- The settlement's uncoveredCollections rule: an active collection no subscription schedules and no charged
      -- EXTRA_MEAL order pays for, in a cycle whose policy flags them, not yet reviewed (dismissed).
      SELECT f.id AS cycle_id, f.period_start FROM meal_collections c
        JOIN flagged f ON c.date BETWEEN f.period_start AND f.period_end
       WHERE c.mess_id = ${messId}::uuid
         AND NOT EXISTS (SELECT 1 FROM meal_collection_voids v WHERE v.mess_id = c.mess_id AND v.collection_id = c.id)
         AND NOT EXISTS (SELECT 1 FROM billing_uncovered_dismissals d WHERE d.mess_id = c.mess_id AND d.collection_id = c.id)
         AND NOT EXISTS (
           SELECT 1 FROM subscriptions s JOIN billing_plan_version_meals m ON m.mess_id = s.mess_id AND m.plan_version_id = s.plan_version_id
            WHERE s.mess_id = c.mess_id AND s.member_id = c.member_id AND m.meal_type_id = c.meal_type_id
              AND subscription_dates(s.starts_on, s.ends_on) @> c.date
              AND (m.weekdays::int & (1 << (extract(isodow FROM c.date)::int - 1))) <> 0)
         AND NOT EXISTS (
           SELECT 1 FROM meal_adjustments a
             LEFT JOIN meal_adjustment_cancellations x ON x.mess_id = a.mess_id AND x.adjustment_id = a.id
            WHERE a.mess_id = c.mess_id AND a.member_id = c.member_id AND a.date = c.date AND a.meal_type_id = c.meal_type_id
              AND a.kind = 'EXTRA_MEAL' AND (a.cancelled_at IS NULL OR x.timeliness <> 'ON_TIME'))
    )
    SELECT
      (SELECT count(*) FROM unpublished WHERE d = ${today}::date AND ends_at > ${now.toISOString()}::timestamptz)::int AS unpublished_today,
      (SELECT count(*) FROM unpublished WHERE d = ${tomorrow}::date)::int AS unpublished_tomorrow,
      (SELECT json_agg(json_build_object('id', id, 'month', to_char(period_start, 'YYYY-MM')) ORDER BY period_start)
         FROM billing_cycles WHERE mess_id = ${messId}::uuid AND state = 'OPEN' AND period_end < ${today}::date) AS ready_cycles,
      (EXISTS (SELECT 1 FROM billing_policies WHERE mess_id = ${messId}::uuid AND effective_from <= ${today}::date)
        AND NOT EXISTS (SELECT 1 FROM billing_cycles WHERE mess_id = ${messId}::uuid AND period_start = date_trunc('month', ${today}::date)::date)) AS month_cycle_missing,
      (SELECT count(*) FROM billing_outbox WHERE mess_id = ${messId}::uuid AND processed_at IS NULL AND attempts >= ${OUTBOX_MAX_ATTEMPTS})::int AS failed_events,
      (SELECT json_agg(json_build_object('cycleId', cycle_id, 'month', to_char(period_start, 'YYYY-MM'), 'n', n) ORDER BY period_start)
         FROM (SELECT cycle_id, period_start, count(*)::int AS n FROM uncovered GROUP BY 1, 2) u) AS uncovered,
      (CASE WHEN EXISTS (SELECT 1 FROM billing_policies WHERE mess_id = ${messId}::uuid AND effective_from <= ${today}::date)
            THEN (SELECT count(*) FROM eligible e WHERE NOT EXISTS (
                    SELECT 1 FROM subscriptions s WHERE s.mess_id = ${messId}::uuid AND s.member_id = e.id
                       AND subscription_dates(s.starts_on, s.ends_on) @> ${today}::date))
            ELSE 0 END)::int AS without_plan,
      (SELECT count(*) FROM meal_shortages WHERE mess_id = ${messId}::uuid AND status = 'REPORTED' AND date >= ${today}::date - 1)::int AS shortages_reported`;
  const items: AttentionItem[] = [];
  if (!r) return items;
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  if (r.unpublished_today > 0) {
    items.push({ code: "MENU_NOT_PUBLISHED_TODAY", severity: "danger", count: r.unpublished_today, title: "Today's menu is not published", detail: `${plural(r.unpublished_today, "meal still to be served has", "meals still to be served have")} no published menu, so no meal passes can be issued.`, path: "menus/publish" });
  }
  if (r.unpublished_tomorrow > 0) {
    items.push({ code: "MENU_NOT_PUBLISHED_TOMORROW", severity: "warning", count: r.unpublished_tomorrow, title: "Tomorrow's menu is not published", detail: `${plural(r.unpublished_tomorrow, "meal has", "meals have")} a service time tomorrow but no published menu.`, path: "menus/publish" });
  }
  for (const c of r.ready_cycles ?? []) {
    items.push({ code: "CYCLE_READY_TO_CLOSE", severity: "warning", count: 1, title: `Close the ${c.month} billing cycle`, detail: "The month is over: close it to settle meal credits and charges and write the statements.", path: `billing/cycles/${c.id}` });
  }
  if (r.month_cycle_missing) {
    items.push({ code: "CYCLE_NOT_OPEN", severity: "warning", count: 1, title: "This month's billing cycle is not open", detail: "Billing is on for this month, but its cycle has not been opened: fees are not posted yet.", path: "billing/cycles" });
  }
  if (r.failed_events > 0) {
    items.push({ code: "LATE_EVENTS_FAILED", severity: "danger", count: r.failed_events, title: "Late billing events failed", detail: `${plural(r.failed_events, "late correction", "late corrections")} could not be settled after ${OUTBOX_MAX_ATTEMPTS} attempts. Review and retry.`, path: "billing/cycles" });
  }
  for (const u of r.uncovered ?? []) {
    items.push({ code: "UNCOVERED_COLLECTIONS", severity: "info", count: u.n, title: `Uncovered collections in ${u.month}`, detail: `${plural(u.n, "meal was", "meals were")} collected without a plan or order covering them (never charged). Review them.`, path: `billing/cycles/${u.cycleId}` });
  }
  if (r.shortages_reported > 0) {
    items.push({ code: "SHORTAGES_REPORTED", severity: "danger", count: r.shortages_reported, title: "Kitchen reported a shortage", detail: `${plural(r.shortages_reported, "shortage is", "shortages are")} waiting for you: notify students who have not collected, or dismiss.`, path: "shortages" });
  }
  if (r.without_plan > 0) {
    items.push({ code: "STUDENTS_WITHOUT_PLAN", severity: "info", count: r.without_plan, title: "Students without a meal plan", detail: `${plural(r.without_plan, "active student has", "active students have")} no subscription today, so they cannot get meal passes.`, path: "students?subscription=none" });
  }
  return items;
}

const NOT_STARTED: CookingView = { status: "NOT_STARTED", updatedAt: null, updatedByName: null };

/** The kitchen's cooking status per meal type on `date` (dashboard S1); a meal without a row has not started. */
async function loadCooking(tx: Tx, messId: string, date: string): Promise<Map<string, CookingView>> {
  const rows = await tx.mealCookingStatus.findMany({
    where: { messId, date: toDbDate(date) },
    select: { mealTypeId: true, status: true, updatedAt: true, updater: { select: { name: true } } },
  });
  return new Map(rows.map((r) => [r.mealTypeId, { status: r.status, updatedAt: r.updatedAt.toISOString(), updatedByName: r.updater.name }]));
}

export function createTodayService(prisma: PrismaClient, options: TodayOptions = {}) {
  assertClockSeamAllowed(options);
  const closures = options.closures ?? createClosureLookup(prisma);

  return {
    async today(tenant: TenantContext, audience: TodayAudience, date?: string): Promise<TodayResponse> {
      return prisma.$transaction(
        async (tx) => {
          const mess = await tx.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { timeZone: true } });
          const clock = await readClock(tx, mess.timeZone, options);
          const day = date ?? clock.businessDate;
          // The published-menu read: menus, service status and the live closure, exactly as everywhere else.
          const menus = singleDay(await getPublishedMenus(tx, tenant.messId, { from: day, to: day }, { closures, clock: options }));
          const types = await tx.mealType.findMany({
            where: { messId: tenant.messId, OR: [{ archivedAt: null }, { id: { in: menus.meals.map((m) => m.mealTypeId) } }] },
            select: { id: true, name: true },
            orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
          });
          const windows = await windowsOf(tx, tenant.messId, day, day, false);
          const closure = (await closures.forDates(tenant.messId, [day], tx)).get(day);
          const policy = await policyOn(tx, tenant.messId, day);
          const counts = await loadCounts(tx, tenant.messId, day);
          const cooking = await loadCooking(tx, tenant.messId, day);

          const meals: TodayMealView[] = types.map((t) => {
            const window = windows.get(dayMealKey(day, t.id)) ?? null;
            const published = menus.meals.find((m) => m.mealTypeId === t.id) ?? null;
            const closed = closureCovers(closure, t.id);
            const cutoff = cutoffAt(window?.startsAt ?? null, window ? lockInstant(window.startsAt) : null, policy?.skipCutoffMinutes ?? null);
            const { counts: c, items } = mealCounts(counts.get(t.id) ?? EMPTY_COUNTS, { closed, now: clock.now, cutoffAt: cutoff });
            return {
              mealTypeId: t.id,
              name: published?.name ?? t.name,
              closed,
              closure: closed && closure ? { kind: closure.kind, reason: closure.reason ?? null } : null,
              menu: published ? { version: published.version, note: published.note, items: published.items } : null,
              service: window
                ? { phase: phaseAt(clock.now, window), startsAt: window.startsAt.toISOString(), endsAt: window.endsAt.toISOString(), locksAt: lockInstant(window.startsAt).toISOString() }
                : null,
              counts: c,
              items: items as TodayItemNeed[],
              cooking: cooking.get(t.id) ?? NOT_STARTED,
            };
          });
          // Kitchen staff see operations only: no billing or administrative items.
          const attention = audience === "MESSWALA" ? await loadAttention(tx, tenant.messId, clock.businessDate, clock.now) : [];
          return { mess: menus.mess, now: clock.now.toISOString(), businessDate: clock.businessDate, timeZone: mess.timeZone, date: day, plansInUse: policy !== null, meals, attention };
        },
        { isolationLevel: "RepeatableRead", timeout: 15_000 },
      );
    },

    /**
     * Kitchen: set one meal's cooking status for the mess's today. The meal must be an active meal type with a service
     * time today and not closed; the change must be one step (cookingTransitionAllowed). Serialized per meal and day,
     * audited (meal.cooking_status_changed), and announced live by the table's trigger. Same status again: unchanged.
     */
    async setCooking(tenant: TenantContext, input: SetCookingStatusRequest, actor: Actor): Promise<CookingView & { mealTypeId: string; date: string; changed: boolean }> {
      return prisma.$transaction(
        async (tx) => {
          const mess = await tx.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { timeZone: true } });
          const clock = await readClock(tx, mess.timeZone, options);
          if (input.date !== clock.businessDate) throw new AppError(409, "NOT_TODAY", "Cooking status can only be set for today's meals", { today: clock.businessDate });
          const type = await tx.mealType.findFirst({ where: { messId: tenant.messId, id: input.mealTypeId, archivedAt: null }, select: { id: true } });
          if (!type) throw AppError.notFound("Meal not found");
          if (!(await windowsOf(tx, tenant.messId, input.date, input.date, false)).get(dayMealKey(input.date, input.mealTypeId))) {
            throw AppError.conflict("MEAL_NOT_AVAILABLE", "This meal is not served today");
          }
          if (closureCovers((await closures.forDates(tenant.messId, [input.date], tx)).get(input.date), input.mealTypeId)) {
            throw AppError.conflict("MEAL_CLOSED", "This meal is closed today");
          }
          // One change at a time per meal and day: the transition check below reads the status it replaces.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`cooking:${tenant.messId}:${input.date}:${input.mealTypeId}`}, 0))`;
          const key = { messId_date_mealTypeId: { messId: tenant.messId, date: toDbDate(input.date), mealTypeId: input.mealTypeId } };
          const current = await tx.mealCookingStatus.findUnique({ where: key, select: { status: true, updatedAt: true, updater: { select: { name: true } } } });
          const from: CookingStatus = current?.status ?? "NOT_STARTED";
          if (from === input.status) {
            return { mealTypeId: input.mealTypeId, date: input.date, changed: false, ...(current ? { status: current.status, updatedAt: current.updatedAt.toISOString(), updatedByName: current.updater.name } : NOT_STARTED) };
          }
          if (!cookingTransitionAllowed(from, input.status)) {
            throw new AppError(409, "INVALID_COOKING_TRANSITION", "Change the status one step at a time", { from, to: input.status });
          }
          const row = await tx.mealCookingStatus.upsert({
            where: key,
            create: { messId: tenant.messId, date: toDbDate(input.date), mealTypeId: input.mealTypeId, status: input.status, updatedBy: actor.userId, updatedAt: clock.now },
            update: { status: input.status, updatedBy: actor.userId, updatedAt: clock.now },
            select: { status: true, updatedAt: true, updater: { select: { name: true } } },
          });
          await recordAudit(tx, {
            action: "meal.cooking_status_changed",
            actorUserId: actor.userId,
            messId: tenant.messId,
            targetType: "meal_type",
            targetId: input.mealTypeId,
            metadata: { date: input.date, from, to: input.status },
            ipAddress: actor.ipAddress,
          });
          return { mealTypeId: input.mealTypeId, date: input.date, changed: true, status: row.status, updatedAt: row.updatedAt.toISOString(), updatedByName: row.updater.name };
        },
        { timeout: 15_000 },
      );
    },
  };
}

export type TodayService = ReturnType<typeof createTodayService>;
