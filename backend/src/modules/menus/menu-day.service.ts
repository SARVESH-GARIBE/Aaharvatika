import type {
  CopyFromVersionRequest,
  DefaultMealTypeKey,
  MealContentView,
  MenuCalendarResponse,
  MenuDayMealView,
  MenuDayResponse,
  MenuDayTemplateRef,
  OverrideView,
  SetOverrideRequest,
} from "@aaharvatika/shared";
import { MENU_LIMITS } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import type { Actor } from "../mess/mess.service.js";
import { eachDate } from "./domain/calendar.js";
import {
  buildDays,
  decideOverrideWrite,
  sameOverride,
  storedOverride,
  type BuiltDay,
  type BuiltMeal,
  type DayMealType,
  type OverrideContent,
  type StoredOverride,
} from "./domain/days.js";
import { lockInstant } from "./domain/phase.js";
import { parseStoredItems } from "./domain/templates.js";
import type { MealContent, ServiceWindow, TemplateMealRow } from "./domain/types.js";
import { fromDbDate, templateRowsOf, toDbDate, UTC_FORMAT, versionsOf, windowsOf } from "./menu-read.js";
import { assertClockSeamAllowed, readClock, withMessLock, type MenuTxContext, type MenuTxOptions } from "./menu-tx.js";


const MEAL_TYPE_NOT_FOUND = () => AppError.notFound("Meal type not found");
const MEAL_TYPE_ARCHIVED = () =>
  AppError.conflict("MEAL_TYPE_ARCHIVED", "This meal type is archived. Restore it before changing its menus");
const DATE_IN_PAST = () => AppError.conflict("DATE_IN_PAST", "Menus for dates that have already passed cannot be changed");
const BEYOND_HORIZON = () =>
  new AppError(400, "VALIDATION_ERROR", "Request validation failed", [
    { path: "date", message: `Choose a date within ${MENU_LIMITS.horizonDays} days from today` },
  ]);
const MEAL_LOCKED = (locksAt: Date) =>
  new AppError(409, "MEAL_LOCKED", "This meal's menu is final: it locked 30 minutes before service and can no longer be changed", {
    locksAt: locksAt.toISOString(),
  });

type Db = Pick<
  Prisma.TransactionClient,
  "$queryRaw" | "mealType" | "menuSettings" | "menuTemplate" | "menuTemplateMeal" | "menuDayOverride" | "publishedMeal"
>;


const contentView = (content: MealContent): MealContentView => ({
  note: content.note,
  items: content.items.map((i) => ({ name: i.name, description: i.description, note: i.note })),
});

function overrideValueOf(row: { kind: "CONTENT" | "NOT_SERVED"; note: string | null; items: unknown }): OverrideContent {
  return row.kind === "NOT_SERVED"
    ? { kind: "NOT_SERVED" }
    : { kind: "CONTENT", content: { note: row.note, items: parseStoredItems(row.items) } };
}

function overrideView(o: StoredOverride): OverrideView {
  const content = o.value.kind === "CONTENT" ? contentView(o.value.content) : { note: null, items: [] };
  return { kind: o.value.kind, ...content, updatedAt: o.updatedAt.toISOString() };
}

function mealView(meal: BuiltMeal): MenuDayMealView {
  return {
    mealTypeId: meal.type.id,
    name: meal.type.name,
    key: meal.type.key as DefaultMealTypeKey | null,
    sortOrder: meal.type.sortOrder,
    service:
      meal.window && meal.phase
        ? {
            phase: meal.phase,
            startsAt: meal.window.startsAt.toISOString(),
            endsAt: meal.window.endsAt.toISOString(),
            locksAt: lockInstant(meal.window.startsAt).toISOString(),
          }
        : null,
    editable: meal.editable,
    override: meal.override ? overrideView(meal.override) : null,
    templateMeal: meal.templateMeal ? contentView(meal.templateMeal) : null,
    resolved: meal.resolved ? { source: meal.resolved.source, ...contentView(meal.resolved.content) } : null,
    current: meal.current
      ? { version: meal.current.version, state: meal.current.state, publishedAt: meal.current.publishedAt.toISOString() }
      : null,
    pendingChanges: meal.pendingChanges,
  };
}

interface Loaded {
  now: Date;
  businessDate: string;
  timeZone: string;
  template: MenuDayTemplateRef | null;
  mealTypes: DayMealType[];
  days: BuiltDay[];
}

/**
 * Daily overrides and the day / calendar views of ONE mess at a time (spec Step 5).
 *
 * An override is MUTABLE working data for one (date, meal type): CONTENT (its own note and items) or
 * NOT_SERVED. It wins over the template for that meal only. Nothing here publishes, and nothing here
 * can touch a published version: snapshots are separate, immutable rows (the database refuses any
 * change), and the only thing read from them is the latest version number, state and content hash.
 *
 * Writes run under the mess lock with the database clock read after the lock is granted: the date must
 * not be past, and the meal must be OPEN (`t < service start − 30 min`), else 409 MEAL_LOCKED. Every
 * query is scoped by `tenant.messId`; another mess's meal type or version is "not found".
 */
export function createMenuDayService(prisma: PrismaClient, options: MenuTxOptions = {}) {
  assertClockSeamAllowed(options);
  const lock = <T>(tenant: TenantContext, actor: Actor, work: (ctx: MenuTxContext) => Promise<T>) =>
    withMessLock(prisma, tenant, actor.userId, options, work);

  // ── Loading (sequential: `db` may be an interactive transaction) ─────────────────────────────────

  async function defaultTemplate(db: Db, messId: string): Promise<{ ref: MenuDayTemplateRef; rows: TemplateMealRow[] } | null> {
    const settings = await db.menuSettings.findUnique({ where: { messId }, select: { defaultTemplateId: true } });
    if (!settings?.defaultTemplateId) return null;
    const template = await db.menuTemplate.findFirst({
      where: { id: settings.defaultTemplateId, messId, archivedAt: null },
      select: { id: true, name: true, revision: true },
    });
    if (!template) return null;
    return { ref: template, rows: await templateRowsOf(db, messId, template.id) };
  }

  async function load(db: Db, messId: string, from: string, to: string, clock: { now: Date; businessDate: string; timeZone: string }): Promise<Loaded> {
    const types = await db.mealType.findMany({
      where: { messId },
      select: { id: true, name: true, defaultKey: true, sortOrder: true, archivedAt: true },
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    });
    const template = await defaultTemplate(db, messId);
    const overrides = await db.menuDayOverride.findMany({
      where: { messId, date: { gte: toDbDate(from), lte: toDbDate(to) } },
      select: { date: true, mealTypeId: true, kind: true, note: true, items: true, updatedAt: true },
    });
    const windows = await windowsOf(db, messId, from, to);
    const versions = await versionsOf(db, messId, from, to);

    const mealTypes: DayMealType[] = types.map((t) => ({
      id: t.id,
      name: t.name,
      key: t.defaultKey,
      sortOrder: t.sortOrder,
      archived: t.archivedAt !== null,
    }));
    const days = buildDays({
      dates: eachDate(from, to),
      now: clock.now,
      businessDate: clock.businessDate,
      mealTypes,
      template: template?.rows ?? null,
      overrides: overrides.map((o) => ({ date: fromDbDate(o.date), mealTypeId: o.mealTypeId, value: overrideValueOf(o), updatedAt: o.updatedAt })),
      windows,
      versions,
    });
    return { ...clock, template: template?.ref ?? null, mealTypes, days };
  }

  function dayResponse(loaded: Loaded): MenuDayResponse {
    const day = loaded.days[0];
    if (!day) throw new Error("A day view needs exactly one date");
    return {
      now: loaded.now.toISOString(),
      businessDate: loaded.businessDate,
      timeZone: loaded.timeZone,
      date: day.date,
      weekday: day.weekday,
      template: loaded.template,
      meals: day.meals.map(mealView),
      archivedOverrides: day.archivedOverrides.map(({ type, override }) => ({
        mealTypeId: type.id,
        mealTypeName: type.name,
        kind: override.value.kind,
      })),
    };
  }

  /** The clock for a READ: the database clock (no lock needed: nothing is written). */
  async function readContext(tenant: TenantContext) {
    const mess = await prisma.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { timeZone: true } });
    return { ...(await readClock(prisma, mess.timeZone, options)), timeZone: mess.timeZone };
  }

  // ── Write helpers (inside the mess lock) ──────────────────────────────────────────────────────────

  async function windowOn(ctx: MenuTxContext, messId: string, mealTypeId: string, date: string): Promise<ServiceWindow | null> {
    const [row] = await ctx.tx.$queryRaw<{ startsAt: string; endsAt: string }[]>`
      SELECT to_char(starts_at AT TIME ZONE 'UTC', ${UTC_FORMAT}) AS "startsAt", to_char(ends_at AT TIME ZONE 'UTC', ${UTC_FORMAT}) AS "endsAt"
      FROM meal_window(${messId}::uuid, ${mealTypeId}::uuid, ${date}::date)`;
    return row ? { startsAt: new Date(row.startsAt), endsAt: new Date(row.endsAt) } : null;
  }

  /**
   * Every write starts here: the meal type must be one of THIS mess's (else 404) and active, the date not
   * past nor beyond the horizon, and the meal OPEN, all judged with the in-lock database clock.
   */
  async function assertWritable(ctx: MenuTxContext, tenant: TenantContext, date: string, mealTypeId: string): Promise<void> {
    const type = await ctx.tx.mealType.findFirst({ where: { id: mealTypeId, messId: tenant.messId }, select: { archivedAt: true } });
    if (!type) throw MEAL_TYPE_NOT_FOUND();
    if (type.archivedAt !== null) throw MEAL_TYPE_ARCHIVED();
    const window = await windowOn(ctx, tenant.messId, mealTypeId, date);
    const decision = decideOverrideWrite({ date, businessDate: ctx.businessDate, now: ctx.now, window });
    if (decision.ok) return;
    if (decision.reason === "MEAL_LOCKED") throw MEAL_LOCKED(decision.locksAt);
    throw decision.reason === "DATE_IN_PAST" ? DATE_IN_PAST() : BEYOND_HORIZON();
  }

  const findOverride = (ctx: MenuTxContext, tenant: TenantContext, date: string, mealTypeId: string) =>
    ctx.tx.menuDayOverride.findUnique({
      where: { messId_date_mealTypeId: { messId: tenant.messId, date: toDbDate(date), mealTypeId } },
      select: { id: true, kind: true, note: true, items: true },
    });

  async function inLockDay(ctx: MenuTxContext, tenant: TenantContext, date: string): Promise<MenuDayResponse> {
    return dayResponse(await load(ctx.tx, tenant.messId, date, date, ctx));
  }

  /** Upserts one override; writing exactly what is stored changes nothing and is not audited. */
  async function put(
    ctx: MenuTxContext,
    tenant: TenantContext,
    actor: Actor,
    date: string,
    mealTypeId: string,
    next: OverrideContent,
    extraAudit: Prisma.InputJsonObject = {},
  ): Promise<MenuDayResponse> {
    await assertWritable(ctx, tenant, date, mealTypeId);
    const existing = await findOverride(ctx, tenant, date, mealTypeId);
    if (existing && sameOverride(overrideValueOf(existing), next)) return inLockDay(ctx, tenant, date);

    const { note, items } = storedOverride(next);
    const data = {
      kind: next.kind,
      note,
      // NOT_SERVED stores SQL NULL items (a CHECK requires it); Prisma writes that only as DbNull.
      items: items === null ? Prisma.DbNull : (items as unknown as Prisma.InputJsonValue),
      updatedBy: actor.userId,
      updatedAt: ctx.now,
    };
    const saved = existing
      ? await ctx.tx.menuDayOverride.update({
          where: { id: existing.id },
          data,
          select: { id: true },
        })
      : await ctx.tx.menuDayOverride.create({
          data: { ...data, messId: tenant.messId, date: toDbDate(date), mealTypeId, createdAt: ctx.now },
          select: { id: true },
        });
    await recordAudit(ctx.tx, {
      action: "menu_override.set",
      actorUserId: actor.userId,
      messId: tenant.messId,
      targetType: "menu_day",
      targetId: saved.id,
      metadata: { date, mealTypeId, kind: next.kind, ...extraAudit },
      ipAddress: actor.ipAddress,
    });
    return inLockDay(ctx, tenant, date);
  }

  return {
    // ── Reads (no lock) ────────────────────────────────────────────────────────────────────────────

    /** One date: every active meal with its override, template cell, resolution, phase and latest version. */
    async day(tenant: TenantContext, date: string): Promise<MenuDayResponse> {
      return dayResponse(await load(prisma, tenant.messId, date, date, await readContext(tenant)));
    },

    /** Up to 62 dates, a compact status per active meal (for the calendar). Past dates may be read. */
    async calendar(tenant: TenantContext, range: { from: string; to: string }): Promise<MenuCalendarResponse> {
      const loaded = await load(prisma, tenant.messId, range.from, range.to, await readContext(tenant));
      return {
        now: loaded.now.toISOString(),
        businessDate: loaded.businessDate,
        timeZone: loaded.timeZone,
        template: loaded.template,
        mealTypes: loaded.mealTypes
          .filter((t) => !t.archived)
          .map((t) => ({ id: t.id, name: t.name, key: t.key as DefaultMealTypeKey | null, sortOrder: t.sortOrder })),
        days: loaded.days.map((day) => ({
          date: day.date,
          weekday: day.weekday,
          meals: day.meals.map((meal) => ({
            mealTypeId: meal.type.id,
            phase: meal.phase,
            locksAt: meal.window ? lockInstant(meal.window.startsAt).toISOString() : null,
            served: meal.resolved !== null,
            hasOverride: meal.override !== null,
            current: meal.current ? { version: meal.current.version, state: meal.current.state } : null,
            pendingChanges: meal.pendingChanges,
          })),
        })),
      };
    },

    // ── Writes (under the mess lock, one transaction each) ─────────────────────────────────────────

    /** Sets (creates or replaces) the override of one meal on one date. */
    async setOverride(tenant: TenantContext, date: string, mealTypeId: string, input: SetOverrideRequest, actor: Actor): Promise<MenuDayResponse> {
      const next: OverrideContent =
        input.kind === "NOT_SERVED" ? { kind: "NOT_SERVED" } : { kind: "CONTENT", content: { note: input.note, items: input.items } };
      return lock(tenant, actor, (ctx) => put(ctx, tenant, actor, date, mealTypeId, next));
    },

    /** Reverts one meal on one date to the template. Clearing when there is no override changes nothing. */
    async clearOverride(tenant: TenantContext, date: string, mealTypeId: string, actor: Actor): Promise<MenuDayResponse> {
      return lock(tenant, actor, async (ctx) => {
        await assertWritable(ctx, tenant, date, mealTypeId);
        const existing = await findOverride(ctx, tenant, date, mealTypeId);
        if (existing) {
          await ctx.tx.menuDayOverride.delete({ where: { id: existing.id } });
          await recordAudit(ctx.tx, {
            action: "menu_override.cleared",
            actorUserId: actor.userId,
            messId: tenant.messId,
            targetType: "menu_day",
            targetId: existing.id,
            metadata: { date, mealTypeId },
            ipAddress: actor.ipAddress,
          });
        }
        return inLockDay(ctx, tenant, date);
      });
    },

    /**
     * Copies a published version of this meal on this date into its override (CONTENT), so it can be
     * previewed and published again as a NEW version. The published version itself is only read.
     */
    async copyFromVersion(tenant: TenantContext, date: string, input: CopyFromVersionRequest, actor: Actor): Promise<MenuDayResponse> {
      return lock(tenant, actor, async (ctx) => {
        await assertWritable(ctx, tenant, date, input.mealTypeId);
        const version = await ctx.tx.publishedMeal.findFirst({
          where: { messId: tenant.messId, date: toDbDate(date), mealTypeId: input.mealTypeId, version: input.version },
          select: { state: true, note: true, items: { select: { name: true, description: true, note: true }, orderBy: { position: "asc" } } },
        });
        if (!version) throw AppError.notFound("Published version not found");
        if (version.state === "WITHDRAWN") {
          throw AppError.conflict("VERSION_WITHDRAWN", "That version withdrew the menu, so it has nothing to copy");
        }
        const content: MealContent = { note: version.note, items: version.items };
        return put(ctx, tenant, actor, date, input.mealTypeId, { kind: "CONTENT", content }, { fromVersion: input.version });
      });
    },
  };
}

export type MenuDayService = ReturnType<typeof createMenuDayService>;
