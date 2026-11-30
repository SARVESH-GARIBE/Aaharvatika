import type { Logger } from "pino";

export type DependencyStatus = "up" | "down";

/** Anything that can run `SELECT 1` — the Prisma client in production, a fake in tests. */
export interface SqlPinger {
  $queryRaw(query: TemplateStringsArray): Promise<unknown>;
}

export type DatabaseHealthCheck = () => Promise<DependencyStatus>;

export interface DatabaseHealthCheckOptions {
  /** Give up and report "down" after this long. */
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
 *  - concurrent callers share ONE in-flight query (at most one DB connection used), and
 *  - a result is reused for `cacheTtlMs`.
 * The failure reason is logged server-side; callers only learn up/down.
 */
export function createDatabaseHealthCheck(
  db: SqlPinger,
  logger: Logger,
  options: DatabaseHealthCheckOptions = {},
): DatabaseHealthCheck {
  const timeoutMs = options.timeoutMs ?? 2_000;
  const cacheTtlMs = options.cacheTtlMs ?? 1_000;
  const now = options.now ?? Date.now;

  let inFlight: Promise<DependencyStatus> | null = null;
  let cached: { status: DependencyStatus; at: number } | null = null;

  async function probe(): Promise<DependencyStatus> {
    try {
      await withTimeout(db.$queryRaw`SELECT 1`, timeoutMs);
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
