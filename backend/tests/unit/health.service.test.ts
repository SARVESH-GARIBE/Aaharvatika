import { describe, expect, it } from "vitest";
import { createDatabaseHealthCheck, type SqlPinger } from "../../src/modules/health/health.service.js";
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
});
