import type {
  MealVersionListResponse,
  MealVersionResponse,
  MealVersionSummary,
  PublishedMenusResponse,
  PublishedMenuView,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { createClosureLookup } from "../closures/closure-lookup.js";
import type { ClosureLookup } from "./closures.js";
import { addDays, eachDate } from "./domain/calendar.js";
import { dayMealKey } from "./domain/days.js";
import type { ServiceWindow } from "./domain/types.js";
import { buildPublishedMenusResponse, type DayInput } from "./domain/view.js";
import { fromDbDate, toDbDate, versionsOf, windowsOf } from "./menu-read.js";
import { assertClockSeamAllowed, readClock, type MenuTxOptions } from "./menu-tx.js";

type ReadDb = Pick<Prisma.TransactionClient, "$queryRaw" | "mess" | "publishedMeal">;

/**
 * THE published-menu read (spec 5.7). Every consumer (the messwala routes now, the kitchen routes and
 * later features) calls this one function, and its output goes through the allow-list serializer in
 * `domain/view.ts`. It returns, per date, each meal's CURRENT version when that version is PUBLISHED
 * (a withdrawn meal is simply absent), with the names copied at publish time, the live service status
 * and the LIVE closure. Nothing about drafts, templates, overrides, authors or history leaves here.
 */
export async function getPublishedMenus(
  db: ReadDb,
  messId: string,
  range: { from: string; to: string },
  options: { closures: ClosureLookup; clock: MenuTxOptions },
): Promise<PublishedMenusResponse> {
  const mess = await db.mess.findUniqueOrThrow({ where: { id: messId }, select: { id: true, name: true, timeZone: true } });
  const clock = await readClock(db, mess.timeZone, options.clock);
  const versions = await versionsOf(db, messId, range.from, range.to);
  const currentIds = [...versions.values()].filter((v) => v.state === "PUBLISHED").map((v) => v.id);
  const meals =
    currentIds.length === 0
      ? []
      : await db.publishedMeal.findMany({
          where: { messId, id: { in: currentIds } },
          select: {
            date: true,
            mealTypeId: true,
            mealTypeName: true,
            mealTypeKey: true,
            version: true,
            createdAt: true,
            note: true,
            items: { select: { id: true, name: true, description: true, note: true }, orderBy: { position: "asc" } },
          },
          orderBy: [{ date: "asc" }, { sortOrder: "asc" }, { mealTypeId: "asc" }],
        });
  const windows = await windowsOf(db, messId, range.from, range.to, false);
  const dates = eachDate(range.from, range.to);
  const closures = await options.closures.forDates(messId, dates, db);

  const days: DayInput[] = dates.map((date) => {
    const dayMeals = meals.filter((m) => fromDbDate(m.date) === date);
    const dayWindows = new Map<string, ServiceWindow>();
    for (const m of dayMeals) {
      const window = windows.get(dayMealKey(date, m.mealTypeId));
      if (window) dayWindows.set(m.mealTypeId, window);
    }
    return {
      date,
      closure: closures.get(date) ?? null,
      meals: dayMeals.map((m) => ({
        mealTypeId: m.mealTypeId,
        mealTypeName: m.mealTypeName,
        mealTypeKey: m.mealTypeKey,
        version: m.version,
        createdAt: m.createdAt,
        note: m.note,
        items: m.items,
      })),
      windows: dayWindows,
    };
  });
  return buildPublishedMenusResponse({ mess: { id: mess.id, name: mess.name }, now: clock.now, businessDate: clock.businessDate, timeZone: mess.timeZone, days });
}

/** The single-date shape: the same fields, flattened. */
export function singleDay(response: PublishedMenusResponse): PublishedMenuView {
  const [day] = response.days;
  if (!day) throw new Error("A single-date read needs exactly one date");
  return { mess: response.mess, now: response.now, businessDate: response.businessDate, timeZone: response.timeZone, ...day };
}

export interface PublishedMenuServiceOptions extends MenuTxOptions {
  closures?: ClosureLookup;
}

const VERSION_SELECT = {
  version: true,
  previousVersion: true,
  state: true,
  source: true,
  createdAt: true,
  publicationId: true,
  contentHash: true,
  itemCount: true,
  publisher: { select: { name: true } },
  publication: { select: { changeNote: true } },
} as const;

function versionSummary(row: {
  version: number;
  previousVersion: number | null;
  state: "PUBLISHED" | "WITHDRAWN";
  source: "TEMPLATE" | "OVERRIDE" | null;
  createdAt: Date;
  publicationId: string;
  contentHash: string;
  itemCount: number;
  publisher: { name: string } | null;
  publication: { changeNote: string | null };
}): MealVersionSummary {
  return {
    version: row.version,
    previousVersion: row.previousVersion,
    state: row.state,
    source: row.source,
    publishedAt: row.createdAt.toISOString(),
    publishedByName: row.publisher?.name ?? null,
    publicationId: row.publicationId,
    changeNote: row.publication.changeNote,
    contentHash: row.contentHash,
    itemCount: row.itemCount,
  };
}

/** Messwala reads: current published menus and the immutable version history of one meal. */
export function createPublishedMenuService(prisma: PrismaClient, options: PublishedMenuServiceOptions = {}) {
  assertClockSeamAllowed(options);
  const closures = options.closures ?? createClosureLookup(prisma);
  const readMess = (messId: string, range: { from: string; to: string }) =>
    // One snapshot, so versions, items and windows agree with each other.
    prisma.$transaction((tx) => getPublishedMenus(tx, messId, range, { closures, clock: options }), {
      isolationLevel: "RepeatableRead",
    });
  const read = (tenant: TenantContext, range: { from: string; to: string }) => readMess(tenant.messId, range);

  /** The meal type must be one of THIS mess's (archived ones included: their history stays readable). */
  async function assertMealType(tenant: TenantContext, mealTypeId: string): Promise<void> {
    const type = await prisma.mealType.findFirst({ where: { id: mealTypeId, messId: tenant.messId }, select: { id: true } });
    if (!type) throw AppError.notFound("Meal type not found");
  }

  return {
    range: (tenant: TenantContext, range: { from: string; to: string }) => read(tenant, range),

    /**
     * The same read for a mess resolved WITHOUT a session (the student menu link). Callers must already have
     * proved access to `messId` (see menu-share.service.ts); this never widens what the read returns.
     */
    forResolvedMess: (messId: string, range: { from: string; to: string }) => readMess(messId, range),

    /** `days` dates starting at the mess's TODAY (database clock, mess time zone): the client needs no clock. */
    async upcoming(tenant: TenantContext, days: number): Promise<PublishedMenusResponse> {
      const mess = await prisma.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { timeZone: true } });
      const { businessDate } = await readClock(prisma, mess.timeZone, options);
      return read(tenant, { from: businessDate, to: addDays(businessDate, days - 1) });
    },

    async date(tenant: TenantContext, date: string): Promise<PublishedMenuView> {
      return singleDay(await read(tenant, { from: date, to: date }));
    },

    /** Every version of one meal on one date, newest first. */
    async versions(tenant: TenantContext, date: string, mealTypeId: string): Promise<MealVersionListResponse> {
      await assertMealType(tenant, mealTypeId);
      const rows = await prisma.publishedMeal.findMany({
        where: { messId: tenant.messId, date: toDbDate(date), mealTypeId },
        select: VERSION_SELECT,
        orderBy: { version: "desc" },
      });
      return { date, mealTypeId, items: rows.map(versionSummary) };
    },

    /** One full historical snapshot, exactly as it was published. */
    async version(tenant: TenantContext, date: string, mealTypeId: string, version: number): Promise<MealVersionResponse> {
      await assertMealType(tenant, mealTypeId);
      const row = await prisma.publishedMeal.findFirst({
        where: { messId: tenant.messId, date: toDbDate(date), mealTypeId, version },
        select: {
          ...VERSION_SELECT,
          mealTypeName: true,
          mealTypeKey: true,
          note: true,
          items: { select: { id: true, name: true, description: true, note: true }, orderBy: { position: "asc" } },
        },
      });
      if (!row) throw AppError.notFound("Version not found");
      return {
        ...versionSummary(row),
        date,
        mealTypeId,
        mealTypeName: row.mealTypeName,
        mealTypeKey: row.mealTypeKey,
        note: row.note,
        items: row.items.map((i) => ({ id: i.id, name: i.name, description: i.description, note: i.note })),
      };
    },
  };
}

export type PublishedMenuService = ReturnType<typeof createPublishedMenuService>;
