import { PERMISSIONS, ROLE_PERMISSIONS, type MessRole } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";

/** How long a request waits for the mess lock before giving up with a retryable 503 (spec 8.2). */
export const DEFAULT_LOCK_TIMEOUT_MS = 3_000;
/** Upper bound for the whole transaction (the Prisma default of 5 s is tight for range operations later). */
const TRANSACTION_TIMEOUT_MS = 15_000;

export interface MenuTxOptions {
  lockTimeoutMs?: number;
  /**
   * TEST SEAM ONLY: replaces the database clock with a fixed instant, so time-zone and business-date
   * behaviour can be asserted deterministically. Never passed by the application (`app.ts`), and refused
   * outright when NODE_ENV is "production". The database's own triggers still use the real clock.
   */
  clock?: () => Date;
}

/** Fails closed: the seam cannot exist in a production process, even by accident. */
export function assertClockSeamAllowed(options: MenuTxOptions): void {
  if (options.clock && process.env["NODE_ENV"] === "production") {
    throw new Error("A fixed clock cannot be used in production");
  }
}

type Queryable = Pick<Prisma.TransactionClient, "$queryRaw">;

/**
 * The one reading of "now" and "today" for a mess: the database clock (or, in tests only, the fixed
 * instant). Instants come back as explicit UTC text, never a bare timestamptz (the driver would read that
 * in the database SESSION's time zone). `businessDate` is today's date in the mess's own zone.
 */
export async function readClock(
  db: Queryable,
  timeZone: string,
  options: MenuTxOptions,
): Promise<{ now: Date; businessDate: string }> {
  assertClockSeamAllowed(options);
  const fixed = options.clock?.().toISOString() ?? null;
  const [row] = await db.$queryRaw<{ now: string; business_date: string }[]>`
    SELECT to_char(t AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS now,
           to_char(t AT TIME ZONE ${timeZone}, 'YYYY-MM-DD') AS business_date
    FROM (SELECT COALESCE(${fixed}::timestamptz, clock_timestamp()) AS t) c`;
  if (!row) throw new Error("The database returned no clock reading");
  return { now: new Date(row.now), businessDate: row.business_date };
}

/** What every locked menu operation starts from. */
export interface MenuTxContext {
  tx: Prisma.TransactionClient;
  /** The DATABASE clock, read after the mess lock was granted: the only clock any rule may use. */
  now: Date;
  /** Today's date (YYYY-MM-DD) in the mess's time zone, from the same reading. */
  businessDate: string;
  /** The mess's IANA time zone. */
  timeZone: string;
  messStatus: "PENDING" | "ACTIVE" | "SUSPENDED";
  actorRole: MessRole;
}

/** Postgres `lock_not_available` (55P03) surfaces in several shapes through Prisma and its driver adapter. */
export function isLockTimeout(err: unknown): boolean {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const e = err as { code?: unknown; message?: unknown; meta?: { code?: unknown; message?: unknown }; cause?: unknown } | null;
  if (!e || typeof e !== "object") return false;
  if (e.meta?.code === "55P03") return true;
  if (/55P03|lock timeout|lock_timeout/i.test(text(e.message) + text(e.meta?.message))) return true;
  return e.cause !== undefined && e.cause !== err ? isLockTimeout(e.cause) : false;
}

/** The text a database error carries, wherever the driver put it (for mapping trigger and index errors). */
export function errorText(err: unknown): string {
  const e = err as { message?: unknown; meta?: { message?: unknown; driverAdapterError?: { cause?: { originalMessage?: unknown } } }; cause?: unknown } | null;
  if (!e || typeof e !== "object") return "";
  // A trigger's message raised with a mapped SQLSTATE (e.g. unique_violation → P2002) survives only in the adapter cause.
  const own = [e.message, e.meta?.message, e.meta?.driverAdapterError?.cause?.originalMessage].filter((v): v is string => typeof v === "string").join(" ");
  return e.cause !== undefined && e.cause !== err ? `${own} ${errorText(e.cause)}` : own;
}

/**
 * Turns the database's own refusals into the same client errors the service raises first. The
 * service checks every rule itself under the lock, so these fire only for the narrow races and
 * hand-written SQL the triggers and indexes exist to stop.
 */
export function mapDatabaseError(err: unknown): unknown {
  if (err instanceof AppError) return err;
  if (isLockTimeout(err)) {
    return new AppError(503, "MENU_BUSY", "Another change to this mess's menu setup is in progress. Please try again");
  }
  const text = errorText(err);
  if (text.includes("SERVICE_WINDOW_EFFECTIVE_DATE")) {
    return new AppError(
      409,
      "SERVICE_WINDOW_EFFECTIVE_DATE",
      "That change would affect a meal whose menu is already locked (or about to be)",
    );
  }
  if (text.includes("TIME_ZONE_LOCKED")) {
    return new AppError(409, "TIME_ZONE_LOCKED", "The time zone cannot change once the mess has service windows or published meals");
  }
  // Publishing re-checks every rule under the lock first; these are the commit-time backstops (spec 5.3).
  if (text.includes("MENU_LOCKED") || text.includes("VERSION_SEQUENCE")) {
    return new AppError(409, "PREVIEW_STALE", "The menu changed since it was previewed (or a meal reached its lock time). Preview again");
  }
  if (text.includes("SERVICE_WINDOW_MISSING")) {
    return new AppError(409, "SERVICE_WINDOW_MISSING", "A meal has no service window on that date, so it cannot be published");
  }
  if (text.includes("meal_types_active_name_unique")) {
    return new AppError(409, "MEAL_TYPE_EXISTS", "A meal type with this name already exists");
  }
  if (text.includes("menu_templates_active_name_unique")) {
    return new AppError(409, "TEMPLATE_NAME_EXISTS", "A template with this name already exists");
  }
  return err;
}

/**
 * Runs `work` in one transaction with the mess row locked, so changes to one mess's menu setup run one
 * at a time. Inside the lock it re-reads the ACTOR's membership (what the middleware saw may be stale),
 * then reads the database clock once. Everything the work decides about time uses that single reading.
 * Setup is allowed while the mess is PENDING; a SUSPENDED mess refuses everything.
 */
export async function withMessLock<T>(
  prisma: PrismaClient,
  tenant: TenantContext,
  actorUserId: string,
  options: MenuTxOptions,
  work: (ctx: MenuTxContext) => Promise<T>,
): Promise<T> {
  assertClockSeamAllowed(options);
  try {
    return await prisma.$transaction(
      async (tx) => {
        const lockTimeout = Math.max(1, Math.trunc(options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS));
        // SET LOCAL takes no bind parameters; the value is an integer we just computed.
        await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = ${lockTimeout}`);
        await tx.$queryRaw`SELECT 1 FROM messes WHERE id = ${tenant.messId}::uuid FOR UPDATE`;

        const member = await tx.messMember.findFirst({
          where: { messId: tenant.messId, userId: actorUserId, wrongNumberAt: null },
          select: { role: true, deactivatedAt: true, mess: { select: { status: true, timeZone: true } } },
        });
        if (!member || member.deactivatedAt !== null) throw AppError.forbidden();
        if (member.mess.status === "SUSPENDED") throw new AppError(403, "MESS_SUSPENDED", "This mess has been suspended");
        if (!ROLE_PERMISSIONS[member.role].includes(PERMISSIONS.MENUS_MANAGE)) throw AppError.forbidden();

        const clock = await readClock(tx, member.mess.timeZone, options);

        return work({
          tx,
          now: clock.now,
          businessDate: clock.businessDate,
          timeZone: member.mess.timeZone,
          messStatus: member.mess.status,
          actorRole: member.role,
        });
      },
      { timeout: TRANSACTION_TIMEOUT_MS },
    );
  } catch (err) {
    throw mapDatabaseError(err);
  }
}
