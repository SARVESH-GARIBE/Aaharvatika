import { afterEach, describe, expect, it, vi } from "vitest";
import { createDatabaseHealthCheck, DEFAULT_HEALTH_CHECK_TIMEOUT_MS, type SqlPinger } from "../../src/modules/health/health.service.js";
import { createCapturingLogger } from "../helpers/capture-logger.js";

function countingPinger(behaviour: () => Promise<unknown>): SqlPinger & { calls: number } {
  const pinger = {
    calls: 0,
    $queryRaw: () => {
      pinger.calls++;
      return behaviour();
    },
  };
  return pinger;
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A query that stays pending until the test settles it. */
function controllable() {
  let settle!: { resolve: (v: unknown) => void; reject: (e: Error) => void };
  const db = countingPinger(
    () =>
      new Promise((resolve, reject) => {
        settle = { resolve, reject };
      }),
  );
  return { db, settle: () => settle };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("createDatabaseHealthCheck", () => {
  it('returns "up" when SELECT 1 succeeds', async () => {
    const { logger } = createCapturingLogger();
    const check = createDatabaseHealthCheck(countingPinger(async () => [{ "?column?": 1 }]), logger);
    await expect(check()).resolves.toBe("up");
  });

  it('returns "down" (does not throw) when the query fails, and logs only the error type', async () => {
    const { logger, raw } = createCapturingLogger();
    const failing = countingPinger(async () => {
      throw new Error("password authentication failed for user app (secret: hunter2)");
    });
    const check = createDatabaseHealthCheck(failing, logger);

    await expect(check()).resolves.toBe("down");
    expect(raw()).toContain("Database health check failed");
    expect(raw()).not.toContain("hunter2");
  });

  it('returns "down" within the timeout when the database hangs', async () => {
    const { logger } = createCapturingLogger();
    const hanging = countingPinger(() => new Promise(() => {}));
    const check = createDatabaseHealthCheck(hanging, logger, { timeoutMs: 50 });

    const started = Date.now();
    await expect(check()).resolves.toBe("down");
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("shares one in-flight query among concurrent callers (flood protection)", async () => {
    const { logger } = createCapturingLogger();
    const slow = countingPinger(async () => {
      await delay(50);
      return [1];
    });
    const check = createDatabaseHealthCheck(slow, logger, { cacheTtlMs: 0 });

    const results = await Promise.all(Array.from({ length: 50 }, () => check()));
    expect(results.every((status) => status === "up")).toBe(true);
    expect(slow.calls).toBe(1);
  });

  it("reuses a result within the cache window and re-checks after it expires", async () => {
    const { logger } = createCapturingLogger();
    let clock = 1_000;
    let healthy = true;
    const db = countingPinger(async () => {
      if (!healthy) throw new Error("down");
      return [1];
    });
    const check = createDatabaseHealthCheck(db, logger, { cacheTtlMs: 1_000, now: () => clock });

    await expect(check()).resolves.toBe("up");
    healthy = false;
    clock += 999;
    await expect(check()).resolves.toBe("up"); // cached
    expect(db.calls).toBe(1);

    clock += 1;
    await expect(check()).resolves.toBe("down"); // expired → re-checked
    expect(db.calls).toBe(2);
  });

  it("starts a fresh query after a failed one (no stuck in-flight state)", async () => {
    const { logger } = createCapturingLogger();
    let fail = true;
    const db = countingPinger(async () => {
      if (fail) throw new Error("boom");
      return [1];
    });
    const check = createDatabaseHealthCheck(db, logger, { cacheTtlMs: 0 });

    await expect(check()).resolves.toBe("down");
    fail = false;
    await expect(check()).resolves.toBe("up");
    expect(db.calls).toBe(2);
  });

  it("waits as long as the configured timeout: a 9 s query is up with a 10 s timeout, an 11 s one is down", async () => {
    vi.useFakeTimers();
    const { logger } = createCapturingLogger();
    const after = (ms: number) => countingPinger(() => new Promise((resolve) => setTimeout(() => resolve([1]), ms)));

    const nineSeconds = createDatabaseHealthCheck(after(9_000), logger, { timeoutMs: 10_000, cacheTtlMs: 0 });
    const a = nineSeconds();
    await vi.advanceTimersByTimeAsync(9_000);
    await expect(a).resolves.toBe("up");

    const elevenSeconds = createDatabaseHealthCheck(after(11_000), logger, { timeoutMs: 10_000, cacheTtlMs: 0 });
    const b = elevenSeconds();
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(b).resolves.toBe("down");
    await vi.advanceTimersByTimeAsync(1_000); // the late answer arrives and is ignored
  });

  it("keeps the 2 s library default when no timeout is given", async () => {
    vi.useFakeTimers();
    expect(DEFAULT_HEALTH_CHECK_TIMEOUT_MS).toBe(2_000);
    const { logger } = createCapturingLogger();
    const check = createDatabaseHealthCheck(countingPinger(() => new Promise(() => {})), logger);
    const result = check();
    await vi.advanceTimersByTimeAsync(1_999);
    let settled = false;
    void result.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe("down");
  });

  it("never starts a second query while a timed-out one is still running", async () => {
    const { logger } = createCapturingLogger();
    const { db, settle } = controllable();
    const check = createDatabaseHealthCheck(db, logger, { timeoutMs: 20, cacheTtlMs: 0 });

    await expect(check()).resolves.toBe("down"); // timed out; the query is still pending
    await expect(check()).resolves.toBe("down"); // waits on the SAME query again
    await expect(check()).resolves.toBe("down");
    expect(db.calls).toBe(1);

    // The stuck query finally answers during a later probe: that probe reports "up" without a new query.
    const later = check();
    settle().resolve([1]);
    await expect(later).resolves.toBe("up");
    expect(db.calls).toBe(1);

    // Once it has settled, the next probe starts a fresh query.
    const fresh = check();
    settle().resolve([1]);
    await expect(fresh).resolves.toBe("up");
    expect(db.calls).toBe(2);
  });

  it("a timed-out query that later fails leaves nothing behind (no unhandled rejection, next probe starts fresh)", async () => {
    const { logger } = createCapturingLogger();
    const { db, settle } = controllable();
    const check = createDatabaseHealthCheck(db, logger, { timeoutMs: 20, cacheTtlMs: 0 });

    await expect(check()).resolves.toBe("down");
    settle().reject(new Error("Connection terminated due to connection timeout")); // pg's own connect timeout, later
    await delay(10);

    const next = check();
    expect(db.calls).toBe(2);
    settle().resolve([1]);
    await expect(next).resolves.toBe("up");
  });
});
