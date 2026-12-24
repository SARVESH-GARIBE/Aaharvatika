import { createHash } from "node:crypto";
import {
  RECIPIENT_GROUPS,
  WHATSAPP_MESSAGE_STATUSES,
  type AnnouncementKind,
  type AnnouncementListResponse,
  type AnnouncementPreviewResponse,
  type AnnouncementRecipient,
  type AnnouncementView,
  type RecipientGroup,
  type SendAnnouncementRequest,
  type WhatsAppMessageStatus,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { lockMealSlot } from "../billing/periods.js";
import { createClosureLookup } from "../closures/closure-lookup.js";
import { closureCovers, positionInWindow } from "../meals/domain.js";
import { dayMealKey } from "../menus/domain/days.js";
import { fromDbDate, toDbDate, versionsOf, windowsOf } from "../menus/menu-read.js";
import { assertClockSeamAllowed, readClock, type MenuTxOptions } from "../menus/menu-tx.js";
import type { Actor } from "../mess/mess.service.js";
import { MEAL_ELIGIBLE_SQL } from "../students/eligibility.js";
import { hasOpenWindow, SESSION_WINDOW_MS } from "../whatsapp/session-window.js";
import { resolveDelivery, type DeliveryFlag } from "../whatsapp/whatsapp.service.js";

/**
 * Notifications a messwala writes and confirms. Recipients are computed here from the mess's current records, with the
 * same definitions the shortage notice and meal collection use:
 *
 *   entitled  a plan of theirs covers this meal on this date and it is not skipped, or a live extra-meal order.
 *             With billing off, every meal-eligible student (the existing D3 rule).
 *   excluded  already collected; skipped; no plan, or a plan without this meal; the meal is closed.
 *   review    a collection was recorded and then cancelled: the messwala decides.
 *
 * There is no student attendance record, and none is assumed: nobody is classed as absent.
 *
 * Nothing is sent without the digest of the preview the messwala saw; it is recomputed under the meal lock, so a
 * collection or an opt-out in between makes the confirmation stale. The queued message is checked once more when sent.
 */

type Db = Prisma.TransactionClient | PrismaClient;
interface Spec {
  kind: AnnouncementKind;
  date: string | null;
  mealTypeId: string | null;
  message: string;
  includeReview: boolean;
}

/** A closed meal is the subject of these, not a reason to stay silent. */
export const ABOUT_CLOSED_MEALS: ReadonlySet<string> = new Set(["MEAL_CANCELLED", "ALTERNATIVE_MEAL"]);
const SAME_CONTENT_MINUTES = 10;

const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const shortDay = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
/** What a student reads after the mess's name. One line: WhatsApp templates take no line breaks. */
export function announcementText(a: { date: string | null; mealName: string | null; message: string }): string {
  return `${a.mealName && a.date ? `${a.mealName}, ${shortDay(a.date)}: ` : ""}${a.message.replace(/\s+/g, " ").trim()}`;
}

export interface AnnouncementOptions extends MenuTxOptions {
  deliveryEnabled?: DeliveryFlag;
  /** Whether an approved template is named in the server's settings for these notifications. */
  templateConfigured?: boolean;
}

export function createAnnouncementService(prisma: PrismaClient, options: AnnouncementOptions = {}) {
  assertClockSeamAllowed(options);
  const closures = createClosureLookup(prisma);

  async function compute(db: Db, messId: string, spec: Spec) {
    const mess = await db.mess.findUniqueOrThrow({ where: { id: messId }, select: { name: true, timeZone: true, status: true } });
    const clock = await readClock(db, mess.timeZone, options);
    const warnings: string[] = [];
    const { date, mealTypeId } = spec;
    let mealName: string | null = null;
    let closed = false;
    let billing = true;
    if (date && mealTypeId) {
      const meal = await db.mealType.findFirst({ where: { messId, id: mealTypeId }, select: { name: true } });
      if (!meal) throw AppError.notFound("Meal not found");
      mealName = meal.name;
      if (date < clock.businessDate) throw new AppError(400, "PAST_DATE", "Choose today or a later date");
      const key = dayMealKey(date, mealTypeId);
      closed = closureCovers((await closures.forDates(messId, [date], db as Prisma.TransactionClient)).get(date), mealTypeId);
      const published = (await versionsOf(db, messId, date, date)).get(key)?.state === "PUBLISHED";
      const window = (await windowsOf(db, messId, date, date, false)).get(key);
      billing = (await db.billingPolicy.count({ where: { messId, effectiveFrom: { lte: toDbDate(date) } } })) > 0;
      if (!published) warnings.push("No menu is published for this meal.");
      // Students may already have been told about this meal: say so, so they are not told twice.
      const sameDay = { messId, date: toDbDate(date), mealTypeId };
      const earlier =
        (await db.announcement.count({ where: { ...sameDay, kind: spec.kind } })) +
        (spec.kind === "FOOD_SHORTAGE" ? await db.mealShortage.count({ where: { ...sameDay, status: "AUTHORIZED" } }) : 0);
      if (earlier) warnings.push("A notice of this kind has already gone out for this meal. Check the history before sending another.");
      if (window && positionInWindow(clock.now, window) === "AFTER") warnings.push("Collection for this meal is already over.");
      if (closed && !ABOUT_CLOSED_MEALS.has(spec.kind)) warnings.push("This meal is closed, so nobody is sent a meal message.");
      if (!billing) warnings.push("Meal plans are not set up, so every active student counts as expected: the same rule meal passes and collection use. Confirm this before sending.");
      if (spec.kind === "MEAL_CANCELLED" && !closed) warnings.push("The meal is NOT closed: this message does not cancel it, and students can still collect. Close the meal to cancel it.");
    }

    const on = date ?? clock.businessDate;
    const slot = mealTypeId ?? "00000000-0000-0000-0000-000000000000";
    const rows = await db.$queryRaw<
      { id: string; name: string | null; confirmed: boolean; opted_out: boolean; reachable: boolean; collected: boolean; voided: boolean; skipped: boolean; extra: boolean; scheduled: boolean; has_plan: boolean }[]
    >`
      WITH eligible AS (
        SELECT id, user_id, display_name, whatsapp_confirmed_at, whatsapp_opted_out_at FROM mess_members
         WHERE mess_id = ${messId}::uuid AND ${MEAL_ELIGIBLE_SQL}
      ), col AS (
        SELECT c.member_id, bool_or(v.id IS NULL) AS live FROM meal_collections c
          LEFT JOIN meal_collection_voids v ON v.mess_id = c.mess_id AND v.collection_id = c.id
         WHERE c.mess_id = ${messId}::uuid AND c.date = ${on}::date AND c.meal_type_id = ${slot}::uuid
         GROUP BY c.member_id
      ), adj AS (
        SELECT member_id, kind::text AS kind FROM meal_adjustments
         WHERE mess_id = ${messId}::uuid AND date = ${on}::date AND meal_type_id = ${slot}::uuid AND cancelled_at IS NULL
      ), subs AS (
        SELECT s.member_id,
               bool_or(EXISTS (SELECT 1 FROM billing_plan_version_meals m
                                WHERE m.mess_id = s.mess_id AND m.plan_version_id = s.plan_version_id AND m.meal_type_id = ${slot}::uuid
                                  AND (m.weekdays::int & (1 << (extract(isodow FROM ${on}::date)::int - 1))) <> 0)) AS covers
          FROM subscriptions s
         WHERE s.mess_id = ${messId}::uuid AND subscription_dates(s.starts_on, s.ends_on) @> ${on}::date
         GROUP BY s.member_id
      )
      SELECT e.id::text, e.display_name AS name,
             e.whatsapp_confirmed_at IS NOT NULL AS confirmed,
             e.whatsapp_opted_out_at IS NOT NULL AS opted_out,
             (u.status = 'ACTIVE' AND u.phone IS NOT NULL) AS reachable,
             COALESCE(col.live, false) AS collected,
             col.member_id IS NOT NULL AND NOT col.live AS voided,
             EXISTS (SELECT 1 FROM adj WHERE adj.member_id = e.id AND adj.kind = 'SKIP') AS skipped,
             EXISTS (SELECT 1 FROM adj WHERE adj.member_id = e.id AND adj.kind = 'EXTRA_MEAL') AS extra,
             COALESCE(subs.covers, false) AS scheduled,
             subs.member_id IS NOT NULL AS has_plan
        FROM eligible e
        JOIN users u ON u.id = e.user_id
        LEFT JOIN col ON col.member_id = e.id
        LEFT JOIN subs ON subs.member_id = e.id
       ORDER BY lower(e.display_name), e.id`;

    const groupOf = (r: (typeof rows)[number]): RecipientGroup => {
      if (mealTypeId) {
        if (r.collected) return "COLLECTED";
        if (r.skipped) return "SKIPPED";
        if (billing && !r.extra && !r.scheduled) return r.has_plan ? "NOT_ENTITLED" : "NO_PLAN";
        if (closed && !ABOUT_CLOSED_MEALS.has(spec.kind)) return "MEAL_CANCELLED";
      }
      if (r.opted_out) return "OPTED_OUT";
      if (!r.confirmed || !r.reachable) return "NO_WHATSAPP";
      return mealTypeId && r.voided ? "REVIEW" : "SEND";
    };
    const students: AnnouncementRecipient[] = rows.map((r) => ({ memberId: r.id, studentName: r.name ?? "", group: groupOf(r) }));
    const counts = Object.fromEntries(RECIPIENT_GROUPS.map((g) => [g, 0])) as Record<RecipientGroup, number>;
    for (const s of students) counts[s.group] += 1;
    const targets = students.filter((s) => s.group === "SEND" || (spec.includeReview && s.group === "REVIEW")).map((s) => s.memberId);
    const text = announcementText({ date, mealName, message: spec.message });
    const digest = sha([spec.kind, date, mealTypeId, text, spec.includeReview, [...targets].sort()]);
    return { mess, clock, mealName, students, counts, targets, warnings, text, digest, plansConfigured: billing, mealClosed: closed };
  }

  async function views(messId: string, where: Prisma.AnnouncementWhereInput): Promise<AnnouncementView[]> {
    const rows = await prisma.announcement.findMany({
      where: { ...where, messId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 20,
      include: { mealType: { select: { name: true } }, creator: { select: { name: true } } },
    });
    const grouped = await prisma.whatsAppMessage.groupBy({ by: ["announcementId", "status"], where: { messId, announcementId: { in: rows.map((r) => r.id) } }, _count: { _all: true } });
    return rows.map((r) => {
      const snapshot = r.snapshot as { activeStudents: number; students: { group: RecipientGroup }[] };
      const deliveries = Object.fromEntries(WHATSAPP_MESSAGE_STATUSES.map((s) => [s, 0])) as Record<WhatsAppMessageStatus, number>;
      for (const g of grouped) if (g.announcementId === r.id) deliveries[g.status] = g._count._all;
      const counts = Object.fromEntries(RECIPIENT_GROUPS.map((g) => [g, snapshot.students.filter((s) => s.group === g).length])) as Record<RecipientGroup, number>;
      return {
        id: r.id,
        kind: r.kind as AnnouncementKind,
        date: r.date ? fromDbDate(r.date) : null,
        mealName: r.mealType?.name ?? null,
        message: r.message,
        sentByName: r.creator.name,
        createdAt: r.createdAt.toISOString(),
        activeStudents: snapshot.activeStudents,
        targetCount: r.targetCount,
        counts,
        deliveries,
      };
    });
  }

  return {
    async preview(tenant: TenantContext, spec: Spec): Promise<AnnouncementPreviewResponse> {
      const c = await compute(prisma, tenant.messId, spec);
      const phones = await prisma.messMember.findMany({ where: { messId: tenant.messId, id: { in: c.targets } }, select: { user: { select: { phone: true } } } });
      const open = await Promise.all(phones.map((p) => hasOpenWindow(prisma, tenant.messId, p.user.phone!, c.clock.now)));
      const outsideWindow = open.filter((x) => !x).length;
      const templateConfigured = options.templateConfigured ?? false;
      if (outsideWindow && !templateConfigured) {
        c.warnings.push(`${outsideWindow} of these have not written in the last ${SESSION_WINDOW_MS / 3_600_000} hours and no approved template is set up: they will show "Template required" and receive nothing.`);
      }
      return {
        deliveryEnabled: await resolveDelivery(options.deliveryEnabled, tenant.messId),
        activeStudents: c.students.length,
        counts: c.counts,
        students: c.students,
        messageText: `${c.mess.name}: ${c.text}`,
        warnings: c.warnings,
        digest: c.digest,
        plansConfigured: c.plansConfigured,
        mealClosed: c.mealClosed,
        templateConfigured,
        outsideWindow,
      };
    },

    async send(tenant: TenantContext, input: Spec & { confirmAllStudents: boolean; digest: string; requestId: string; shortageReportId: SendAnnouncementRequest["shortageReportId"] }, actor: Actor): Promise<{ announcement: AnnouncementView; replayed: boolean }> {
      const { messId } = tenant;
      const repeated = async () => (await views(messId, { requestId: input.requestId }))[0];
      const earlier = await repeated();
      if (earlier) return { announcement: earlier, replayed: true };
      if (input.shortageReportId && !(await prisma.shortageReport.count({ where: { messId, id: input.shortageReportId } }))) throw AppError.notFound("Report not found");
      const contentHash = sha([input.kind, input.date, input.mealTypeId, announcementText({ date: null, mealName: null, message: input.message })]);
      try {
        const id = await prisma.$transaction(
          async (tx) => {
            // The meal lock every collection takes, so none lands between the count and the queue.
            if (input.date && input.mealTypeId) await lockMealSlot(tx, messId, input.date, input.mealTypeId);
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${messId}:${contentHash}`}, 0))`;
            const c = await compute(tx, messId, input);
            if (c.mess.status === "SUSPENDED") throw AppError.messNotActive();
            const recent = await tx.announcement.count({ where: { messId, contentHash, createdAt: { gt: new Date(c.clock.now.getTime() - SAME_CONTENT_MINUTES * 60_000) } } });
            if (recent) throw AppError.conflict("ALREADY_SENT", "This message was sent a few minutes ago");
            if (c.digest !== input.digest) throw AppError.conflict("PREVIEW_STALE", "The recipients have changed. Check the list again before sending");
            if (!c.plansConfigured && !input.confirmAllStudents) throw AppError.conflict("PLANS_NOT_CONFIGURED", "Meal plans are not set up. Confirm that every active student should receive this");
            if (c.targets.length === 0) throw AppError.conflict("NO_RECIPIENTS", "Nobody would receive this");
            const created = await tx.announcement.create({
              data: {
                messId,
                kind: input.kind,
                date: input.date ? toDbDate(input.date) : null,
                mealTypeId: input.mealTypeId,
                message: input.message,
                shortageReportId: input.shortageReportId ?? null,
                requestId: input.requestId,
                contentHash,
                snapshot: { activeStudents: c.students.length, students: c.students.map((s) => ({ memberId: s.memberId, group: s.group })) },
                targetCount: c.targets.length,
                createdBy: actor.userId,
                createdAt: c.clock.now,
              },
              select: { id: true },
            });
            await tx.whatsAppMessage.createMany({
              data: c.targets.map((memberId) => ({
                messId,
                memberId,
                kind: "ANNOUNCEMENT" as const,
                announcementId: created.id,
                date: input.date ? toDbDate(input.date) : null,
                mealTypeId: input.mealTypeId,
                dedupeKey: `announce:${created.id}:${memberId}`,
                nextAttemptAt: c.clock.now,
                createdAt: c.clock.now,
              })),
            });
            await recordAudit(tx, {
              action: "announcement.sent",
              actorUserId: actor.userId,
              messId,
              targetType: "announcement",
              targetId: created.id,
              metadata: { kind: input.kind, date: input.date, mealTypeId: input.mealTypeId, targetCount: c.targets.length },
              ipAddress: actor.ipAddress,
            });
            return created.id;
          },
          { timeout: 15_000 },
        );
        return { announcement: (await views(messId, { id }))[0]!, replayed: false };
      } catch (err) {
        // The same confirmation twice at once: the loser returns what the winner created.
        const other = await repeated();
        if (other) return { announcement: other, replayed: true };
        throw err;
      }
    },

    async list(tenant: TenantContext): Promise<AnnouncementListResponse> {
      return { deliveryEnabled: await resolveDelivery(options.deliveryEnabled, tenant.messId), items: await views(tenant.messId, {}) };
    },
  };
}

export type AnnouncementService = ReturnType<typeof createAnnouncementService>;
