import {
  recordMealAdjustmentRequestSchema,
  type CreateMealAlternativeRequest,
  type DecideMealRequestRequest,
  type KitchenMealRequestListResponse,
  type MealAlternativeView,
  type MealRequestKind,
  type MealRequestListResponse,
  type MealRequestStatus,
  type MealRequestView,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { createAdjustmentService } from "../billing/adjustment.service.js";
import type { BillingOptions } from "../billing/billing-tx.js";
import { rupees } from "../whatsapp/info-text.js";
import { createClosureLookup } from "../closures/closure-lookup.js";
import { closureCovers, positionInWindow } from "../meals/domain.js";
import { addDays } from "../menus/domain/calendar.js";
import { dayMealKey } from "../menus/domain/days.js";
import { fromDbDate, toDbDate, versionsOf, windowsOf } from "../menus/menu-read.js";
import { readClock } from "../menus/menu-tx.js";
import type { Actor } from "../mess/mess.service.js";
import { newInviteCode } from "../whatsapp/domain.js";

/**
 * A student's own requests: skip a meal, an extra meal, a pre-approved alternative, or something that needs the
 * messwala. The student and the mess always come from the verified sender, never from the message.
 *
 *  propose   checks today's rules and stores one request waiting for "YES <code>". Nothing else changes.
 *  claim     inside the webhook transaction: the matching code is taken once.
 *  execute   re-checks and does it: skips and extra meals through the SAME meal-adjustment service (and rules) the
 *            messwala uses; an approved alternative is accepted; anything else waits for the messwala.
 *  decide    the messwala approves or rejects, and the student is queued a message.
 *
 * CANCEL_SKIP and CANCEL_EXTRA take back a skip or extra meal the student made themselves, under the same cutoff and
 * cycle rules as the panel, never with a late override. The adjustment to cancel is fixed when the question is asked.
 */
export const MEAL_REQUEST_TTL_MINUTES = 10;
/** Requests of one student that may wait for the messwala at once. */
export const MAX_PENDING_REQUESTS = 3;

type Db = Prisma.TransactionClient | PrismaClient;

const dayLabel = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const clean = (s: string) => s.replace(/[\p{Cc}\p{Cf}*_~`]/gu, "").replace(/\s+/g, " ").trim();

/** Why the existing adjustment rules said no, in a student's words. */
const REFUSALS: Record<string, string> = {
  BILLING_NOT_ENABLED: "Meal plans are not set up at this mess, so this can't be recorded here. Please tell the mess.",
  NOT_SCHEDULED: "Your plan does not include that meal on that day, so there is nothing to skip.",
  ALREADY_COVERED: "Your plan already includes that meal.",
  ALREADY_SKIPPED: "You have already skipped that meal.",
  ALREADY_ORDERED: "You have already ordered that extra meal.",
  OVERRIDE_REASON_REQUIRED: "The deadline for that meal has passed.",
  MEAL_CLOSED: "The mess is closed for that meal.",
  NO_SERVICE_TIME: "That meal has no service time on that day.",
  CYCLE_CLOSED: "That month's bill is already closed.",
  ITEM_ARCHIVED: "That item is no longer offered.",
  ITEM_NOT_APPLICABLE: "That item is not offered for this meal.",
  NOT_PUBLISHED: "The menu for that meal is not published.",
  MEAL_OVER: "That meal is already over.",
  ALREADY_COLLECTED: "You have already collected that meal.",
  NOT_ENTITLED: "You are not down for that meal, so it can't be customised. You can ask for an extra meal.",
  LIMIT_REACHED: "That option is fully taken for that meal.",
  ALREADY_REQUESTED: "You have already asked for that.",
  TOO_MANY_PENDING: "You already have requests waiting for the messwala. Please wait for an answer.",
  OPTION_GONE: "That option is no longer offered.",
  ACCESS_ENDED: "Your access to this mess has changed.",
  NOTHING_TO_CANCEL: "There is nothing of that kind to cancel for that meal.",
  NOT_YOURS_TO_CANCEL: "The mess recorded that for you. Please ask at the mess to change it.",
  ALREADY_CANCELLED: "That has already been cancelled.",
  CYCLE_NOT_OPEN: "That month's bill is already closed.",
  MEAL_UNCLEAR: "Which meal? Send SKIP LUNCH, or SKIP DINNER TOMORROW (use the meal's name; add TOMORROW for tomorrow).",
  WISH_MISSING: "What would you like changed? Send for example: CUSTOMIZE LUNCH no onion.",
};
export const refusalText = (code: string) => REFUSALS[code] ?? "That could not be done.";

export interface Proposal {
  kind: MealRequestKind;
  date: string;
  mealTypeId: string;
  itemId?: string | null;
  request?: string | null;
  /** CANCEL_SKIP and CANCEL_EXTRA: the skip or extra meal to take back. */
  adjustmentId?: string | null;
}

export interface MealState {
  billing: boolean;
  closed: boolean;
  closureReason: string | null;
  published: boolean;
  over: boolean;
  collected: boolean;
  skipped: boolean;
  /** Down for this meal: by plan or an extra-meal order (everyone, with billing off), and not skipped. */
  entitled: boolean;
  scheduled: boolean;
}

type Who = { messId: string; memberId: string; userId: string; messName: string };

export function createMealRequestService(prisma: PrismaClient, options: BillingOptions = {}) {
  const adjustments = createAdjustmentService(prisma, options);
  const closures = createClosureLookup(prisma);

  const tenantOf = (messId: string, memberId: string): TenantContext => ({ messId, membershipId: memberId, role: "STUDENT", permissions: [] });

  async function mealState(db: Db, messId: string, memberId: string, date: string, mealTypeId: string): Promise<MealState> {
    const { now } = await readClock(db, "UTC", options);
    const day = (await closures.forDates(messId, [date], db as Prisma.TransactionClient)).get(date);
    const closed = closureCovers(day, mealTypeId);
    const published = (await versionsOf(db, messId, date, date)).get(dayMealKey(date, mealTypeId))?.state === "PUBLISHED";
    const window = (await windowsOf(db, messId, date, date, false)).get(dayMealKey(date, mealTypeId));
    const billing = (await db.billingPolicy.count({ where: { messId, effectiveFrom: { lte: toDbDate(date) } } })) > 0;
    const [row] = await db.$queryRaw<{ collected: boolean; skipped: boolean; extra: boolean; scheduled: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM meal_collections c WHERE c.mess_id = ${messId}::uuid AND c.member_id = ${memberId}::uuid AND c.date = ${date}::date AND c.meal_type_id = ${mealTypeId}::uuid
                        AND NOT EXISTS (SELECT 1 FROM meal_collection_voids v WHERE v.mess_id = c.mess_id AND v.collection_id = c.id)) AS collected,
             EXISTS (SELECT 1 FROM meal_adjustments a WHERE a.mess_id = ${messId}::uuid AND a.member_id = ${memberId}::uuid AND a.date = ${date}::date AND a.meal_type_id = ${mealTypeId}::uuid AND a.kind::text = 'SKIP' AND a.cancelled_at IS NULL) AS skipped,
             EXISTS (SELECT 1 FROM meal_adjustments a WHERE a.mess_id = ${messId}::uuid AND a.member_id = ${memberId}::uuid AND a.date = ${date}::date AND a.meal_type_id = ${mealTypeId}::uuid AND a.kind::text = 'EXTRA_MEAL' AND a.cancelled_at IS NULL) AS extra,
             EXISTS (SELECT 1 FROM subscriptions s JOIN billing_plan_version_meals m ON m.mess_id = s.mess_id AND m.plan_version_id = s.plan_version_id
                      WHERE s.mess_id = ${messId}::uuid AND s.member_id = ${memberId}::uuid AND m.meal_type_id = ${mealTypeId}::uuid AND subscription_dates(s.starts_on, s.ends_on) @> ${date}::date
                        AND (m.weekdays::int & (1 << (extract(isodow FROM ${date}::date)::int - 1))) <> 0) AS scheduled`;
    const r = row!;
    return {
      billing,
      closed,
      closureReason: closed ? (day?.reason ?? null) : null,
      published,
      over: window ? positionInWindow(now, window) === "AFTER" : false,
      collected: r.collected,
      skipped: r.skipped,
      scheduled: r.scheduled,
      entitled: !r.skipped && (!billing || r.scheduled || r.extra),
    };
  }

  const adjustmentInput = (memberId: string, p: { kind: string; date: string; mealTypeId: string; itemId?: string | null }) =>
    recordMealAdjustmentRequestSchema.parse({ memberId, kind: p.kind, date: p.date, mealTypeId: p.mealTypeId, itemId: p.itemId ?? null, requestedVia: "WHATSAPP_MESSAGE", overrideReason: null });

  /** A pre-approved option this wording names, if any. */
  async function matchAlternative(db: Db, messId: string, mealTypeId: string, text: string) {
    // "curd rice instead, please" names the option "Curd rice".
    const wanted = clean(text).toLowerCase().replace(/(?:[\s,.!]+(?:instead|please|pls))+[\s.!]*$/, "");
    const active = await db.mealAlternative.findMany({ where: { messId, mealTypeId, retiredAt: null } });
    return active.find((a) => wanted === a.name.toLowerCase()) ?? null;
  }

  const CANCELS = { CANCEL_SKIP: "SKIP", CANCEL_EXTRA: "EXTRA_MEAL" } as const;
  const isCancel = (kind: string): kind is keyof typeof CANCELS => kind in CANCELS;
  const cancellation = { reason: "Cancelled by the student over WhatsApp", overrideReason: null };

  /** The live skip or extra meal a student is asking to take back, and whether they made it themselves. */
  async function activeAdjustment(db: Db, messId: string, memberId: string, userId: string, p: { kind: keyof typeof CANCELS; date: string; mealTypeId: string }) {
    const found = await db.mealAdjustment.findFirst({
      where: { messId, memberId, date: toDbDate(p.date), mealTypeId: p.mealTypeId, kind: CANCELS[p.kind], cancelledAt: null },
      select: { id: true, recordedBy: true, unitPricePaise: true, itemVersion: { select: { item: { select: { name: true } } } } },
    });
    return found && { ...found, own: found.recordedBy === userId };
  }

  /** null when it may go ahead; otherwise the reason code. The same checks before asking and after YES. */
  async function refusal(db: Db, messId: string, memberId: string, userId: string, p: Proposal & { alternativeId?: string | null }): Promise<string | null> {
    const state = await mealState(db, messId, memberId, p.date, p.mealTypeId);
    if (isCancel(p.kind)) {
      if (state.over) return "MEAL_OVER";
      if (state.collected && p.kind === "CANCEL_EXTRA") return "ALREADY_COLLECTED";
      const found = await activeAdjustment(db, messId, memberId, userId, { kind: p.kind, date: p.date, mealTypeId: p.mealTypeId });
      if (!found || (p.adjustmentId && found.id !== p.adjustmentId)) return "NOTHING_TO_CANCEL";
      if (!found.own) return "NOT_YOURS_TO_CANCEL";
      try {
        await adjustments.checkCancel(tenantOf(messId, memberId), found.id, cancellation, { userId, ipAddress: undefined });
      } catch (err) {
        if (err instanceof AppError) return err.code;
        throw err;
      }
      return null;
    }
    if (state.closed) return "MEAL_CLOSED";
    if (state.over) return "MEAL_OVER";
    if (p.kind === "SKIP" || p.kind === "EXTRA_MEAL") {
      if (state.collected) return "ALREADY_COLLECTED";
      if (p.kind === "EXTRA_MEAL" && !state.published) return "NOT_PUBLISHED";
      try {
        await adjustments.check(tenantOf(messId, memberId), adjustmentInput(memberId, p), { userId, ipAddress: undefined });
      } catch (err) {
        if (err instanceof AppError) return err.code;
        throw err;
      }
      return null;
    }
    if (!state.published) return "NOT_PUBLISHED";
    if (state.collected) return "ALREADY_COLLECTED";
    if (!state.entitled) return "NOT_ENTITLED";
    const same = await db.mealRequest.count({
      where: { messId, memberId, date: toDbDate(p.date), mealTypeId: p.mealTypeId, status: { in: ["PENDING_APPROVAL", "APPROVED"] }, request: { equals: p.request ?? "", mode: "insensitive" } },
    });
    if (same) return "ALREADY_REQUESTED";
    if (p.kind === "ALTERNATIVE") {
      const alternative = await db.mealAlternative.findFirst({ where: { messId, id: p.alternativeId!, retiredAt: null } });
      if (!alternative) return "OPTION_GONE";
      const taken = await db.mealRequest.count({ where: { messId, alternativeId: alternative.id, date: toDbDate(p.date), status: "APPROVED" } });
      if (alternative.dailyLimit !== null && taken >= alternative.dailyLimit) return "LIMIT_REACHED";
    } else if ((await db.mealRequest.count({ where: { messId, memberId, status: "PENDING_APPROVAL" } })) >= MAX_PENDING_REQUESTS) {
      return "TOO_MANY_PENDING";
    }
    return null;
  }

  /** Said only while asking, so an answered request does not still say it needs approval. */
  const NEEDS_APPROVAL = "It is not a pre-approved option, so the messwala must approve it.";
  const prompt = (messName: string, summary: string, code: string, extra = "") =>
    `${messName}: please confirm.\n${summary}${extra ? `\n${extra}` : ""}\n\nReply YES ${code} within ${MEAL_REQUEST_TTL_MINUTES} minutes, or NO. Nothing has changed yet.`;

  function describe(p: Proposal, priceMealName: { meal: string; item: string | null; price: number | null }): string {
    const when = `${priceMealName.meal} on ${dayLabel(p.date)}`;
    if (p.kind === "SKIP") return `SKIP ${when}.`;
    if (p.kind === "CANCEL_SKIP") return `CANCEL your skip of ${when}: you will be down for that meal again.`;
    if (p.kind === "CANCEL_EXTRA") return `CANCEL your extra meal (${priceMealName.item}) for ${when}${priceMealName.price === null ? "" : `: ${rupees(priceMealName.price)} comes off your bill`}.`;
    if (p.kind === "EXTRA_MEAL") return `EXTRA MEAL: ${priceMealName.item} for ${when}${priceMealName.price === null ? "" : `, ${rupees(priceMealName.price)} added to your bill`}.`;
    if (p.kind === "ALTERNATIVE") return `${clean(p.request!)} instead for ${when} (a pre-approved option).`;
    return `Special request for ${when}: "${clean(p.request!)}".`;
  }

  async function recordRefusal(who: Who, input: Proposal, why: string, now: Date): Promise<string> {
    const created = await prisma.mealRequest.create({
      select: { id: true },
      data: { messId: who.messId, memberId: who.memberId, kind: input.kind, status: "REFUSED", date: toDbDate(input.date), mealTypeId: input.mealTypeId, request: input.request ? clean(input.request).slice(0, 200) : null, summary: refusalText(why).slice(0, 400), result: why, createdAt: now, expiresAt: now },
    });
    return created.id;
  }

  async function attempt(who: Who, input: Proposal): Promise<{ text: string; why: string | null; requestId: string | null; now: Date }> {
    const { messId, memberId } = who;
    const alternative = input.kind === "SPECIAL" ? await matchAlternative(prisma, messId, input.mealTypeId, input.request!) : null;
    const p = alternative ? { ...input, kind: "ALTERNATIVE" as const, request: alternative.name, alternativeId: alternative.id } : { ...input, alternativeId: null };
    const why = await refusal(prisma, messId, memberId, who.userId, p);
    if (why) return { text: `${who.messName}: ${refusalText(why)}`, why, requestId: null, now: (await readClock(prisma, "UTC", options)).now };

    const meal = await prisma.mealType.findFirstOrThrow({ where: { messId, id: p.mealTypeId }, select: { name: true } });
    let item: string | null = null;
    let price: number | null = null;
    if (p.kind === "EXTRA_MEAL") {
      item = (await prisma.billingItem.findFirstOrThrow({ where: { messId, id: p.itemId! }, select: { name: true } })).name;
      price = (await adjustments.check(tenantOf(messId, memberId), adjustmentInput(memberId, p), { userId: who.userId, ipAddress: undefined })).unitPricePaise;
    }
    let adjustmentId: string | null = null;
    if (isCancel(p.kind)) {
      const found = (await activeAdjustment(prisma, messId, memberId, who.userId, { kind: p.kind, date: p.date, mealTypeId: p.mealTypeId }))!;
      adjustmentId = found.id;
      item = found.itemVersion?.item.name ?? "extra meal";
      price = found.unitPricePaise === null ? null : Number(found.unitPricePaise);
    }
    const summary = describe(p, { meal: meal.name, item, price }).slice(0, 400);
    const { now } = await readClock(prisma, "UTC", options);
    const code = newInviteCode().slice(0, 4);
    const requestId = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`request:${memberId}`}))::text`;
      await tx.mealRequest.updateMany({ where: { messId, memberId, status: "AWAITING_CONFIRMATION" }, data: { status: "CANCELLED", code: null, result: "SUPERSEDED" } });
      const created = await tx.mealRequest.create({
        select: { id: true },
        data: {
          messId,
          memberId,
          kind: p.kind,
          status: "AWAITING_CONFIRMATION",
          date: toDbDate(p.date),
          mealTypeId: p.mealTypeId,
          itemId: p.itemId ?? null,
          alternativeId: p.alternativeId,
          adjustmentId,
          request: p.request ? clean(p.request).slice(0, 200) : null,
          summary,
          code,
          createdAt: now,
          expiresAt: new Date(now.getTime() + MEAL_REQUEST_TTL_MINUTES * 60_000),
        },
      });
      return created.id;
    });
    if (p.kind !== "SPECIAL") return { text: prompt(who.messName, summary, code), why: null, requestId, now };
    const offered = await prisma.mealAlternative.findMany({ where: { messId, mealTypeId: p.mealTypeId, retiredAt: null }, select: { name: true }, orderBy: { name: "asc" } });
    return { text: prompt(who.messName, summary, code, `${NEEDS_APPROVAL}${offered.length ? ` Pre-approved: ${offered.map((o) => clean(o.name)).join(", ")}.` : ""}`), why: null, requestId, now };
  }

  return {
    mealState,

    /** The text to send now: a confirmation request, or why it can't be asked. Replaces any earlier waiting one. */
    async propose(who: Who, input: Proposal): Promise<string> {
      return (await attempt(who, input)).text;
    },

    /**
     * Like propose, but the outcome is always a request row, so a reply can be queued from it and read when it is sent:
     * a waiting confirmation, or a REFUSED row carrying the reason code. Used by the keyword commands (SKIP, CUSTOMIZE).
     */
    async proposeRecorded(who: Who, input: Proposal): Promise<string> {
      const r = await attempt(who, input);
      return r.requestId ?? recordRefusal(who, input, r.why ?? "", r.now);
    },

    /** A REFUSED request row for something that was never proposed (the meal or the wish was unclear): the reply reads it. */
    async refuseRecorded(who: Who, input: Proposal, why: string): Promise<string> {
      return recordRefusal(who, input, why, (await readClock(prisma, "UTC", options)).now);
    },

    /** The request this student is waiting to confirm or cancel, taken under a row lock. null: nothing is waiting. */
    async claim(tx: Prisma.TransactionClient, now: Date, messId: string, memberId: string, answer: { yes: boolean; code: string | null }): Promise<{ requestId: string; execute: boolean } | null> {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text FROM meal_requests WHERE mess_id = ${messId}::uuid AND member_id = ${memberId}::uuid AND status = 'AWAITING_CONFIRMATION' FOR UPDATE`;
      if (!rows[0]) return null;
      const request = await tx.mealRequest.findUniqueOrThrow({ where: { id: rows[0].id } });
      const set = (data: Prisma.MealRequestUpdateInput) => tx.mealRequest.update({ where: { id: request.id }, data });
      if (request.expiresAt.getTime() <= now.getTime()) await set({ status: "EXPIRED", code: null });
      else if (!answer.yes) await set({ status: "CANCELLED", code: null });
      else if (answer.code === request.code) {
        await set({ status: "EXECUTING", code: null });
        return { requestId: request.id, execute: true };
      }
      // A wrong or missing code changes nothing: the question is shown again.
      return { requestId: request.id, execute: false };
    },

    /** Carries out one claimed request. Never throws for a business refusal. */
    async execute(requestId: string): Promise<void> {
      const request = await prisma.mealRequest.findUniqueOrThrow({ where: { id: requestId }, include: { member: { select: { userId: true } } } });
      if (request.status !== "EXECUTING") return;
      const { messId, memberId } = request;
      const userId = request.member.userId;
      const p = { kind: request.kind as MealRequestKind, date: fromDbDate(request.date), mealTypeId: request.mealTypeId, itemId: request.itemId, request: request.request, alternativeId: request.alternativeId, adjustmentId: request.adjustmentId };
      const refuse = (code: string) => prisma.mealRequest.update({ where: { id: requestId }, data: { status: "REFUSED", result: code.slice(0, 40) } });

      if (isCancel(p.kind)) {
        const why = await refusal(prisma, messId, memberId, userId, p);
        if (why) return void (await refuse(why));
        try {
          await adjustments.cancel(tenantOf(messId, memberId), p.adjustmentId!, cancellation, { userId, ipAddress: undefined });
          await prisma.mealRequest.update({ where: { id: requestId }, data: { status: "DONE" } });
        } catch (err) {
          if (!(err instanceof AppError)) throw err;
          await refuse(err.code);
        }
        return;
      }
      if (p.kind === "SKIP" || p.kind === "EXTRA_MEAL") {
        const why = await refusal(prisma, messId, memberId, userId, p);
        if (why) return void (await refuse(why));
        try {
          const made = await adjustments.record(tenantOf(messId, memberId), adjustmentInput(memberId, p), { userId, ipAddress: undefined });
          await prisma.mealRequest.update({ where: { id: requestId }, data: { status: "DONE", adjustmentId: made.id } });
        } catch (err) {
          if (!(err instanceof AppError)) throw err;
          await refuse(err.code);
        }
        return;
      }
      await prisma.$transaction(async (tx) => {
        // One at a time per option and day, so a daily limit cannot be overrun.
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`alternative:${p.alternativeId ?? memberId}:${p.date}`}))::text`;
        const why = await refusal(tx, messId, memberId, userId, p);
        if (why) return void (await tx.mealRequest.update({ where: { id: requestId }, data: { status: "REFUSED", result: why } }));
        const status = p.kind === "ALTERNATIVE" ? "APPROVED" : "PENDING_APPROVAL";
        await tx.mealRequest.update({ where: { id: requestId }, data: { status } });
        await recordAudit(tx, { action: "meal_request.submitted", actorUserId: userId, messId, targetType: "meal_request", targetId: requestId, metadata: { memberId, kind: p.kind, status, date: p.date, mealTypeId: p.mealTypeId } });
      });
    },

    /** The reply or decision message, built when it is sent. */
    async text(messName: string, requestId: string): Promise<string> {
      const r = await prisma.mealRequest.findUniqueOrThrow({ where: { id: requestId } });
      const note = r.note ? `\nMesswala: ${clean(r.note)}` : "";
      switch (r.status as MealRequestStatus) {
        case "AWAITING_CONFIRMATION":
          return prompt(messName, r.summary, r.code ?? "", r.kind === "SPECIAL" ? NEEDS_APPROVAL : "");
        case "DONE":
          return `${messName}: done.\n${r.summary}`;
        case "PENDING_APPROVAL":
          return `${messName}: sent to the messwala. It is NOT approved yet; you'll be told.\n${r.summary}`;
        case "APPROVED":
          return `${messName}: approved.\n${r.summary}${note}`;
        case "REJECTED":
          return `${messName}: not approved.\n${r.summary}${note}`;
        case "REFUSED":
          return `${messName}: not done. ${refusalText(r.result ?? "")} Nothing was changed.`;
        case "EXPIRED":
          return `${messName}: that request timed out. Nothing was changed. Please ask again.`;
        case "CANCELLED":
          return `${messName}: cancelled. Nothing was changed.`;
        case "EXECUTING":
          return `${messName}: your request is still being processed. Please check again shortly.`;
      }
    },

    async list(tenant: TenantContext): Promise<MealRequestListResponse> {
      const { messId } = tenant;
      const [requests, alternatives] = await Promise.all([
        prisma.mealRequest.findMany({
          // Skips and extra meals are meal adjustments already; unconfirmed questions are nobody's business.
          where: { messId, kind: { in: ["ALTERNATIVE", "SPECIAL"] }, status: { in: ["PENDING_APPROVAL", "APPROVED", "REJECTED"] } },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 100,
          include: { member: { select: { displayName: true } }, mealType: { select: { name: true } } },
        }),
        prisma.mealAlternative.findMany({ where: { messId, retiredAt: null }, include: { mealType: { select: { name: true } } }, orderBy: [{ mealType: { sortOrder: "asc" } }, { name: "asc" }] }),
      ]);
      return {
        requests: requests.map(
          (r): MealRequestView => ({
            id: r.id,
            kind: r.kind as MealRequestKind,
            status: r.status as MealRequestStatus,
            studentName: r.member.displayName ?? "",
            date: fromDbDate(r.date),
            mealName: r.mealType.name,
            request: r.request,
            note: r.note,
            createdAt: r.createdAt.toISOString(),
          }),
        ),
        alternatives: alternatives.map((a): MealAlternativeView => ({ id: a.id, mealTypeId: a.mealTypeId, mealName: a.mealType.name, name: a.name, dailyLimit: a.dailyLimit })),
      };
    },

    /**
     * The kitchen's list: approved changes for today and tomorrow that still apply. A student who has since skipped,
     * lost the meal or left, and a meal that was closed, are left out.
     */
    async kitchenList(messId: string): Promise<KitchenMealRequestListResponse> {
      const mess = await prisma.mess.findUniqueOrThrow({ where: { id: messId }, select: { timeZone: true } });
      const { businessDate } = await readClock(prisma, mess.timeZone, options);
      const rows = await prisma.mealRequest.findMany({
        where: {
          messId,
          status: "APPROVED",
          date: { gte: toDbDate(businessDate), lte: toDbDate(addDays(businessDate, 1)) },
          member: { deactivatedAt: null },
        },
        orderBy: [{ date: "asc" }, { mealType: { sortOrder: "asc" } }, { createdAt: "asc" }, { id: "asc" }],
        include: { member: { select: { displayName: true } }, mealType: { select: { name: true } } },
      });
      const items: KitchenMealRequestListResponse["items"] = [];
      for (const r of rows) {
        const state = await mealState(prisma, messId, r.memberId, fromDbDate(r.date), r.mealTypeId);
        if (state.closed || !state.entitled) continue;
        items.push({ id: r.id, studentName: r.member.displayName ?? "", date: fromDbDate(r.date), mealName: r.mealType.name, request: r.request ?? "" });
      }
      return { today: businessDate, items };
    },

    /** Approve or reject one waiting request, once, and queue the student's message. */
    async decide(tenant: TenantContext, requestId: string, input: DecideMealRequestRequest, actor: Actor): Promise<void> {
      const { messId } = tenant;
      await prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id::text FROM meal_requests WHERE mess_id = ${messId}::uuid AND id = ${requestId}::uuid FOR UPDATE`;
        if (!rows[0]) throw AppError.notFound("Request not found");
        const r = await tx.mealRequest.findUniqueOrThrow({ where: { id: requestId } });
        if (r.status !== "PENDING_APPROVAL") throw AppError.conflict("REQUEST_ALREADY_DECIDED", "This request has already been decided or withdrawn");
        const { now } = await readClock(tx, "UTC", options);
        if (input.approve) {
          const state = await mealState(tx, messId, r.memberId, fromDbDate(r.date), r.mealTypeId);
          if (state.closed) throw AppError.conflict("MEAL_CLOSED", "The mess is closed for this meal, so it can only be rejected");
          if (state.over) throw AppError.conflict("REQUEST_MEAL_OVER", "This meal is over, so it can only be rejected");
        }
        const status = input.approve ? "APPROVED" : "REJECTED";
        await tx.mealRequest.update({ where: { id: r.id }, data: { status, note: input.note, decidedBy: actor.userId, decidedAt: now } });
        await tx.whatsAppMessage.create({ data: { messId, memberId: r.memberId, kind: "REQUEST_DECISION", mealRequestId: r.id, dedupeKey: `request:${r.id}:decision`, nextAttemptAt: now, createdAt: now } });
        await recordAudit(tx, { action: "meal_request.decided", actorUserId: actor.userId, messId, targetType: "meal_request", targetId: r.id, metadata: { memberId: r.memberId, status }, ipAddress: actor.ipAddress });
      });
    },

    async addAlternative(tenant: TenantContext, input: CreateMealAlternativeRequest, actor: Actor): Promise<{ id: string }> {
      const { messId } = tenant;
      if (!(await prisma.mealType.count({ where: { messId, id: input.mealTypeId, archivedAt: null } }))) throw AppError.notFound("Meal not found");
      try {
        return await prisma.$transaction(async (tx) => {
          const row = await tx.mealAlternative.create({ data: { messId, mealTypeId: input.mealTypeId, name: clean(input.name), dailyLimit: input.dailyLimit, createdBy: actor.userId }, select: { id: true } });
          await recordAudit(tx, { action: "meal_alternative.created", actorUserId: actor.userId, messId, targetType: "meal_alternative", targetId: row.id, metadata: { mealTypeId: input.mealTypeId }, ipAddress: actor.ipAddress });
          return row;
        });
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw AppError.conflict("ALTERNATIVE_EXISTS", "That option is already offered for this meal");
        throw err;
      }
    },

    async retireAlternative(tenant: TenantContext, id: string, actor: Actor): Promise<void> {
      const { messId } = tenant;
      await prisma.$transaction(async (tx) => {
        const done = await tx.mealAlternative.updateMany({ where: { messId, id, retiredAt: null }, data: { retiredAt: new Date() } });
        if (done.count === 0) throw AppError.notFound("Option not found");
        await recordAudit(tx, { action: "meal_alternative.retired", actorUserId: actor.userId, messId, targetType: "meal_alternative", targetId: id, metadata: {}, ipAddress: actor.ipAddress });
      });
    },
  };
}

export type MealRequestService = ReturnType<typeof createMealRequestService>;
