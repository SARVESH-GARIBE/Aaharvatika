import type { Logger } from "pino";

export type DependencyStatus = "up" | "down";

/** Anything that can run `SELECT 1` — the Prisma client in production, a fake in tests. */
export interface SqlPinger {
  $queryRaw(query: TemplateStringsArray): Promise<unknown>;
}

export type DatabaseHealthCheck = () => Promise<DependencyStatus>;

/** Library default; production passes its own (see PRODUCTION_HEALTH_CHECK_TIMEOUT_MS in server.ts). */
export const DEFAULT_HEALTH_CHECK_TIMEOUT_MS = 2_000;

export interface DatabaseHealthCheckOptions {
  /** Give up and report "down" after this long (default DEFAULT_HEALTH_CHECK_TIMEOUT_MS). */
  timeoutMs?: number;
  /** Reuse a result for this long, so frequent probes do not each hit the database. */
  cacheTtlMs?: number;
  /** Clock, injectable for tests. */
  now?: () => number;
}

class TimeoutError extends Error {
  constructor(ms: number) {
    super(`Timed out after ${ms} ms`);
    this.name = "TimeoutError";
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(ms)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Builds a database health check that never throws and never hangs:
 * it resolves "up" if `SELECT 1` succeeds within `timeoutMs`, otherwise "down".
 *
 * The readiness endpoint is public, so the check is protected against floods:
 *  - concurrent callers share ONE in-flight query (at most one DB connection used),
 *  - a result is reused for `cacheTtlMs`, and
 *  - a timed-out `SELECT 1` is not abandoned and replaced: it keeps running (it cannot be cancelled), and later
 *    probes wait on THAT query, each with its own timeout, until it settles. So a slow or unreachable database
 *    never has more than one health query (and one pool connection request) outstanding.
 * The failure reason is logged server-side; callers only learn up/down.
 */
export function createDatabaseHealthCheck(
  db: SqlPinger,
  logger: Logger,
  options: DatabaseHealthCheckOptions = {},
): DatabaseHealthCheck {
  const timeoutMs = options.timeoutMs ?? DEFAULT_HEALTH_CHECK_TIMEOUT_MS;
  const cacheTtlMs = options.cacheTtlMs ?? 1_000;
  const now = options.now ?? Date.now;

  let inFlight: Promise<DependencyStatus> | null = null;
  let cached: { status: DependencyStatus; at: number } | null = null;
  /** The database query itself; may outlive the probe that started it when that probe timed out. */
  let query: Promise<unknown> | null = null;

  async function probe(): Promise<DependencyStatus> {
    try {
      // Start a query only when none is still running; its rejection is always observed by the race below.
      query ??= db.$queryRaw`SELECT 1`.finally(() => {
        query = null;
      });
      await withTimeout(query, timeoutMs);
      return "up";
    } catch (err) {
      const reason = err instanceof Error ? err.name : "UnknownError";
      logger.warn({ reason }, "Database health check failed");
      return "down";
    }
  }

  return () => {
    if (cached && now() - cached.at < cacheTtlMs) {
      return Promise.resolve(cached.status);
    }
    if (!inFlight) {
      inFlight = probe()
        .then((status) => {
          cached = { status, at: now() };
          return status;
        })
        .finally(() => {
          inFlight = null;
        });
    }
    return inFlight;
  };
}
