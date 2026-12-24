import type {
  MenuDayTemplateRef,
  PreviewDayView,
  PreviewMealView,
  PreviewRequest,
  PreviewResponse,
  PublicationDetailResponse,
  PublicationListResponse,
  PublicationSummaryResponse,
  PublishRequest,
  PublishResponse,
  WithdrawRequest,
  WithdrawResponse,
} from "@aaharvatika/shared";
import { MENU_LIMITS } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import type { Actor } from "../mess/mess.service.js";
import { createClosureLookup } from "../closures/closure-lookup.js";
import type { ClosureLookup } from "./closures.js";
import { addDays, eachDate } from "./domain/calendar.js";
import { contentHash } from "./domain/canonical.js";
import { dayMealKey, type StoredOverride } from "./domain/days.js";
import { isOpen, lockInstant, phaseAt } from "./domain/phase.js";
import { planRange, type Plan, type PlannedMeal } from "./domain/publish.js";
import { parseStoredItems } from "./domain/templates.js";
import type { MealTypeRef, TemplateMealRow } from "./domain/types.js";
import { buildClosureView } from "./domain/view.js";
import { fromDbDate, publishedContentOf, templateRowsOf, toDbDate, versionsOf, windowsOf } from "./menu-read.js";
import { assertClockSeamAllowed, readClock, withMessLock, type MenuTxContext, type MenuTxOptions } from "./menu-tx.js";

/** Bounded work for a publish or withdraw (spec 5.3 item 10). */
const STATEMENT_TIMEOUT_MS = 10_000;
/** A withdrawal stores no items; its hash is the hash of "nothing". */
const EMPTY_CONTENT_HASH = contentHash({ note: null, items: [] });

const DATE_IN_PAST = () => AppError.conflict("DATE_IN_PAST", "Menus for dates that have already passed cannot be changed");
const BEYOND_HORIZON = () =>
  new AppError(400, "VALIDATION_ERROR", "Request validation failed", [
    { path: "to", message: `Choose dates within ${MENU_LIMITS.horizonDays} days from today` },
  ]);
const PREVIEW_STALE = () =>
  AppError.conflict("PREVIEW_STALE", "The menu changed since it was previewed (or a meal reached its lock time). Preview again");
const MESS_NOT_ACTIVE = () => AppError.messNotActive();
const TEMPLATE_NOT_FOUND = () => AppError.notFound("Template not found");
const TEMPLATE_ARCHIVED = () => AppError.conflict("TEMPLATE_ARCHIVED", "This template is archived. Restore it before publishing from it");

/** The validated bodies; `changeNote` may be left out by in-process callers. */
type PublishInput = Omit<PublishRequest, "changeNote"> & { changeNote?: string | null };
type WithdrawInput = Omit<WithdrawRequest, "changeNote"> & { changeNote?: string | null };

export interface PublicationServiceOptions extends MenuTxOptions {
  /** Where closed days come from (spec 4.1). Defaults to "every day is open". */
  closures?: ClosureLookup;
}

type Db = Pick<
  Prisma.TransactionClient,
  "$queryRaw" | "mealType" | "menuTemplate" | "menuTemplateMeal" | "menuDayOverride" | "publishedMeal"
>;

interface Clock {
  now: Date;
  businessDate: string;
  timeZone: string;
}

interface Loaded {
  template: MenuDayTemplateRef | null;
  mealTypes: MealTypeRef[];
  plan: Plan;
}

/** Every date of a request must be today or later (mess time zone) and within the horizon. */
function assertDates(range: { from: string; to: string }, businessDate: string): void {
  if (range.from < businessDate) throw DATE_IN_PAST();
  if (range.to > addDays(businessDate, MENU_LIMITS.horizonDays)) throw BEYOND_HORIZON();
}

function previewMealView(meal: PlannedMeal): PreviewMealView {
  const publishes = meal.status === "NEW" || meal.status === "CHANGED";
  const content = publishes ? meal.content : null;
  return {
    mealTypeId: meal.type.id,
    name: meal.type.name,
    status: meal.status,
    source: meal.source,
    currentVersion: meal.current?.version ?? null,
    nextVersion: meal.nextVersion,
    phase: meal.phase,
    locksAt: meal.window ? lockInstant(meal.window.startsAt).toISOString() : null,
    note: content?.note ?? null,
    items: (content?.items ?? []).map((i) => ({ name: i.name, description: i.description, note: i.note })),
    changes: meal.changes,
    warnings: meal.warnings,
    ...(meal.published !== undefined ? { published: meal.published } : {}),
    ...(meal.wouldDiffer !== undefined ? { wouldDiffer: meal.wouldDiffer } : {}),
  };
}

function summaryOf(row: {
  id: string;
  kind: "PUBLISH" | "WITHDRAW";
  fromDate: Date;
  toDate: Date;
  templateId: string | null;
  templateName: string | null;
  closedDaysPolicy: "SKIP" | "INCLUDE" | null;
  changeNote: string | null;
  createdCount: number;
  unchangedCount: number;
  skippedCount: number;
  createdAt: Date;
  publisher: { name: string } | null;
}): PublicationSummaryResponse {
  return {
    id: row.id,
    kind: row.kind,
    from: fromDbDate(row.fromDate),
    to: fromDbDate(row.toDate),
    templateId: row.templateId,
    templateName: row.templateName,
    closedDays: row.closedDaysPolicy === null ? null : row.closedDaysPolicy === "SKIP" ? "skip" : "include",
    changeNote: row.changeNote,
    createdCount: row.createdCount,
    unchangedCount: row.unchangedCount,
    skippedCount: row.skippedCount,
    publishedByName: row.publisher?.name ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

const SUMMARY_SELECT = {
  id: true,
  kind: true,
  fromDate: true,
  toDate: true,
  templateId: true,
  templateName: true,
  closedDaysPolicy: true,
  changeNote: true,
  createdCount: true,
  unchangedCount: true,
  skippedCount: true,
  createdAt: true,
  publisher: { select: { name: true } },
} as const;

/**
 * Preview, publish, withdraw and the operation history of ONE mess at a time (spec Step 6).
 *
 * Preview and publish run the SAME pure planner (`planRange`). Publishing re-plans inside the mess lock
 * with the post-lock database clock and refuses with 409 PREVIEW_STALE unless the digest equals the one
 * the client previewed, so what is written is exactly what was shown. Every published or withdrawn meal
 * is a NEW immutable row (the database refuses UPDATE and DELETE); a meal that is not OPEN is never
 * written, only reported as LOCKED. The database re-checks the lock instant at COMMIT as a backstop.
 */
export function createPublicationService(prisma: PrismaClient, options: PublicationServiceOptions = {}) {
  assertClockSeamAllowed(options);
  const closures = options.closures ?? createClosureLookup(prisma);

  async function templateFor(db: Db, messId: string, templateId: string | null): Promise<{ ref: MenuDayTemplateRef; rows: TemplateMealRow[] } | null> {
    if (templateId === null) return null;
    const template = await db.menuTemplate.findFirst({
      where: { id: templateId, messId },
      select: { id: true, name: true, revision: true, archivedAt: true },
    });
    if (!template) throw TEMPLATE_NOT_FOUND();
    if (template.archivedAt !== null) throw TEMPLATE_ARCHIVED();
    return { ref: { id: template.id, name: template.name, revision: template.revision }, rows: await templateRowsOf(db, messId, template.id) };
  }

  /** Everything the planner needs, read sequentially (`db` may be an interactive transaction). */
  async function load(db: Db, messId: string, input: PreviewRequest, clock: Clock): Promise<Loaded> {
    const template = await templateFor(db, messId, input.templateId);
    const types = await db.mealType.findMany({
      where: { messId, archivedAt: null },
      select: { id: true, name: true, defaultKey: true, sortOrder: true },
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    });
    const mealTypes: MealTypeRef[] = types.map((t) => ({ id: t.id, name: t.name, key: t.defaultKey, sortOrder: t.sortOrder }));
    const overrideRows = await db.menuDayOverride.findMany({
      where: { messId, date: { gte: toDbDate(input.from), lte: toDbDate(input.to) } },
      select: { date: true, mealTypeId: true, kind: true, note: true, items: true, updatedAt: true },
    });
    const overrides: StoredOverride[] = overrideRows.map((o) => ({
      date: fromDbDate(o.date),
      mealTypeId: o.mealTypeId,
      value: o.kind === "NOT_SERVED" ? { kind: "NOT_SERVED" } : { kind: "CONTENT", content: { note: o.note, items: parseStoredItems(o.items) } },
      updatedAt: o.updatedAt,
    }));
    const windows = await windowsOf(db, messId, input.from, input.to);
    const versions = await versionsOf(db, messId, input.from, input.to);
    const publishedIds = [...versions.values()].filter((v) => v.state === "PUBLISHED").map((v) => v.id);
    const contentById = await publishedContentOf(db, messId, publishedIds);
    const currentContent = new Map(
      [...versions.entries()].flatMap(([key, v]) => {
        const content = contentById.get(v.id);
        return content ? [[key, content] as const] : [];
      }),
    );
    const dates = eachDate(input.from, input.to);
    const plan = planRange({
      dates,
      now: clock.now,
      mealTypes,
      template: template?.rows ?? null,
      overrides,
      windows,
      versions,
      currentContent,
      closures: await closures.forDates(messId, dates, db),
      closedDays: input.closedDays,
    });
    return { template: template?.ref ?? null, mealTypes, plan };
  }

  function previewResponse(loaded: Loaded, clock: Clock, closedDays: "skip" | "include"): PreviewResponse {
    return {
      now: clock.now.toISOString(),
      businessDate: clock.businessDate,
      timeZone: clock.timeZone,
      digest: loaded.plan.digest,
      template: loaded.template,
      closedDays,
      days: loaded.plan.days.map(
        (day): PreviewDayView => ({
          date: day.date,
          weekday: day.weekday,
          closure: buildClosureView(day.closure),
          meals: day.meals.map(previewMealView),
          ignored: day.ignored,
        }),
      ),
      totals: loaded.plan.totals,
    };
  }

  /** Locked writes that change published meals: ACTIVE mess only, bounded statements. */
  async function lockedForPublishing<T>(tenant: TenantContext, actor: Actor, work: (ctx: MenuTxContext) => Promise<T>): Promise<T> {
    return withMessLock(prisma, tenant, actor.userId, options, async (ctx) => {
      // withMessLock admits a PENDING mess (setup); publishing and withdrawing need an ACTIVE one.
      if (ctx.messStatus === "SUSPENDED") throw MESS_NOT_ACTIVE();
      await ctx.tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
      return work(ctx);
    });
  }

  /**
   * The last check before COMMIT (spec 5.3 item 4): a fresh clock reading, and every written meal must
   * still be before its lock instant. The deferred database trigger repeats this at COMMIT itself.
   */
  async function assertStillOpen(ctx: MenuTxContext, written: ReadonlyArray<{ date: string; mealTypeId: string }>, messId: string) {
    if (written.length === 0) return;
    const { now } = await readClock(ctx.tx, ctx.timeZone, options);
    const dates = written.map((w) => w.date).sort();
    const windows = await windowsOf(ctx.tx, messId, dates[0]!, dates.at(-1)!, false);
    for (const w of written) {
      const window = windows.get(dayMealKey(w.date, w.mealTypeId));
      if (!window || !isOpen(phaseAt(now, window))) throw PREVIEW_STALE();
    }
  }

  /** Inserts versions and their items in three statements. */
  async function insertMeals(
    ctx: MenuTxContext,
    rows: Array<{
      date: string;
      mealTypeId: string;
      version: number;
      state: "PUBLISHED" | "WITHDRAWN";
      source: "TEMPLATE" | "OVERRIDE" | null;
      type: { name: string; key: string | null; sortOrder: number };
      note: string | null;
      contentHash: string;
      items: ReadonlyArray<{ name: string; description: string | null; note: string | null }>;
    }>,
    messId: string,
    publicationId: string,
    actor: Actor,
  ): Promise<void> {
    const created = await ctx.tx.publishedMeal.createManyAndReturn({
      data: rows.map((r) => ({
        messId,
        date: toDbDate(r.date),
        mealTypeId: r.mealTypeId,
        version: r.version,
        previousVersion: r.version === 1 ? null : r.version - 1,
        state: r.state,
        source: r.source,
        publicationId,
        mealTypeName: r.type.name,
        mealTypeKey: r.type.key,
        sortOrder: r.type.sortOrder,
        note: r.note,
        contentHash: r.contentHash,
        itemCount: r.items.length,
        publishedBy: actor.userId,
      })),
      select: { id: true, date: true, mealTypeId: true },
    });
    const idOf = new Map(created.map((c) => [dayMealKey(fromDbDate(c.date), c.mealTypeId), c.id]));
    const items = rows.flatMap((r) =>
      r.items.map((item, position) => ({
        messId,
        publishedMealId: idOf.get(dayMealKey(r.date, r.mealTypeId))!,
        position,
        name: item.name,
        description: item.description,
        note: item.note,
      })),
    );
    if (items.length > 0) await ctx.tx.publishedMealItem.createMany({ data: items });
  }

  return {
    /** What publishing this range would do, with no side effects. Allowed while the mess is PENDING. */
    async preview(tenant: TenantContext, input: PreviewRequest): Promise<PreviewResponse> {
      const mess = await prisma.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { timeZone: true } });
      const clock: Clock = { ...(await readClock(prisma, mess.timeZone, options)), timeZone: mess.timeZone };
      assertDates(input, clock.businessDate);
      // One consistent snapshot: every read sees the same committed state.
      const loaded = await prisma.$transaction((tx) => load(tx, tenant.messId, input, clock), {
        isolationLevel: "RepeatableRead",
      });
      return previewResponse(loaded, clock, input.closedDays);
    },

    /** Publishes the previewed range: one new version per NEW / CHANGED meal; everything else reported. */
    async publish(tenant: TenantContext, input: PublishInput, actor: Actor): Promise<PublishResponse> {
      return lockedForPublishing(tenant, actor, async (ctx) => {
        assertDates(input, ctx.businessDate);
        const loaded = await load(ctx.tx, tenant.messId, input, ctx);
        if (loaded.plan.digest !== input.digest) throw PREVIEW_STALE();

        const meals = loaded.plan.days.flatMap((d) => d.meals);
        const toPublish = meals.filter((m) => m.status === "NEW" || m.status === "CHANGED");
        const response: PublishResponse = {
          publicationId: null,
          created: toPublish.map((m) => ({ date: m.date, mealTypeId: m.type.id, version: m.nextVersion! })),
          unchanged: meals.filter((m) => m.status === "UNCHANGED").map((m) => ({ date: m.date, mealTypeId: m.type.id })),
          skipped: meals.flatMap((m) =>
            m.status === "EMPTY" || m.status === "CLOSED" || m.status === "LOCKED" || m.status === "NO_WINDOW"
              ? [{ date: m.date, mealTypeId: m.type.id, reason: m.status }]
              : [],
          ),
        };
        // Nothing to publish (or a repeat of a publish that succeeded): nothing is written.
        if (toPublish.length === 0) return response;

        const publication = await ctx.tx.menuPublication.create({
          data: {
            messId: tenant.messId,
            kind: "PUBLISH",
            fromDate: toDbDate(input.from),
            toDate: toDbDate(input.to),
            templateId: loaded.template?.id ?? null,
            templateName: loaded.template?.name ?? null,
            closedDaysPolicy: input.closedDays === "include" ? "INCLUDE" : "SKIP",
            changeNote: input.changeNote ?? null,
            digest: loaded.plan.digest,
            createdCount: response.created.length,
            unchangedCount: response.unchanged.length,
            skippedCount: response.skipped.length,
            publishedBy: actor.userId,
          },
          select: { id: true },
        });
        await insertMeals(
          ctx,
          toPublish.map((m) => ({
            date: m.date,
            mealTypeId: m.type.id,
            version: m.nextVersion!,
            state: "PUBLISHED",
            source: m.source,
            type: m.type,
            note: m.content!.note,
            contentHash: m.contentHash!,
            items: m.content!.items,
          })),
          tenant.messId,
          publication.id,
          actor,
        );

        const skippedByReason: Record<string, number> = {};
        for (const s of response.skipped) skippedByReason[s.reason] = (skippedByReason[s.reason] ?? 0) + 1;
        await recordAudit(ctx.tx, {
          action: "menu.published",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "menu_publication",
          targetId: publication.id,
          metadata: {
            publicationId: publication.id,
            from: input.from,
            to: input.to,
            templateId: loaded.template?.id ?? null,
            closedDays: input.closedDays,
            created: response.created,
            unchangedCount: response.unchanged.length,
            skipped: skippedByReason,
            digest: loaded.plan.digest,
          },
          ipAddress: actor.ipAddress,
        });
        await assertStillOpen(ctx, response.created, tenant.messId);
        return { ...response, publicationId: publication.id };
      });
    },

    /**
     * Withdraws every PUBLISHED, OPEN meal in the range by appending a WITHDRAWN version (no items).
     * Locked meals and meals with nothing published are reported, never an error.
     */
    async withdraw(tenant: TenantContext, input: WithdrawInput, actor: Actor): Promise<WithdrawResponse> {
      return lockedForPublishing(tenant, actor, async (ctx) => {
        assertDates(input, ctx.businessDate);
        const types = await ctx.tx.mealType.findMany({
          where: { messId: tenant.messId },
          select: { id: true, name: true, defaultKey: true, sortOrder: true, archivedAt: true },
          orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
        });
        const versions = await versionsOf(ctx.tx, tenant.messId, input.from, input.to);
        const windows = await windowsOf(ctx.tx, tenant.messId, input.from, input.to, false);

        const withdrawn: WithdrawResponse["withdrawn"] = [];
        const skipped: WithdrawResponse["skipped"] = [];
        const rows: Parameters<typeof insertMeals>[1] = [];
        for (const date of eachDate(input.from, input.to)) {
          for (const type of types) {
            const key = dayMealKey(date, type.id);
            const current = versions.get(key);
            // Archived meal types are listed only when they have something on this date.
            if (type.archivedAt !== null && !current) continue;
            if (!current || current.state !== "PUBLISHED") {
              skipped.push({ date, mealTypeId: type.id, reason: "NOT_PUBLISHED" });
              continue;
            }
            const window = windows.get(key);
            if (!window || !isOpen(phaseAt(ctx.now, window))) {
              skipped.push({ date, mealTypeId: type.id, reason: "LOCKED" });
              continue;
            }
            const version = current.version + 1;
            withdrawn.push({ date, mealTypeId: type.id, version });
            rows.push({
              date,
              mealTypeId: type.id,
              version,
              state: "WITHDRAWN",
              source: null,
              type: { name: type.name, key: type.defaultKey, sortOrder: type.sortOrder },
              note: null,
              contentHash: EMPTY_CONTENT_HASH,
              items: [],
            });
          }
        }
        if (rows.length === 0) return { publicationId: null, withdrawn, skipped };

        const publication = await ctx.tx.menuPublication.create({
          data: {
            messId: tenant.messId,
            kind: "WITHDRAW",
            fromDate: toDbDate(input.from),
            toDate: toDbDate(input.to),
            changeNote: input.changeNote ?? null,
            createdCount: withdrawn.length,
            unchangedCount: 0,
            skippedCount: skipped.length,
            publishedBy: actor.userId,
          },
          select: { id: true },
        });
        await insertMeals(ctx, rows, tenant.messId, publication.id, actor);
        await recordAudit(ctx.tx, {
          action: "menu.withdrawn",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "menu_publication",
          targetId: publication.id,
          metadata: { publicationId: publication.id, from: input.from, to: input.to, withdrawn },
          ipAddress: actor.ipAddress,
        });
        await assertStillOpen(ctx, withdrawn, tenant.messId);
        return { publicationId: publication.id, withdrawn, skipped };
      });
    },

    /** Publish and withdraw operations, newest first. */
    async list(tenant: TenantContext, page: { limit: number; offset: number }): Promise<PublicationListResponse> {
      const where = { messId: tenant.messId };
      const [rows, total] = await prisma.$transaction([
        prisma.menuPublication.findMany({
          where,
          select: SUMMARY_SELECT,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: page.limit,
          skip: page.offset,
        }),
        prisma.menuPublication.count({ where }),
      ]);
      return { items: rows.map(summaryOf), total, limit: page.limit, offset: page.offset };
    },

    /** One operation and the versions it wrote. Another mess's publication is "not found". */
    async get(tenant: TenantContext, publicationId: string): Promise<PublicationDetailResponse> {
      const row = await prisma.menuPublication.findFirst({
        where: { id: publicationId, messId: tenant.messId },
        select: {
          ...SUMMARY_SELECT,
          meals: {
            select: { date: true, mealTypeId: true, mealTypeName: true, version: true, state: true },
            orderBy: [{ date: "asc" }, { sortOrder: "asc" }, { mealTypeId: "asc" }],
          },
        },
      });
      if (!row) throw AppError.notFound("Publication not found");
      return {
        ...summaryOf(row),
        meals: row.meals.map((m) => ({ date: fromDbDate(m.date), mealTypeId: m.mealTypeId, mealTypeName: m.mealTypeName, version: m.version, state: m.state })),
      };
    },
  };
}

export type PublicationService = ReturnType<typeof createPublicationService>;
