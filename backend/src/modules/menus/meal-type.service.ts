import {
  calendarDayNumber,
  MENU_LIMITS,
  type MealTypeListResponse,
  type MealTypeResponse,
  type MenuSettingsResponse,
  type MessTimeZoneResponse,
  type ServiceWindowHistoryResponse,
  type ServiceWindowRequest,
  type ServiceWindowResponse,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import type { Actor } from "../mess/mess.service.js";
import { canChangeServiceWindow } from "./domain/phase.js";
import {
  findRestoreOverlap,
  findWindowOverlap,
  segmentOn,
  segmentsOf,
  timeSeconds,
  type WindowRow,
} from "./domain/windows.js";
import { assertClockSeamAllowed, readClock, withMessLock, type MenuTxContext, type MenuTxOptions } from "./menu-tx.js";

// ── Row ↔ wire conversions (times are local wall-clock, dates are calendar dates) ──────────────────

const hhmm = (value: Date): string => value.toISOString().slice(11, 16);
const ymd = (value: Date): string => value.toISOString().slice(0, 10);
const timeToDate = (value: string): Date => new Date(`1970-01-01T${value}:00.000Z`);
const dateToDate = (value: string): Date => new Date(`${value}T00:00:00.000Z`);

const windowSelect = {
  id: true,
  mealTypeId: true,
  startsAt: true,
  endsAt: true,
  effectiveFrom: true,
  createdAt: true,
  createdByUser: { select: { name: true } },
} as const;

interface WindowDbRow {
  id: string;
  mealTypeId: string;
  startsAt: Date;
  endsAt: Date;
  effectiveFrom: Date;
  createdAt: Date;
  createdByUser: { name: string } | null;
}

function toWindowRow(row: WindowDbRow): WindowRow {
  return {
    id: row.id,
    mealTypeId: row.mealTypeId,
    startsAt: hhmm(row.startsAt),
    endsAt: hhmm(row.endsAt),
    effectiveFrom: ymd(row.effectiveFrom),
    createdAt: row.createdAt,
  };
}

function toWindowResponse(row: WindowDbRow): ServiceWindowResponse {
  return {
    id: row.id,
    startsAt: hhmm(row.startsAt),
    endsAt: hhmm(row.endsAt),
    effectiveFrom: ymd(row.effectiveFrom),
    createdAt: row.createdAt.toISOString(),
    createdByName: row.createdByUser?.name ?? null,
  };
}

const MEAL_TYPE_NOT_FOUND = () => AppError.notFound("Meal type not found");
const MEAL_TYPE_EXISTS = () => AppError.conflict("MEAL_TYPE_EXISTS", "A meal type with this name already exists");
const MEAL_TYPE_ARCHIVED = () =>
  AppError.conflict("MEAL_TYPE_ARCHIVED", "This meal type is archived. Restore it first");

function validationError(path: string, message: string): AppError {
  return new AppError(400, "VALIDATION_ERROR", "Request validation failed", [{ path, message }]);
}

/**
 * Meal types, their service windows and the menu settings of ONE mess at a time. Every query is scoped
 * by `tenant.messId` (which comes from the verified URL, never from the body); another mess's meal type
 * is indistinguishable from a missing one. Writes run under the mess lock (`withMessLock`) and take their
 * notion of "now" and "today" from the database clock read inside it.
 */
export function createMealTypeService(prisma: PrismaClient, options: MenuTxOptions = {}) {
  assertClockSeamAllowed(options);
  const lock = <T>(tenant: TenantContext, actor: Actor, work: (ctx: MenuTxContext) => Promise<T>) =>
    withMessLock(prisma, tenant, actor.userId, options, work);

  async function activeMealTypes(ctx: MenuTxContext, tenant: TenantContext) {
    return ctx.tx.mealType.findMany({
      where: { messId: tenant.messId, archivedAt: null },
      select: { id: true, name: true },
    });
  }

  async function windowRows(ctx: MenuTxContext, tenant: TenantContext, mealTypeIds?: readonly string[]): Promise<WindowRow[]> {
    const rows = await ctx.tx.mealServiceWindow.findMany({
      where: { messId: tenant.messId, ...(mealTypeIds ? { mealTypeId: { in: [...mealTypeIds] } } : {}) },
      select: windowSelect,
    });
    return rows.map(toWindowRow);
  }

  function nameTaken(ctx: MenuTxContext, tenant: TenantContext, name: string, exceptId?: string) {
    return ctx.tx.mealType.findFirst({
      where: {
        messId: tenant.messId,
        archivedAt: null,
        name: { equals: name, mode: "insensitive" },
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      select: { id: true },
    });
  }

  async function requireMealType(ctx: MenuTxContext, tenant: TenantContext, mealTypeId: string) {
    const type = await ctx.tx.mealType.findFirst({
      where: { id: mealTypeId, messId: tenant.messId },
      select: { id: true, name: true, defaultKey: true, sortOrder: true, archivedAt: true },
    });
    if (!type) throw MEAL_TYPE_NOT_FOUND();
    return type;
  }

  async function clockOf(messId: string): Promise<{ timeZone: string; now: Date; businessDate: string }> {
    const mess = await prisma.mess.findUnique({ where: { id: messId }, select: { timeZone: true } });
    if (!mess) throw AppError.notFound("Mess not found");
    return { timeZone: mess.timeZone, ...(await readClock(prisma, mess.timeZone, options)) };
  }

  const service = {
    // ── Reads (no lock) ────────────────────────────────────────────────────────────────────────────

    /** Meal types in display order, each with the window in force today and those still to come. */
    async list(tenant: TenantContext, query: { includeArchived: boolean }): Promise<MealTypeListResponse> {
      const clock = await clockOf(tenant.messId);
      const [types, windows] = await Promise.all([
        prisma.mealType.findMany({
          where: { messId: tenant.messId, ...(query.includeArchived ? {} : { archivedAt: null }) },
          orderBy: [{ sortOrder: "asc" }, { name: "asc" }, { id: "asc" }],
        }),
        prisma.mealServiceWindow.findMany({ where: { messId: tenant.messId }, select: windowSelect }),
      ]);
      const byId = new Map(windows.map((w) => [w.id, w]));
      const rowsByType = new Map<string, WindowRow[]>();
      for (const w of windows) rowsByType.set(w.mealTypeId, [...(rowsByType.get(w.mealTypeId) ?? []), toWindowRow(w)]);

      const items: MealTypeResponse[] = types.map((type) => {
        const segments = segmentsOf(rowsByType.get(type.id) ?? []);
        const current = segmentOn(segments, clock.businessDate);
        return {
          id: type.id,
          name: type.name,
          defaultKey: type.defaultKey as MealTypeResponse["defaultKey"],
          sortOrder: type.sortOrder,
          archived: type.archivedAt !== null,
          currentWindow: current ? toWindowResponse(byId.get(current.windowId) as WindowDbRow) : null,
          upcomingWindows: segments
            .filter((s) => s.from > clock.businessDate)
            .map((s) => toWindowResponse(byId.get(s.windowId) as WindowDbRow)),
        };
      });
      return { timeZone: clock.timeZone, now: clock.now.toISOString(), businessDate: clock.businessDate, items };
    },

    /** Every change ever made to one meal type's service times, newest first. */
    async windowHistory(tenant: TenantContext, mealTypeId: string): Promise<ServiceWindowHistoryResponse> {
      const type = await prisma.mealType.findFirst({ where: { id: mealTypeId, messId: tenant.messId }, select: { id: true } });
      if (!type) throw MEAL_TYPE_NOT_FOUND();
      const [clock, rows] = await Promise.all([
        clockOf(tenant.messId),
        prisma.mealServiceWindow.findMany({
          where: { messId: tenant.messId, mealTypeId },
          orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }, { id: "desc" }],
          select: windowSelect,
        }),
      ]);
      return { mealTypeId, timeZone: clock.timeZone, items: rows.map(toWindowResponse) };
    },

    // ── Meal types ─────────────────────────────────────────────────────────────────────────────────

    async create(tenant: TenantContext, input: { name: string }, actor: Actor): Promise<MealTypeResponse> {
      const id = await lock(tenant, actor, async (ctx) => {
        if ((await activeMealTypes(ctx, tenant)).length >= MENU_LIMITS.activeMealTypes) {
          throw AppError.conflict("MEAL_TYPE_LIMIT", `A mess can have at most ${MENU_LIMITS.activeMealTypes} active meal types`);
        }
        if (await nameTaken(ctx, tenant, input.name)) throw MEAL_TYPE_EXISTS();
        const last = await ctx.tx.mealType.aggregate({ where: { messId: tenant.messId }, _max: { sortOrder: true } });
        const created = await ctx.tx.mealType.create({
          data: { messId: tenant.messId, name: input.name, sortOrder: (last._max.sortOrder ?? 0) + 1 },
          select: { id: true },
        });
        await recordAudit(ctx.tx, {
          action: "meal_type.created",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "meal_type",
          targetId: created.id,
          metadata: { mealTypeId: created.id, defaultKey: null },
          ipAddress: actor.ipAddress,
        });
        return created.id;
      });
      return service.getOne(tenant, id);
    },

    async rename(tenant: TenantContext, mealTypeId: string, input: { name: string }, actor: Actor): Promise<MealTypeResponse> {
      await lock(tenant, actor, async (ctx) => {
        const type = await requireMealType(ctx, tenant, mealTypeId);
        if (type.archivedAt !== null) throw MEAL_TYPE_ARCHIVED();
        if (type.name === input.name) return; // nothing to change, nothing to audit
        if (await nameTaken(ctx, tenant, input.name, type.id)) throw MEAL_TYPE_EXISTS();
        await ctx.tx.mealType.update({ where: { id: type.id }, data: { name: input.name } });
        await recordAudit(ctx.tx, {
          action: "meal_type.renamed",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "meal_type",
          targetId: type.id,
          metadata: { mealTypeId: type.id },
          ipAddress: actor.ipAddress,
        });
      });
      return service.getOne(tenant, mealTypeId);
    },

    /** `ids` must be exactly the active meal types, each once, in the wanted order. */
    async reorder(tenant: TenantContext, input: { ids: string[] }, actor: Actor): Promise<MealTypeListResponse> {
      await lock(tenant, actor, async (ctx) => {
        const active = await activeMealTypes(ctx, tenant);
        const wanted = new Set(input.ids);
        if (active.length !== wanted.size || active.some((t) => !wanted.has(t.id))) {
          throw validationError("ids", "List every active meal type exactly once");
        }
        for (const [index, id] of input.ids.entries()) {
          await ctx.tx.mealType.update({ where: { id }, data: { sortOrder: index + 1 } });
        }
        await recordAudit(ctx.tx, {
          action: "meal_type.reordered",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "meal_type",
          metadata: { ids: input.ids },
          ipAddress: actor.ipAddress,
        });
      });
      return service.list(tenant, { includeArchived: false });
    },

    /** Archived types keep their history and windows and can be restored. Archiving twice changes nothing. */
    async archive(tenant: TenantContext, mealTypeId: string, actor: Actor): Promise<MealTypeResponse> {
      await lock(tenant, actor, async (ctx) => {
        const type = await requireMealType(ctx, tenant, mealTypeId);
        if (type.archivedAt !== null) return;
        await ctx.tx.mealType.update({ where: { id: type.id }, data: { archivedAt: ctx.now } });
        await recordAudit(ctx.tx, {
          action: "meal_type.archived",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "meal_type",
          targetId: type.id,
          metadata: { mealTypeId: type.id },
          ipAddress: actor.ipAddress,
        });
      });
      return service.getOne(tenant, mealTypeId);
    },

    /**
     * Restoring re-activates the type, so it must again satisfy every rule an active type does: a unique
     * name, the active-type limit, and no service-time overlap with the other active types.
     */
    async restore(tenant: TenantContext, mealTypeId: string, actor: Actor): Promise<MealTypeResponse> {
      await lock(tenant, actor, async (ctx) => {
        const type = await requireMealType(ctx, tenant, mealTypeId);
        if (type.archivedAt === null) return;
        const active = await activeMealTypes(ctx, tenant);
        if (active.length >= MENU_LIMITS.activeMealTypes) {
          throw AppError.conflict("MEAL_TYPE_LIMIT", `A mess can have at most ${MENU_LIMITS.activeMealTypes} active meal types`);
        }
        if (await nameTaken(ctx, tenant, type.name, type.id)) throw MEAL_TYPE_EXISTS();

        const rows = await windowRows(ctx, tenant);
        const conflict = findRestoreOverlap({
          mealTypeId: type.id,
          ownRows: rows.filter((r) => r.mealTypeId === type.id),
          otherActiveRows: rows.filter((r) => active.some((a) => a.id === r.mealTypeId)),
          fromDate: ctx.businessDate,
        });
        if (conflict) throw overlapError(conflict);

        const last = await ctx.tx.mealType.aggregate({ where: { messId: tenant.messId }, _max: { sortOrder: true } });
        await ctx.tx.mealType.update({
          where: { id: type.id },
          data: { archivedAt: null, sortOrder: (last._max.sortOrder ?? 0) + 1 },
        });
        await recordAudit(ctx.tx, {
          action: "meal_type.restored",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "meal_type",
          targetId: type.id,
          metadata: { mealTypeId: type.id },
          ipAddress: actor.ipAddress,
        });
      });
      return service.getOne(tenant, mealTypeId);
    },

    async getOne(tenant: TenantContext, mealTypeId: string): Promise<MealTypeResponse> {
      const { items } = await service.list(tenant, { includeArchived: true });
      const item = items.find((i) => i.id === mealTypeId);
      if (!item) throw MEAL_TYPE_NOT_FOUND();
      return item;
    },

    // ── Service windows ────────────────────────────────────────────────────────────────────────────

    /**
     * Appends a window effective from a date. Accepted only if, at the database clock, the meal of this
     * type on that date is still OPEN under its current window (if any) AND would still be OPEN under the
     * new one, so a change can never reopen a locked meal or lock one by surprise. Local times become
     * instants only in the database (`meal_window`, `menu_local_instant`). Asking for what is already in
     * force changes nothing: it returns the window in force and creates no row.
     */
    async setServiceWindow(
      tenant: TenantContext,
      mealTypeId: string,
      input: ServiceWindowRequest,
      actor: Actor,
    ): Promise<{ window: ServiceWindowResponse; created: boolean }> {
      const result = await lock(tenant, actor, async (ctx) => {
        const type = await requireMealType(ctx, tenant, mealTypeId);
        if (type.archivedAt !== null) throw MEAL_TYPE_ARCHIVED();

        const today = calendarDayNumber(ctx.businessDate);
        const wanted = calendarDayNumber(input.effectiveFrom);
        if (today === null || wanted === null) throw new Error("Unreadable business date");
        if (wanted < today) {
          throw AppError.conflict("DATE_IN_PAST", "The new times cannot start on a date that has already begun");
        }
        if (wanted - today > MENU_LIMITS.horizonDays) {
          throw validationError("effectiveFrom", `Choose a date within ${MENU_LIMITS.horizonDays} days from today`);
        }

        const rows = await windowRows(ctx, tenant);
        const own = rows.filter((r) => r.mealTypeId === type.id);
        const inForce = segmentOn(segmentsOf(own), input.effectiveFrom);
        if (
          inForce &&
          timeSeconds(inForce.startsAt) === timeSeconds(input.startsAt) &&
          timeSeconds(inForce.endsAt) === timeSeconds(input.endsAt)
        ) {
          const existing = await ctx.tx.mealServiceWindow.findUniqueOrThrow({
            where: { id: inForce.windowId },
            select: windowSelect,
          });
          return { window: toWindowResponse(existing), created: false };
        }

        // Instants, by the database: the window now in force on the effective date, and the new one.
        const UTC = `YYYY-MM-DD"T"HH24:MI:SS"Z"`;
        const [old] = await ctx.tx.$queryRaw<{ startsAt: string; endsAt: string }[]>`
          SELECT to_char(starts_at AT TIME ZONE 'UTC', ${UTC}) AS "startsAt", to_char(ends_at AT TIME ZONE 'UTC', ${UTC}) AS "endsAt"
          FROM meal_window(${tenant.messId}::uuid, ${type.id}::uuid, ${input.effectiveFrom}::date)`;
        const [next] = await ctx.tx.$queryRaw<{ startsAt: string; endsAt: string }[]>`
          SELECT to_char(menu_local_instant(${input.effectiveFrom}::date, ${input.startsAt}::time, ${ctx.timeZone}) AT TIME ZONE 'UTC', ${UTC}) AS "startsAt",
                 to_char(menu_local_instant(${input.effectiveFrom}::date, ${input.endsAt}::time, ${ctx.timeZone}) AT TIME ZONE 'UTC', ${UTC}) AS "endsAt"`;
        if (!next) throw new Error("The database returned no instants");
        const instants = (row: { startsAt: string; endsAt: string }) => ({ startsAt: new Date(row.startsAt), endsAt: new Date(row.endsAt) });

        const decision = canChangeServiceWindow({ t: ctx.now, oldWindow: old ? instants(old) : null, newWindow: instants(next) });
        if (!decision.ok) {
          throw AppError.conflict(
            "SERVICE_WINDOW_EFFECTIVE_DATE",
            decision.reason === "CURRENT_WINDOW_LOCKED"
              ? "The meal on that date is already locked under its current times, so they cannot change"
              : "The meal would already be locked under the new times. Choose a later start or date",
          );
        }

        const activeIds = (await activeMealTypes(ctx, tenant)).map((t) => t.id);
        const conflict = findWindowOverlap({
          candidate: { mealTypeId: type.id, startsAt: input.startsAt, endsAt: input.endsAt, effectiveFrom: input.effectiveFrom },
          ownRows: own,
          otherActiveRows: rows.filter((r) => r.mealTypeId !== type.id && activeIds.includes(r.mealTypeId)),
        });
        if (conflict) throw overlapError(conflict);

        const created = await ctx.tx.mealServiceWindow.create({
          data: {
            messId: tenant.messId,
            mealTypeId: type.id,
            startsAt: timeToDate(input.startsAt),
            endsAt: timeToDate(input.endsAt),
            effectiveFrom: dateToDate(input.effectiveFrom),
            createdBy: actor.userId,
          },
          select: windowSelect,
        });
        await recordAudit(ctx.tx, {
          action: "meal_service_window.set",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "meal_type",
          targetId: type.id,
          metadata: {
            mealTypeId: type.id,
            windowId: created.id,
            effectiveFrom: input.effectiveFrom,
            startsAt: input.startsAt,
            endsAt: input.endsAt,
            previousStartsAt: inForce?.startsAt.slice(0, 5) ?? null,
            previousEndsAt: inForce?.endsAt.slice(0, 5) ?? null,
          },
          ipAddress: actor.ipAddress,
        });
        return { window: toWindowResponse(created), created: true };
      });
      return result;
    },

    // ── Time zone ──────────────────────────────────────────────────────────────────────────────────

    /**
     * Changes the mess's time zone, but only while nothing is expressed in it: no service window and no
     * published meal exists. After that it is immutable (409 TIME_ZONE_LOCKED). The service checks under
     * the mess lock; the database repeats the check (and waits for in-flight inserts) in a trigger, so the
     * rule also holds against writers that never took the lock. The database's own zone list decides
     * whether a name is valid, because the database converts local times to instants.
     */
    async setTimeZone(tenant: TenantContext, input: { timeZone: string }, actor: Actor): Promise<MessTimeZoneResponse> {
      return lock(tenant, actor, async (ctx) => {
        const known = await ctx.tx.$queryRaw<{ ok: number }[]>`
          SELECT 1 AS ok FROM pg_timezone_names
          WHERE name = ${input.timeZone} AND name NOT LIKE 'posix/%' AND name NOT LIKE 'right/%'`;
        if (known.length === 0) throw validationError("timeZone", "Unknown time zone");
        if (ctx.timeZone === input.timeZone) return { timeZone: ctx.timeZone }; // nothing to change, nothing to audit

        const [windows, published] = await Promise.all([
          ctx.tx.mealServiceWindow.count({ where: { messId: tenant.messId } }),
          ctx.tx.publishedMeal.count({ where: { messId: tenant.messId } }),
        ]);
        if (windows > 0 || published > 0) {
          throw new AppError(
            409,
            "TIME_ZONE_LOCKED",
            "The time zone cannot change once the mess has service windows or published meals",
            { hasServiceWindows: windows > 0, hasPublishedMeals: published > 0 },
          );
        }

        await ctx.tx.mess.update({ where: { id: tenant.messId }, data: { timeZone: input.timeZone } });
        await recordAudit(ctx.tx, {
          action: "mess.time_zone_changed",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "mess",
          targetId: tenant.messId,
          metadata: { from: ctx.timeZone, to: input.timeZone },
          ipAddress: actor.ipAddress,
        });
        return { timeZone: input.timeZone };
      });
    },

    // ── Menu settings ──────────────────────────────────────────────────────────────────────────────

    /** A mess that never saved settings simply has no default template. */
    async getSettings(tenant: TenantContext): Promise<MenuSettingsResponse> {
      const row = await prisma.menuSettings.findUnique({ where: { messId: tenant.messId } });
      return { defaultTemplateId: row?.defaultTemplateId ?? null, updatedAt: row?.updatedAt.toISOString() ?? null };
    },

    /**
     * Sets (or clears) the default template with an upsert, so the first save and every later one are
     * the same operation, and two simultaneous first saves cannot collide (the mess lock serializes them).
     */
    async setSettings(
      tenant: TenantContext,
      input: { defaultTemplateId: string | null },
      actor: Actor,
    ): Promise<MenuSettingsResponse> {
      return lock(tenant, actor, async (ctx) => {
        const before = await ctx.tx.menuSettings.findUnique({ where: { messId: tenant.messId } });
        const from = before?.defaultTemplateId ?? null;
        const to = input.defaultTemplateId;

        if (to !== null && to !== from) {
          // Only a template of THIS mess qualifies; another mess's id is "not found", never "forbidden".
          const template = await ctx.tx.menuTemplate.findFirst({
            where: { id: to, messId: tenant.messId },
            select: { archivedAt: true },
          });
          if (!template) throw AppError.notFound("Template not found");
          if (template.archivedAt !== null) throw AppError.conflict("TEMPLATE_ARCHIVED", "This template is archived");
        }

        if (before && from === to) {
          return { defaultTemplateId: from, updatedAt: before.updatedAt.toISOString() };
        }
        const saved = await ctx.tx.menuSettings.upsert({
          where: { messId: tenant.messId },
          create: { messId: tenant.messId, defaultTemplateId: to },
          update: { defaultTemplateId: to },
        });
        if (from !== to) {
          await recordAudit(ctx.tx, {
            action: "menu_settings.changed",
            actorUserId: actor.userId,
            messId: tenant.messId,
            targetType: "mess",
            targetId: tenant.messId,
            metadata: { from, to },
            ipAddress: actor.ipAddress,
          });
        }
        return { defaultTemplateId: saved.defaultTemplateId, updatedAt: saved.updatedAt.toISOString() };
      });
    },
  };
  return service;
}

function overlapError(conflict: { mealTypeId: string; startsAt: string; endsAt: string; from: string }): AppError {
  return new AppError(
    409,
    "SERVICE_WINDOW_OVERLAP",
    "These times overlap another meal's service times. Meals are served one after another",
    {
      mealTypeId: conflict.mealTypeId,
      startsAt: conflict.startsAt.slice(0, 5),
      endsAt: conflict.endsAt.slice(0, 5),
      from: conflict.from,
    },
  );
}

export type MealTypeService = ReturnType<typeof createMealTypeService>;
