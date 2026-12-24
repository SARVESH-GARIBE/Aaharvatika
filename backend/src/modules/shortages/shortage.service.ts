import { resolveDelivery, type DeliveryFlag } from "../whatsapp/whatsapp.service.js";
import { WHATSAPP_MESSAGE_STATUSES, type ShortageListResponse, type ShortageRecipientsResponse, type ShortageView, type WhatsAppMessageStatus } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { lockMealSlot } from "../billing/periods.js";
import { createClosureLookup } from "../closures/closure-lookup.js";
import { closureCovers, positionInWindow } from "../meals/domain.js";
import type { ClosureLookup } from "../menus/closures.js";
import { dayMealKey } from "../menus/domain/days.js";
import { fromDbDate, toDbDate, versionsOf, windowsOf } from "../menus/menu-read.js";
import { assertClockSeamAllowed, isLockTimeout, readClock, type MenuTxOptions } from "../menus/menu-tx.js";
import type { Actor } from "../mess/mess.service.js";
import { MEAL_ELIGIBLE_SQL } from "../students/eligibility.js";

/**
 * Shortages (W4; spec 02 §13.3, decisions D13/D14).
 *
 *  report     KITCHEN (shortages:report), for one of today's published, open meals, optionally naming published items.
 *             A recorded fact only: nothing is sent, the published menu is untouched.
 *  authorize  MESSWALA (shortages:authorize). Under the meal lock (L2 — the lock every collection takes), the target
 *             list is computed: students who may receive WhatsApp (meal-eligible, opted in, not opted out), expected
 *             for the meal (billing on: scheduled and not skipped, or a live extra-meal order; billing off: every
 *             meal-eligible student, the D3 rule), MINUS every student with an active collection. One QUEUED
 *             SHORTAGE_NOTICE per student (unique). A collection later cancels the student's queued notice in its own
 *             transaction; the sender re-checks "not collected" when it claims the notice.
 *  dismiss    MESSWALA: decided, nothing is sent.
 * A shortage is decided once (database trigger). All of it is audited; no student data is added to the audit.
 */

type Tx = Prisma.TransactionClient;
const LOCK_TIMEOUT_MS = 3_000;
const TX_TIMEOUT_MS = 15_000;

const BUSY = () => AppError.conflict("SHORTAGE_BUSY", "This meal is being changed right now. Try again");
const NOT_FOUND = () => AppError.notFound("Shortage not found");

const shortageSelect = {
  id: true,
  date: true,
  mealTypeId: true,
  itemNames: true,
  status: true,
  createdAt: true,
  decidedAt: true,
  targetCount: true,
  mealType: { select: { name: true } },
  reporter: { select: { name: true } },
  decider: { select: { name: true } },
} as const;

function viewOf(r: Prisma.MealShortageGetPayload<{ select: typeof shortageSelect }>, notices: ShortageView["notices"]): ShortageView {
  return {
    id: r.id,
    date: fromDbDate(r.date),
    mealTypeId: r.mealTypeId,
    mealName: r.mealType.name,
    itemNames: r.itemNames,
    status: r.status,
    reportedByName: r.reporter.name,
    reportedAt: r.createdAt.toISOString(),
    decidedByName: r.decider?.name ?? null,
    decidedAt: r.decidedAt?.toISOString() ?? null,
    targetCount: r.targetCount,
    notices,
  };
}

export interface ShortageOptions extends MenuTxOptions {
  closures?: ClosureLookup;
  /** Whether a WhatsApp provider is connected (default false: nothing is sent). */
  deliveryEnabled?: DeliveryFlag;
}

/**
 * "waiting": students expected for this meal (billing on: scheduled and not skipped, or an extra-meal order; billing
 * off: every meal-eligible student) who have not collected it. The one definition used both to send and to show who
 * must be told in person.
 */
function expectedNotCollected(messId: string, date: string, mealTypeId: string): Prisma.Sql {
  return Prisma.sql`
    WITH eligible AS (
      SELECT id, display_name, whatsapp_confirmed_at, whatsapp_opted_out_at FROM mess_members
       WHERE mess_id = ${messId}::uuid AND ${MEAL_ELIGIBLE_SQL}
    ), billing AS (
      SELECT EXISTS (SELECT 1 FROM billing_policies WHERE mess_id = ${messId}::uuid AND effective_from <= ${date}::date) AS enabled
    ), adj AS (
      SELECT member_id, kind FROM meal_adjustments
       WHERE mess_id = ${messId}::uuid AND date = ${date}::date AND meal_type_id = ${mealTypeId}::uuid AND cancelled_at IS NULL
    ), scheduled AS (
      SELECT DISTINCT s.member_id FROM subscriptions s
        JOIN billing_plan_version_meals m ON m.mess_id = s.mess_id AND m.plan_version_id = s.plan_version_id
       WHERE s.mess_id = ${messId}::uuid AND m.meal_type_id = ${mealTypeId}::uuid
         AND subscription_dates(s.starts_on, s.ends_on) @> ${date}::date
         AND (m.weekdays::int & (1 << (extract(isodow FROM ${date}::date)::int - 1))) <> 0
    ), waiting AS (
      SELECT e.* FROM eligible e
       WHERE (NOT (SELECT enabled FROM billing)
              OR (e.id IN (SELECT member_id FROM scheduled) AND e.id NOT IN (SELECT member_id FROM adj WHERE kind = 'SKIP'))
              OR e.id IN (SELECT member_id FROM adj WHERE kind = 'EXTRA_MEAL'))
         AND NOT EXISTS (
           SELECT 1 FROM meal_collections c
            WHERE c.mess_id = ${messId}::uuid AND c.member_id = e.id AND c.date = ${date}::date AND c.meal_type_id = ${mealTypeId}::uuid
              AND NOT EXISTS (SELECT 1 FROM meal_collection_voids v WHERE v.mess_id = c.mess_id AND v.collection_id = c.id))
    )`;
}

export function createShortageService(prisma: PrismaClient, options: ShortageOptions = {}) {
  assertClockSeamAllowed(options);
  const closures = options.closures ?? createClosureLookup(prisma);

  async function inTx<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await prisma.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = ${LOCK_TIMEOUT_MS}`);
          return work(tx);
        },
        { timeout: TX_TIMEOUT_MS },
      );
    } catch (err) {
      if (isLockTimeout(err)) throw BUSY();
      throw err;
    }
  }

  async function clockOf(db: Tx | PrismaClient, messId: string) {
    const mess = await db.mess.findUniqueOrThrow({ where: { id: messId }, select: { timeZone: true, status: true } });
    return { ...(await readClock(db, mess.timeZone, options)), timeZone: mess.timeZone, status: mess.status };
  }

  /** The meal must be published, not closed, and its collection not over (`now` before window end + 30 min). */
  async function assertMealServable(tx: Tx, messId: string, date: string, mealTypeId: string, now: Date) {
    const key = dayMealKey(date, mealTypeId);
    const current = (await versionsOf(tx, messId, date, date)).get(key);
    if (!current || current.state !== "PUBLISHED") throw AppError.conflict("MEAL_NOT_PUBLISHED", "This meal has no published menu");
    if (closureCovers((await closures.forDates(messId, [date], tx)).get(date), mealTypeId)) throw AppError.conflict("MEAL_CLOSED", "This meal is closed");
    const window = (await windowsOf(tx, messId, date, date, false)).get(key);
    if (!window) throw AppError.conflict("MEAL_NOT_AVAILABLE", "This meal has no service time");
    if (positionInWindow(now, window) === "AFTER") throw AppError.conflict("MEAL_OVER", "Collection for this meal is over");
    return current;
  }

  async function noticeCounts(messId: string, ids: string[]): Promise<Map<string, Record<WhatsAppMessageStatus, number>>> {
    const out = new Map<string, Record<WhatsAppMessageStatus, number>>();
    if (ids.length === 0) return out;
    const grouped = await prisma.whatsAppMessage.groupBy({ by: ["shortageId", "status"], where: { messId, shortageId: { in: ids } }, _count: { _all: true } });
    for (const id of ids) out.set(id, Object.fromEntries(WHATSAPP_MESSAGE_STATUSES.map((s) => [s, 0])) as Record<WhatsAppMessageStatus, number>);
    for (const g of grouped) if (g.shortageId) out.get(g.shortageId)![g.status] = g._count._all;
    return out;
  }

  async function list(tenant: TenantContext, date: string | undefined, withNotices: boolean): Promise<ShortageListResponse> {
    const clock = await clockOf(prisma, tenant.messId);
    const day = date ?? clock.businessDate;
    const rows = await prisma.mealShortage.findMany({ where: { messId: tenant.messId, date: toDbDate(day) }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: shortageSelect });
    const counts = withNotices ? await noticeCounts(tenant.messId, rows.filter((r) => r.status === "AUTHORIZED").map((r) => r.id)) : new Map();
    return { deliveryEnabled: await resolveDelivery(options.deliveryEnabled, tenant.messId), date: day, timeZone: clock.timeZone, items: rows.map((r) => viewOf(r, counts.get(r.id) ?? null)) };
  }

  /** Messwala only: who has not collected and was not sent a message. Names only. */
  async function recipients(tenant: TenantContext, shortageId: string): Promise<ShortageRecipientsResponse> {
    const shortage = await prisma.mealShortage.findFirst({ where: { messId: tenant.messId, id: shortageId }, select: { date: true, mealTypeId: true, status: true } });
    if (!shortage) throw NOT_FOUND();
    if (shortage.status !== "AUTHORIZED") throw AppError.conflict("SHORTAGE_NOT_AUTHORIZED", "Students are listed after you decide to notify them");
    const rows = await prisma.$queryRaw<{ id: string; name: string; reachable: boolean; opted_out: boolean; status: WhatsAppMessageStatus | null }[]>`
      ${expectedNotCollected(tenant.messId, fromDbDate(shortage.date), shortage.mealTypeId)}
      SELECT x.id::text, x.display_name AS name, x.whatsapp_confirmed_at IS NOT NULL AND x.whatsapp_opted_out_at IS NULL AS reachable,
             x.whatsapp_opted_out_at IS NOT NULL AS opted_out, n.status::text AS status
        FROM waiting x
        LEFT JOIN whatsapp_messages n ON n.mess_id = ${tenant.messId}::uuid AND n.member_id = x.id AND n.shortage_id = ${shortageId}::uuid
       ORDER BY x.display_name, x.id`;
    const deliveryEnabled = await resolveDelivery(options.deliveryEnabled, tenant.messId);
    const students: ShortageRecipientsResponse["students"] = [];
    let waiting = 0;
    for (const r of rows) {
      let reason: ShortageRecipientsResponse["students"][number]["reason"] | null = null;
      if (r.status === "SENT" || r.status === "DELIVERED" || r.status === "READ") continue;
      if (r.status === "FAILED") reason = "FAILED";
      else if (r.status === "UNCERTAIN") reason = "UNCERTAIN";
      else if (r.status === "TEMPLATE_REQUIRED") reason = "TEMPLATE_REQUIRED";
      else if (r.opted_out) reason = "OPTED_OUT";
      else if (!r.reachable) reason = "NO_WHATSAPP";
      else if (r.status === "QUEUED" || r.status === "SENDING") {
        if (deliveryEnabled) waiting += 1;
        else reason = "DELIVERY_OFF";
      } else reason = "NOT_SENT";
      if (reason) students.push({ memberId: r.id, studentName: r.name, reason });
    }
    return { deliveryEnabled, students, waiting };
  }

  async function decide(tenant: TenantContext, shortageId: string, actor: Actor, authorize: boolean): Promise<ShortageView> {
    const found = await prisma.mealShortage.findFirst({ where: { messId: tenant.messId, id: shortageId }, select: { date: true, mealTypeId: true } });
    if (!found) throw NOT_FOUND();
    const date = fromDbDate(found.date);
    await inTx(async (tx) => {
      // The meal lock first (L0 → L1 → L2, as every collection), then the shortage row.
      await lockMealSlot(tx, tenant.messId, date, found.mealTypeId);
      const [row] = await tx.$queryRaw<{ status: string }[]>`SELECT status::text FROM meal_shortages WHERE mess_id = ${tenant.messId}::uuid AND id = ${shortageId}::uuid FOR UPDATE`;
      if (!row) throw NOT_FOUND();
      if (row.status !== "REPORTED") throw AppError.conflict("SHORTAGE_ALREADY_DECIDED", "This shortage has already been decided");
      const clock = await clockOf(tx, tenant.messId);
      if (!authorize) {
        await tx.mealShortage.update({ where: { id: shortageId }, data: { status: "DISMISSED", decidedBy: actor.userId, decidedAt: clock.now } });
        await recordAudit(tx, { action: "shortage.dismissed", actorUserId: actor.userId, messId: tenant.messId, targetType: "meal_shortage", targetId: shortageId, ipAddress: actor.ipAddress });
        return;
      }
      if (clock.status === "SUSPENDED") throw AppError.messNotActive();
      await assertMealServable(tx, tenant.messId, date, found.mealTypeId, clock.now);
      const targets = await tx.$queryRaw<{ id: string }[]>`
        ${expectedNotCollected(tenant.messId, date, found.mealTypeId)}
        SELECT x.id::text FROM waiting x
         WHERE x.whatsapp_confirmed_at IS NOT NULL AND x.whatsapp_opted_out_at IS NULL
         ORDER BY x.id`;
      if (targets.length > 0) {
        await tx.whatsAppMessage.createMany({
          data: targets.map((t) => ({
            messId: tenant.messId,
            memberId: t.id,
            kind: "SHORTAGE_NOTICE" as const,
            shortageId,
            date: toDbDate(date),
            mealTypeId: found.mealTypeId,
            dedupeKey: `shortage:${shortageId}:${t.id}`,
            nextAttemptAt: clock.now,
            createdAt: clock.now,
          })),
          skipDuplicates: true,
        });
      }
      await tx.mealShortage.update({ where: { id: shortageId }, data: { status: "AUTHORIZED", decidedBy: actor.userId, decidedAt: clock.now, targetCount: targets.length } });
      await recordAudit(tx, {
        action: "shortage.authorized",
        actorUserId: actor.userId,
        messId: tenant.messId,
        targetType: "meal_shortage",
        targetId: shortageId,
        metadata: { date, mealTypeId: found.mealTypeId, targetCount: targets.length },
        ipAddress: actor.ipAddress,
      });
    });
    const row = await prisma.mealShortage.findUniqueOrThrow({ where: { id: shortageId }, select: shortageSelect });
    return viewOf(row, authorize ? ((await noticeCounts(tenant.messId, [shortageId])).get(shortageId) ?? null) : null);
  }

  return {
    recipients,
    /** Kitchen: report a shortage of one of TODAY's meals (the kitchen's own mess, from its membership). */
    async report(tenant: TenantContext, input: { mealTypeId: string; itemNames: string[] }, actor: Actor): Promise<ShortageView> {
      const id = await inTx(async (tx) => {
        const clock = await clockOf(tx, tenant.messId);
        const date = clock.businessDate;
        await lockMealSlot(tx, tenant.messId, date, input.mealTypeId);
        const type = await tx.mealType.findFirst({ where: { messId: tenant.messId, id: input.mealTypeId }, select: { id: true } });
        if (!type) throw AppError.notFound("Meal not found");
        const current = await assertMealServable(tx, tenant.messId, date, input.mealTypeId, clock.now);
        // Only names of the meal's published items, in their published spelling (D14: no free text reaches students).
        const items = await tx.publishedMealItem.findMany({ where: { messId: tenant.messId, publishedMealId: current.id }, select: { name: true }, orderBy: { position: "asc" } });
        const byKey = new Map(items.map((i) => [i.name.trim().toLowerCase(), i.name]));
        const names: string[] = [];
        for (const n of input.itemNames) {
          const canonical = byKey.get(n.trim().toLowerCase());
          if (!canonical) throw new AppError(400, "UNKNOWN_ITEM", "Choose items from the published menu", { item: n });
          if (!names.includes(canonical)) names.push(canonical);
        }
        const open = await tx.mealShortage.findFirst({ where: { messId: tenant.messId, date: toDbDate(date), mealTypeId: input.mealTypeId, status: "REPORTED" }, select: { id: true } });
        if (open) throw new AppError(409, "SHORTAGE_ALREADY_REPORTED", "A shortage of this meal is already waiting for the messwala", { shortageId: open.id });
        const created = await tx.mealShortage.create({
          data: { messId: tenant.messId, date: toDbDate(date), mealTypeId: input.mealTypeId, publishedMealId: current.id, itemNames: names, reportedBy: actor.userId, createdAt: clock.now },
          select: { id: true },
        });
        await recordAudit(tx, {
          action: "shortage.reported",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "meal_shortage",
          targetId: created.id,
          metadata: { date, mealTypeId: input.mealTypeId, publishedMealId: current.id, items: names.length },
          ipAddress: actor.ipAddress,
        });
        return created.id;
      });
      return viewOf(await prisma.mealShortage.findUniqueOrThrow({ where: { id }, select: shortageSelect }), null);
    },

    /** Kitchen: today's reports and whether they were decided (no notice figures). */
    kitchenList: (tenant: TenantContext) => list(tenant, undefined, false),
    /** Messwala: one date's shortages, with notice counts by delivery status. */
    list: (tenant: TenantContext, date?: string) => list(tenant, date, true),
    authorize: (tenant: TenantContext, shortageId: string, actor: Actor) => decide(tenant, shortageId, actor, true),
    dismiss: (tenant: TenantContext, shortageId: string, actor: Actor) => decide(tenant, shortageId, actor, false),
  };
}

export type ShortageService = ReturnType<typeof createShortageService>;
