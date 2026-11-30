import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import type { DependencyStatus } from "../../src/modules/health/health.service.js";
import { createCapturingLogger } from "../helpers/capture-logger.js";

function buildApp(database: DependencyStatus = "up") {
  const capture = createCapturingLogger();
  const app = createApp({ logger: capture.logger, checkDatabase: async () => database });
  return { app, ...capture };
}

describe("GET /api/v1/health/live", () => {
  it("returns 200 without checking dependencies", async () => {
    const { app } = buildApp("down");
    const res = await request(app).get("/api/v1/health/live");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("is not written to the request log (avoids probe noise)", async () => {
    const { app, lines } = buildApp();
    await request(app).get("/api/v1/health/live");
    expect(lines().filter((l) => l["msg"] === "request completed")).toHaveLength(0);
  });
});

describe("GET /api/v1/health/ready", () => {
  it("returns 200 when the database is up", async () => {
    const { app } = buildApp("up");
    const res = await request(app).get("/api/v1/health/ready");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok", checks: { database: "up" } });
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("returns 503 when the database is down", async () => {
    const { app } = buildApp("down");
    const res = await request(app).get("/api/v1/health/ready");

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: "unavailable", checks: { database: "down" } });
  });
});

describe("request IDs", () => {
  it("generates a UUID request ID when none is supplied", async () => {
    const { app } = buildApp();
    const res = await request(app).get("/api/v1/health/live");
    expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("reuses a safe incoming X-Request-Id", async () => {
    const { app } = buildApp();
    const res = await request(app).get("/api/v1/health/live").set("X-Request-Id", "trace-abc_123.x");
    expect(res.headers["x-request-id"]).toBe("trace-abc_123.x");
  });

  it.each([
    ["too long", "a".repeat(65)],
    ["unsafe characters", "abc<script>"],
    ["log-injection attempt", "abc\\ninjected"],
  ])("replaces an incoming request ID that is %s", async (_label, value) => {
    const { app } = buildApp();
    const res = await request(app).get("/api/v1/health/live").set("X-Request-Id", value);
    expect(res.headers["x-request-id"]).not.toBe(value);
    expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("puts the same request ID in the error body, response header and log line", async () => {
    const { app, lines } = buildApp();
    const res = await request(app).get("/api/v1/nope");

    const requestId = res.headers["x-request-id"];
    expect(res.body.error.requestId).toBe(requestId);
    const logged = lines().find((l) => l["msg"] === "request completed");
    expect((logged?.["req"] as { id?: string } | undefined)?.id).toBe(requestId);
  });
});

describe("security headers", () => {
  it("does not reveal the framework and sets helmet's protective headers", async () => {
    const { app } = buildApp();
    const res = await request(app).get("/api/v1/health/live");

    expect(res.headers["x-powered-by"]).toBeUndefined();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["strict-transport-security"]).toBeDefined();
    expect(res.headers["content-security-policy"]).toBeDefined();
  });
});

describe("request logging", () => {
  it("logs method, path, status and duration, but never query strings or credentials", async () => {
    const { app, lines, raw } = buildApp();
    await request(app)
      .get("/api/v1/unknown?token=SECRET_QUERY_TOKEN")
      .set("Authorization", "Bearer SECRET_BEARER_TOKEN")
      .set("Cookie", "session=SECRET_COOKIE");

    const line = lines().find((l) => l["msg"] === "request completed");
    expect(line).toMatchObject({
      level: 40, // warn, because the response was 404
      req: { method: "GET", path: "/api/v1/unknown" },
      res: { statusCode: 404 },
    });
    expect(typeof line?.["responseTime"]).toBe("number");
    expect(raw()).not.toContain("SECRET_QUERY_TOKEN");
    expect(raw()).not.toContain("SECRET_BEARER_TOKEN");
    expect(raw()).not.toContain("SECRET_COOKIE");
  });
});
