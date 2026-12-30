import type {
  CollectResponse,
  DineInMeal,
  DineInMealStatus,
  KitchenCollectionSummary,
  MealCollectionListResponse,
  MealCollectionView,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { createClosureLookup } from "../closures/closure-lookup.js";
import type { ClosureLookup } from "../menus/closures.js";
import { dayMealKey } from "../menus/domain/days.js";
import type { ServiceWindow } from "../menus/domain/types.js";
import { fromDbDate, toDbDate, versionsOf, windowsOf } from "../menus/menu-read.js";
import { billingAllowsPass } from "../billing/eligibility.js";
import { lockMealSlot } from "../billing/periods.js";
import { assertTestHooksAllowed, type PauseHook } from "../billing/test-hooks.js";
import { assertClockSeamAllowed, readClock, type MenuTxOptions } from "../menus/menu-tx.js";
import type { Actor } from "../mess/mess.service.js";
import { canReceiveWhatsApp, isMealEligible } from "../students/eligibility.js";
import { closureCovers, hashPassToken, isWellFormedToken, newPassToken, positionInWindow, scanWindow } from "./domain.js";

export interface MealsServiceOptions extends MenuTxOptions {
  /** Where closed days come from (the Holidays feature); defaults to "every day is open". */
  closures?: ClosureLookup;
  /** TEST SEAM ONLY (refused in production): pauses a transaction at named points (afterL1, afterL2, beforeCommit). */
  pause?: PauseHook;
}

type Tx = Prisma.TransactionClient;
const TRANSACTION_TIMEOUT_MS = 15_000;

// ── Errors (the kitchen learns only what it may know) ─────────────────────────────────────────────────

/** Unknown, malformed, replaced or another mess's token, or a student who may not collect: all the same. */
const PASS_INVALID = () => new AppError(404, "PASS_INVALID", "This pass is not valid here");
const PASS_USED = () => AppError.conflict("PASS_USED", "This pass has already been used. The student needs a new pass");
const PASS_NOT_YET_VALID = (from: Date) =>
  new AppError(409, "PASS_NOT_YET_VALID", "This pass can be used from 30 minutes before the meal is served", { validFrom: from.toISOString() });
const PASS_EXPIRED = () => AppError.conflict("PASS_EXPIRED", "This pass has expired: the meal's collection time is over");
const ALREADY_COLLECTED = (collectedAt: Date, studentName: string) =>
  new AppError(409, "ALREADY_COLLECTED", "This meal has already been collected", { collectedAt: collectedAt.toISOString(), studentName });
const MEAL_NOT_AVAILABLE = (reason: "NOT_PUBLISHED" | "CLOSED" | "NO_SERVICE_TIME") =>
  new AppError(409, "MEAL_NOT_AVAILABLE", "This meal cannot be collected", { reason });

/** Why a pass cannot be issued (returned to the caller, e.g. the WhatsApp flow, never shown to the kitchen). */
export type PassRefusal =
  | "NOT_ELIGIBLE"
  /** WhatsApp delivery only: the student has not opted in to WhatsApp for this mess, or opted out. */
  | "NO_WHATSAPP_CONSENT"
  /** Billing is enabled for that date and no subscription (or extra-meal order) covers the meal (M4a, R1). */
  | "NOT_SUBSCRIBED"
  | "MESS_NOT_ACTIVE"
  | "MEAL_TYPE_NOT_FOUND"
  | "NOT_PUBLISHED"
  | "CLOSED"
  | "NO_SERVICE_TIME"
  | "NOT_YET_OPEN"
  | "WINDOW_OVER"
  | "ALREADY_COLLECTED"
  /** Only when replacing was not asked for: the student still holds a pass that works for this meal. */
  | "PASS_ALREADY_ISSUED";

export class PassRefusedError extends Error {
  constructor(readonly refusal: PassRefusal) {
    super(`Meal pass refused: ${refusal}`);
    this.name = "PassRefusedError";
  }
}

export interface IssuedPass {
  passId: string;
  /** Shown ONCE (to be put in the QR code); only its hash is stored. */
  token: string;
  date: string;
  mealTypeId: string;
  validFrom: Date;
  validUntil: Date;
  /** How many earlier live passes for the same meal this one replaced (decision D7). */
  replaced: number;
}

// ── Helpers ───────────────────────────────────────────────────────────────────────────────────────────


interface MealState {
  window: ServiceWindow | null;
  /** The current version when it is PUBLISHED (not withdrawn), else null. */
  publishedMeal: { id: string; version: number } | null;
  mealName: string | null;
  closed: boolean;
}

/** What is true of one meal right now: its live window, its current published version, its live closure. */
async function readMealState(tx: Tx, messId: string, date: string, mealTypeId: string, closures: ClosureLookup): Promise<MealState> {
  const key = dayMealKey(date, mealTypeId);
  const window = (await windowsOf(tx, messId, date, date, false)).get(key) ?? null;
  const current = (await versionsOf(tx, messId, date, date)).get(key) ?? null;
  const published = current && current.state === "PUBLISHED" ? current : null;
  const meal = published
    ? await tx.publishedMeal.findFirst({ where: { messId, id: published.id }, select: { mealTypeName: true } })
    : null;
  const closure = (await closures.forDates(messId, [date], tx)).get(date);
  return {
    window,
    publishedMeal: published ? { id: published.id, version: published.version } : null,
    mealName: meal?.mealTypeName ?? null,
    closed: closureCovers(closure, mealTypeId),
  };
}

/** The ACTIVE (not voided) collection of this student, date and meal, if any, and the latest attempt number. */
async function activeCollection(tx: Tx, messId: string, memberId: string, date: string, mealTypeId: string) {
  const latest = await tx.mealCollection.findFirst({
    where: { messId, memberId, date: toDbDate(date), mealTypeId },
    orderBy: { attempt: "desc" },
    select: { id: true, attempt: true, createdAt: true, void: { select: { id: true } } },
  });
  return { latestAttempt: latest?.attempt ?? 0, active: latest && latest.void === null ? latest : null };
}

const collectionSelect = {
  id: true,
  attempt: true,
  memberId: true,
  date: true,
  mealTypeId: true,
  createdAt: true,
  member: { select: { displayName: true } },
  publishedMeal: { select: { version: true, mealTypeName: true } },
  collector: { select: { name: true } },
  void: { select: { reason: true, createdAt: true, voider: { select: { name: true } } } },
} as const;

function collectionView(row: Prisma.MealCollectionGetPayload<{ select: typeof collectionSelect }>): MealCollectionView {
  return {
    id: row.id,
    attempt: row.attempt,
    memberId: row.memberId,
    studentName: row.member.displayName ?? "",
    date: fromDbDate(row.date),
    mealTypeId: row.mealTypeId,
    mealName: row.publishedMeal.mealTypeName,
    publishedVersion: row.publishedMeal.version,
    collectedAt: row.createdAt.toISOString(),
    collectedByName: row.collector.name,
    void: row.void ? { reason: row.void.reason, voidedByName: row.void.voider.name, voidedAt: row.void.createdAt.toISOString() } : null,
  };
}

/** The COLLECTION_ACTIVE trigger and the attempt key are backstops for races the lock already prevents. */
function isActiveCollectionViolation(err: unknown): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError)) return false;
  const text = `${err.message} ${JSON.stringify(err.meta ?? {})}`;
  return text.includes("COLLECTION_ACTIVE") || text.includes("COLLECTION_PASS_SPENT") || text.includes("meal_collections_mess_id_member_id_date_meal_type_id_attemp_key") || text.includes("meal_collections_mess_id_pass_id_key");
}

/**
 * In the collection's own transaction (under the meal lock, L2):
 *  - every QUEUED shortage notice of this student for this meal is cancelled (spec 02 §13.3: a collection cancels
 *    pending notices atomically; a notice already SENDING is not touched, and the record is still stored);
 *  - for a pass the student received over WhatsApp, and only while they may receive messages, one confirmation is
 *    queued (unique per collection), as a reply in the conversation the student started.
 */
async function afterCollection(
  tx: Tx,
  c: { messId: string; memberId: string; date: string; mealTypeId: string; collectionId: string; now: Date; confirm: boolean },
): Promise<void> {
  await tx.whatsAppMessage.updateMany({
    where: { messId: c.messId, memberId: c.memberId, kind: "SHORTAGE_NOTICE", date: toDbDate(c.date), mealTypeId: c.mealTypeId, status: "QUEUED" },
    data: { status: "CANCELLED", cancelledAt: c.now, detail: "COLLECTED" },
  });
  if (c.confirm) {
    await tx.whatsAppMessage.create({
      data: {
        messId: c.messId,
        memberId: c.memberId,
        kind: "COLLECTION_CONFIRMED",
        collectionId: c.collectionId,
        date: toDbDate(c.date),
        mealTypeId: c.mealTypeId,
        dedupeKey: `collected:${c.collectionId}`,
        nextAttemptAt: c.now,
        createdAt: c.now,
      },
    });
  }
}

// ── Service ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * Meal passes and meal collection (Step 7 · M2), one mess at a time.
 *
 * Issuing, collecting and voiding run in one transaction each, serialized per (mess, date, meal) by the meal
 * lock (L2) — always taken through lockMealSlot, after the billing-period lock (L1) of the meal's month (M4c, I1) — with the database clock read AFTER the lock (or, in tests only, the fixed clock seam).
 * Every write is audited in the same transaction. Collections and voids are append-only; one ACTIVE
 * collection per student, date and meal is enforced by the database itself.
 */
export function createMealsService(prisma: PrismaClient, options: MealsServiceOptions = {}) {
  assertClockSeamAllowed(options);
  assertTestHooksAllowed(options);
  const closures = options.closures ?? createClosureLookup(prisma);

  async function clockFor(tx: Tx, messId: string) {
    const mess = await tx.mess.findUniqueOrThrow({ where: { id: messId }, select: { status: true, timeZone: true } });
    return { ...(await readClock(tx, mess.timeZone, options)), timeZone: mess.timeZone, status: mess.status };
  }

  return {
    /**
     * Issues a pass for one student and meal, revoking any earlier live pass for the same meal (D7).
     * Internal: called by the WhatsApp flow (milestone W2), the development script and tests; no HTTP route.
     * Refuses (PassRefusedError) unless the student is eligible (D3) — and, where billing is enabled for that
     * date, subscribed to a plan that schedules this meal (M4a) — the meal is published, not closed,
     * has a service time, its collection window is OPEN now, and the student has not collected it.
     */
    async issuePass(input: {
      messId: string;
      memberId: string;
      date: string;
      mealTypeId: string;
      channel: "WHATSAPP" | "DEV" | "MESSWALA" | "KITCHEN" | "QR_SCAN";
      /** The messwala who issued it (MESSWALA channel), for the audit. */
      actorUserId?: string;
      /**
       * False → refuse (PASS_ALREADY_ISSUED) while a pass for this meal still works, instead of replacing it. The
       * student's own WhatsApp request always replaces (D7); a messwala must ask for a replacement explicitly.
       */
      replaceLive?: boolean;
    }): Promise<IssuedPass> {
      return prisma.$transaction(
        async (tx) => {
          await lockMealSlot(tx, input.messId, input.date, input.mealTypeId, options.pause);
          const clock = await clockFor(tx, input.messId);
          if (clock.status === "SUSPENDED") throw new PassRefusedError("MESS_NOT_ACTIVE");
          const member = await tx.messMember.findFirst({
            where: { messId: input.messId, id: input.memberId },
            select: { role: true, deactivatedAt: true, wrongNumberAt: true, whatsappConfirmedAt: true, whatsappOptedOutAt: true, serviceMode: true },
          });
          if (!member || !isMealEligible(member)) throw new PassRefusedError("NOT_ELIGIBLE");
          // A Kitchen QR scan collects only for a student the messwala marked DINE_IN, decided here under the meal lock so
          // no retry or concurrent scan can pass a student whose mode is TIFFIN or still unset.
          if (input.channel === "QR_SCAN" && member.serviceMode !== "DINE_IN") throw new PassRefusedError("NOT_ELIGIBLE");
          // A pass sent over WhatsApp needs the student's WhatsApp consent; the meal itself never does.
          if (input.channel === "WHATSAPP" && !canReceiveWhatsApp(member)) throw new PassRefusedError("NO_WHATSAPP_CONSENT");
          // Under the meal lock, so it is decided together with everything else about this meal. Never reads dues.
          if (!(await billingAllowsPass(tx, input))) throw new PassRefusedError("NOT_SUBSCRIBED");
          const type = await tx.mealType.findFirst({ where: { messId: input.messId, id: input.mealTypeId }, select: { id: true } });
          if (!type) throw new PassRefusedError("MEAL_TYPE_NOT_FOUND");

          const state = await readMealState(tx, input.messId, input.date, input.mealTypeId, closures);
          if (!state.publishedMeal) throw new PassRefusedError("NOT_PUBLISHED");
          if (state.closed) throw new PassRefusedError("CLOSED");
          if (!state.window) throw new PassRefusedError("NO_SERVICE_TIME");
          // Passes exist only inside the collection window, which opens at the meal's lock instant: from then
          // on the database refuses any service-window change for this meal, so the window stored on the pass
          // is final and authoritative.
          const position = positionInWindow(clock.now, state.window);
          if (position === "BEFORE") throw new PassRefusedError("NOT_YET_OPEN");
          if (position === "AFTER") throw new PassRefusedError("WINDOW_OVER");
          if ((await activeCollection(tx, input.messId, input.memberId, input.date, input.mealTypeId)).active) {
            throw new PassRefusedError("ALREADY_COLLECTED");
          }

          if (input.replaceLive === false) {
            const live = await tx.mealPass.count({
              where: { messId: input.messId, memberId: input.memberId, date: toDbDate(input.date), mealTypeId: input.mealTypeId, revokedAt: null, usedAt: null, validUntil: { gt: clock.now } },
            });
            if (live > 0) throw new PassRefusedError("PASS_ALREADY_ISSUED");
          }
          const revoked = await tx.mealPass.updateMany({
            where: { messId: input.messId, memberId: input.memberId, date: toDbDate(input.date), mealTypeId: input.mealTypeId, revokedAt: null },
            data: { revokedAt: clock.now },
          });
          const token = newPassToken();
          const validity = scanWindow(state.window);
          const pass = await tx.mealPass.create({
            data: {
              messId: input.messId,
              memberId: input.memberId,
              date: toDbDate(input.date),
              mealTypeId: input.mealTypeId,
              tokenHash: hashPassToken(token),
              channel: input.channel,
              validFrom: validity.from,
              validUntil: validity.until,
            },
            select: { id: true },
          });
          await recordAudit(tx, {
            action: "meal_pass.issued",
            actorUserId: input.actorUserId ?? null,
            messId: input.messId,
            targetType: "meal_pass",
            targetId: pass.id,
            // Never the token or its hash.
            metadata: { memberId: input.memberId, date: input.date, mealTypeId: input.mealTypeId, channel: input.channel, replaced: revoked.count },
          });
          return { passId: pass.id, token, date: input.date, mealTypeId: input.mealTypeId, validFrom: validity.from, validUntil: validity.until, replaced: revoked.count };
        },
        { timeout: TRANSACTION_TIMEOUT_MS },
      );
    },

    /**
     * A kitchen scan. The mess is the kitchen's own (tenant); the student comes ONLY from the token.
     * Success → one new collection; a repeat of the same pass → ALREADY_COLLECTED with the original time.
     */
    async collect(tenant: TenantContext, token: string, actor: Actor): Promise<CollectResponse> {
      if (!isWellFormedToken(token)) throw PASS_INVALID();
      const tokenHash = hashPassToken(token);
      try {
        return await prisma.$transaction(
          async (tx) => {
            // Scoped by the KITCHEN's mess: another mess's token is simply not found.
            const found = await tx.mealPass.findFirst({ where: { tokenHash, messId: tenant.messId }, select: { id: true, date: true, mealTypeId: true } });
            if (!found) throw PASS_INVALID();
            const date = fromDbDate(found.date);
            await lockMealSlot(tx, tenant.messId, date, found.mealTypeId, options.pause);

            const pass = await tx.mealPass.findUniqueOrThrow({
              where: { id: found.id },
              select: {
                id: true,
                memberId: true,
                revokedAt: true,
                usedAt: true,
                validFrom: true,
                validUntil: true,
                channel: true,
                member: { select: { role: true, displayName: true, deactivatedAt: true, wrongNumberAt: true, whatsappConfirmedAt: true, whatsappOptedOutAt: true } },
                collection: { select: { createdAt: true, void: { select: { id: true } } } },
              },
            });
            // A used pass: deterministic answer, nothing written.
            if (pass.collection) {
              if (pass.collection.void) throw PASS_USED();
              throw ALREADY_COLLECTED(pass.collection.createdAt, pass.member.displayName ?? "");
            }
            if (pass.usedAt !== null) throw PASS_USED(); // defensive: a used pass always has its collection
            // Meal eligibility only: opting out of WhatsApp later never invalidates a pass already received.
            if (pass.revokedAt !== null || !isMealEligible(pass.member)) throw PASS_INVALID();

            // The window STORED on the pass is authoritative (it was final when the pass was issued).
            const clock = await clockFor(tx, tenant.messId);
            if (clock.now.getTime() < pass.validFrom.getTime()) throw PASS_NOT_YET_VALID(pass.validFrom);
            if (clock.now.getTime() >= pass.validUntil.getTime()) throw PASS_EXPIRED();
            const state = await readMealState(tx, tenant.messId, date, found.mealTypeId, closures);
            if (!state.publishedMeal) throw MEAL_NOT_AVAILABLE("NOT_PUBLISHED");
            if (state.closed) throw MEAL_NOT_AVAILABLE("CLOSED");

            const { latestAttempt, active } = await activeCollection(tx, tenant.messId, pass.memberId, date, found.mealTypeId);
            if (active) throw ALREADY_COLLECTED(active.createdAt, pass.member.displayName ?? "");

            const collection = await tx.mealCollection.create({
              data: {
                messId: tenant.messId,
                memberId: pass.memberId,
                date: found.date,
                mealTypeId: found.mealTypeId,
                attempt: latestAttempt + 1,
                passId: pass.id,
                publishedMealId: state.publishedMeal.id,
                collectedBy: actor.userId,
              },
              select: { id: true, createdAt: true },
            });
            await recordAudit(tx, {
              action: "meal.collected",
              actorUserId: actor.userId,
              messId: tenant.messId,
              targetType: "meal_collection",
              targetId: collection.id,
              metadata: {
                memberId: pass.memberId,
                date,
                mealTypeId: found.mealTypeId,
                attempt: latestAttempt + 1,
                passId: pass.id,
                publishedMealId: state.publishedMeal.id,
              },
              ipAddress: actor.ipAddress,
            });
            await afterCollection(tx, {
              messId: tenant.messId,
              memberId: pass.memberId,
              date,
              mealTypeId: found.mealTypeId,
              collectionId: collection.id,
              now: clock.now,
              confirm: pass.channel === "WHATSAPP" && canReceiveWhatsApp(pass.member),
            });
            if (options.pause) await options.pause("beforeCommit");
            return {
              status: "COLLECTED",
              collection: {
                id: collection.id,
                studentName: pass.member.displayName ?? "",
                date,
                mealTypeId: found.mealTypeId,
                mealName: state.mealName ?? "",
                collectedAt: collection.createdAt.toISOString(),
              },
            };
          },
          { timeout: TRANSACTION_TIMEOUT_MS },
        );
      } catch (err) {
        // Only reachable if the lock were bypassed: the database still allows one active collection.
        if (isActiveCollectionViolation(err)) throw AppError.conflict("ALREADY_COLLECTED", "This meal has already been collected");
        throw err;
      }
    },

    /**
     * Where each of the mess's meals stands TODAY for the given students (the mess's business date, its own clock).
     * Read-only. One answer per student, from the same rules the pass uses: meal eligibility, the plan or extra-meal
     * order (billingAllowsPass), the published menu, closures, the collection window and any ACTIVE collection.
     * A student of another mess is simply absent from the result.
     */
    async dayStatus(messId: string, memberIds: string[], at?: string): Promise<{ date: string; timeZone: string; byMember: Map<string, DineInMeal[]> }> {
      return prisma.$transaction(async (tx) => {
        const clock = await clockFor(tx, messId);
        const date = at ?? clock.businessDate;
        const types = await tx.mealType.findMany({ where: { messId, archivedAt: null }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } });
        const members = await tx.messMember.findMany({
          where: { messId, id: { in: memberIds } },
          select: { id: true, role: true, deactivatedAt: true, wrongNumberAt: true },
        });
        const states = new Map<string, MealState>();
        for (const t of types) states.set(t.id, await readMealState(tx, messId, date, t.id, closures));
        const byMember = new Map<string, DineInMeal[]>();
        for (const m of members) {
          const rows: DineInMeal[] = [];
          for (const t of types) {
            const state = states.get(t.id)!;
            const collected = (await activeCollection(tx, messId, m.id, date, t.id)).active;
            let status: DineInMealStatus;
            if (collected) status = "COLLECTED";
            else if (!isMealEligible(m) || !(await billingAllowsPass(tx, { messId, memberId: m.id, date, mealTypeId: t.id }))) status = "NOT_INCLUDED";
            else if (state.closed) status = "CLOSED";
            else if (!state.publishedMeal || !state.window) status = "NOT_SERVED";
            else {
              const position = positionInWindow(clock.now, state.window);
              status = position === "INSIDE" ? "AVAILABLE" : position === "BEFORE" ? "UPCOMING" : "MISSED";
            }
            const w = state.window ? scanWindow(state.window) : null;
            rows.push({
              mealTypeId: t.id,
              mealName: t.name,
              status,
              startsAt: w ? w.from.toISOString() : null,
              endsAt: w ? w.until.toISOString() : null,
              collectedAt: collected ? collected.createdAt.toISOString() : null,
            });
          }
          byMember.set(m.id, rows);
        }
        return { date, timeZone: clock.timeZone, byMember };
      });
    },

    /** One student's ACTIVE (not voided) collections in one month (YYYY-MM), oldest first. Own records only: memberId is the caller's. */
    async collectionHistory(messId: string, memberId: string, month: string): Promise<{ date: string; mealTypeId: string; mealName: string; collectedAt: string }[]> {
      const from = toDbDate(`${month}-01`);
      const [y, m] = month.split("-").map(Number) as [number, number];
      const to = toDbDate(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}-01`);
      const rows = await prisma.mealCollection.findMany({
        where: { messId, memberId, date: { gte: from, lt: to }, void: { is: null } },
        orderBy: [{ date: "asc" }, { createdAt: "asc" }],
        select: { date: true, mealTypeId: true, createdAt: true, publishedMeal: { select: { mealTypeName: true } } },
      });
      return rows.map((r) => ({ date: fromDbDate(r.date), mealTypeId: r.mealTypeId, mealName: r.publishedMeal.mealTypeName, collectedAt: r.createdAt.toISOString() }));
    },

    /** Counts of ACTIVE collections per published meal of one date (default: the mess's today). */
    async kitchenSummary(tenant: TenantContext, date?: string): Promise<KitchenCollectionSummary> {
      const mess = await prisma.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { timeZone: true } });
      const clock = await readClock(prisma, mess.timeZone, options);
      const day = date ?? clock.businessDate;
      const versions = await versionsOf(prisma, tenant.messId, day, day);
      const publishedIds = [...versions.values()].filter((v) => v.state === "PUBLISHED").map((v) => v.id);
      const meals = await prisma.publishedMeal.findMany({
        where: { messId: tenant.messId, id: { in: publishedIds } },
        select: { mealTypeId: true, mealTypeName: true },
        orderBy: [{ sortOrder: "asc" }, { mealTypeId: "asc" }],
      });
      const counts = await prisma.mealCollection.groupBy({
        by: ["mealTypeId"],
        where: { messId: tenant.messId, date: toDbDate(day), void: { is: null } },
        _count: { _all: true },
      });
      const byType = new Map(counts.map((c) => [c.mealTypeId, c._count._all]));
      const closure = (await closures.forDates(tenant.messId, [day])).get(day);
      const closedIds = new Set(closure?.mealTypeIds ?? []);
      return {
        now: clock.now.toISOString(),
        businessDate: clock.businessDate,
        timeZone: mess.timeZone,
        date: day,
        meals: meals.map((m) => ({ mealTypeId: m.mealTypeId, name: m.mealTypeName, collected: byType.get(m.mealTypeId) ?? 0, closed: closedIds.has(m.mealTypeId) })),
      };
    },

    /** Messwala: every collection of a date (optionally one meal), with its void if any. */
    async list(tenant: TenantContext, query: { date: string; mealTypeId?: string | undefined }): Promise<MealCollectionListResponse> {
      const mess = await prisma.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { timeZone: true } });
      const rows = await prisma.mealCollection.findMany({
        where: { messId: tenant.messId, date: toDbDate(query.date), ...(query.mealTypeId ? { mealTypeId: query.mealTypeId } : {}) },
        select: collectionSelect,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      const items = rows.map(collectionView);
      return {
        date: query.date,
        timeZone: mess.timeZone,
        items,
        totals: { active: items.filter((i) => i.void === null).length, voided: items.filter((i) => i.void !== null).length },
      };
    },

    /** Messwala: one collection in detail. Another mess's collection is "not found". */
    async get(tenant: TenantContext, collectionId: string): Promise<MealCollectionView> {
      const row = await prisma.mealCollection.findFirst({ where: { messId: tenant.messId, id: collectionId }, select: collectionSelect });
      if (!row) throw AppError.notFound("Collection not found");
      return collectionView(row);
    },

    /**
     * Messwala: marks one collection as not counting, with a reason. Appends a void row; the collection is
     * never changed. Afterwards the student may collect the same meal again, with a new pass.
     */
    async voidCollection(tenant: TenantContext, collectionId: string, reason: string, actor: Actor): Promise<MealCollectionView> {
      return prisma.$transaction(
        async (tx) => {
          const found = await tx.mealCollection.findFirst({ where: { messId: tenant.messId, id: collectionId }, select: { date: true, mealTypeId: true } });
          if (!found) throw AppError.notFound("Collection not found");
          await lockMealSlot(tx, tenant.messId, fromDbDate(found.date), found.mealTypeId, options.pause);
          const row = await tx.mealCollection.findUniqueOrThrow({ where: { id: collectionId }, select: { ...collectionSelect } });
          if (row.void) throw AppError.conflict("ALREADY_VOIDED", "This collection has already been voided");

          await tx.mealCollectionVoid.create({ data: { messId: tenant.messId, collectionId, reason, voidedBy: actor.userId } });
          // A confirmation not yet handed to the provider is no longer true: it is not sent. (One already sent stays.)
          await tx.whatsAppMessage.updateMany({
            where: { messId: tenant.messId, collectionId, kind: "COLLECTION_CONFIRMED", status: "QUEUED" },
            data: { status: "CANCELLED", cancelledAt: new Date(), detail: "VOIDED" },
          });
          await recordAudit(tx, {
            action: "meal_collection.voided",
            actorUserId: actor.userId,
            messId: tenant.messId,
            targetType: "meal_collection",
            targetId: collectionId,
            // The free-text reason stays on the void row, not in the audit log (as for change notes).
            metadata: { memberId: row.memberId, date: fromDbDate(row.date), mealTypeId: row.mealTypeId, attempt: row.attempt },
            ipAddress: actor.ipAddress,
          });
          if (options.pause) await options.pause("beforeCommit");
          return collectionView(await tx.mealCollection.findUniqueOrThrow({ where: { id: collectionId }, select: collectionSelect }));
        },
        { timeout: TRANSACTION_TIMEOUT_MS },
      );
    },
  };
}

export type MealsService = ReturnType<typeof createMealsService>;
