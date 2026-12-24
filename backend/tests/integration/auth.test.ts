import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { AppConfig } from "../../src/app.js";
import { hashSessionToken } from "../../src/modules/auth/session-token.js";
import { buildTestApp } from "../helpers/app.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";

const prisma = createTestPrisma();
const PASSWORD = "correct horse battery";
const COOKIE = "aaharvatika_session";

afterAll(() => prisma.$disconnect());
beforeEach(() => resetDatabase(prisma));

function app(config: Partial<AppConfig> = {}): Express {
  return buildTestApp({ prisma, config }).app;
}

function sessionCookieFrom(res: request.Response): string | undefined {
  const header = res.headers["set-cookie"] as unknown as string[] | undefined;
  return header?.find((c) => c.startsWith(`${COOKIE}=`));
}

function tokenFrom(res: request.Response): string {
  const cookie = sessionCookieFrom(res);
  if (!cookie) throw new Error("no session cookie");
  return cookie.split(";")[0]!.split("=")[1]!;
}

async function register(server: Express, email = "asha@example.com", password = PASSWORD) {
  return request(server).post("/api/v1/auth/register").send({ email, name: "Asha", password });
}

describe("POST /api/v1/auth/register", () => {
  it("creates the account, signs in with a hardened cookie, and returns no secrets", async () => {
    const res = await register(app(), "  Asha@Example.COM ");

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      user: { id: expect.any(String), email: "asha@example.com", name: "Asha" },
      language: "en",
      memberships: [],
    });
    const cookie = sessionCookieFrom(res) ?? "";
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//);
    expect(JSON.stringify(res.body)).not.toMatch(/password|hash/i);
  });

  it("stores a scrypt hash, never the password, and only the token's hash", async () => {
    const res = await register(app());
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "asha@example.com" } });
    expect(user.passwordHash).toMatch(/^scrypt\$/);
    expect(user.passwordHash).not.toContain(PASSWORD);

    const token = tokenFrom(res);
    const sessions = await prisma.session.findMany();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.tokenHash).toBe(hashSessionToken(token));
    expect(sessions[0]?.tokenHash).not.toBe(token);
  });

  it("rejects a duplicate email regardless of case (409)", async () => {
    const server = app();
    await register(server, "asha@example.com");
    const res = await register(server, "ASHA@example.com");
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("EMAIL_TAKEN");
    expect(await prisma.user.count()).toBe(1);
  });

  it.each([
    ["short password", { email: "a@example.com", name: "A", password: "short" }],
    ["invalid email", { email: "not-an-email", name: "A", password: PASSWORD }],
    ["blank name", { email: "a@example.com", name: "   ", password: PASSWORD }],
    ["missing fields", {}],
  ])("rejects %s with 400 and does not echo the password", async (_label, body) => {
    const res = await request(app()).post("/api/v1/auth/register").send(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_ERROR");
    expect(JSON.stringify(res.body)).not.toContain("short\"");
    expect(await prisma.user.count()).toBe(0);
  });

  it("records an audit entry", async () => {
    await register(app());
    const audit = await prisma.auditLog.findMany();
    expect(audit.map((a) => a.action)).toEqual(["auth.registered"]);
  });
});

describe("POST /api/v1/auth/login", () => {
  it("signs in and issues a NEW session, revoking the one the browser had (fixation defence)", async () => {
    const server = app();
    const first = await register(server);
    const oldToken = tokenFrom(first);

    const res = await request(server)
      .post("/api/v1/auth/login")
      .set("Cookie", `${COOKIE}=${oldToken}`)
      .send({ email: "ASHA@example.com", password: PASSWORD });

    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe("asha@example.com");
    const newToken = tokenFrom(res);
    expect(newToken).not.toBe(oldToken);

    const old = await prisma.session.findUniqueOrThrow({ where: { tokenHash: hashSessionToken(oldToken) } });
    expect(old.revokedAt).not.toBeNull();
    const me = await request(server).get("/api/v1/auth/me").set("Cookie", `${COOKIE}=${oldToken}`);
    expect(me.status).toBe(401);
  });

  it("gives the same 401 for a wrong password, an unknown email and a disabled account", async () => {
    const server = app();
    await register(server, "asha@example.com");
    await register(server, "ravi@example.com");
    await prisma.user.update({ where: { email: "ravi@example.com" }, data: { status: "DISABLED" } });

    const responses = await Promise.all([
      request(server).post("/api/v1/auth/login").send({ email: "asha@example.com", password: "wrong password!!" }),
      request(server).post("/api/v1/auth/login").send({ email: "nobody@example.com", password: PASSWORD }),
      request(server).post("/api/v1/auth/login").send({ email: "ravi@example.com", password: PASSWORD }),
    ]);
    for (const res of responses) {
      expect(res.status).toBe(401);
      expect(res.body.error).toMatchObject({ code: "INVALID_CREDENTIALS", message: "Invalid email or password" });
      expect(sessionCookieFrom(res)).toBeUndefined();
    }

    const failures = await prisma.auditLog.findMany({ where: { action: "auth.login_failed" } });
    expect(failures.map((f) => (f.metadata as { reason: string }).reason).sort()).toEqual([
      "account_disabled",
      "unknown_email",
      "wrong_password",
    ]);
  });

  it("never signs in an account that has no password, even with the timing dummy password", async () => {
    // Regression guard: login verifies against a dummy hash when there is no real one.
    await prisma.user.create({ data: { email: "nopass@example.com", name: "No Password" } });
    const server = app();
    for (const password of ["dummy-password-for-timing", PASSWORD]) {
      const res = await request(server).post("/api/v1/auth/login").send({ email: "nopass@example.com", password });
      expect(res.status).toBe(401);
      expect(sessionCookieFrom(res)).toBeUndefined();
    }
    expect(await prisma.session.count()).toBe(0);
  });

  it("requires JSON (form posts are rejected: CSRF defence)", async () => {
    const res = await request(app())
      .post("/api/v1/auth/login")
      .type("form")
      .send({ email: "asha@example.com", password: PASSWORD });
    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe("UNSUPPORTED_MEDIA_TYPE");
  });
});

describe("sessions", () => {
  it("GET /me works with the cookie and returns 401 without it or with a forged one", async () => {
    const server = app();
    const token = tokenFrom(await register(server));

    expect((await request(server).get("/api/v1/auth/me").set("Cookie", `${COOKIE}=${token}`)).status).toBe(200);
    expect((await request(server).get("/api/v1/auth/me")).status).toBe(401);
    expect((await request(server).get("/api/v1/auth/me").set("Cookie", `${COOKIE}=${"A".repeat(43)}`)).status).toBe(401);
    expect((await request(server).get("/api/v1/auth/me").set("Cookie", `${COOKIE}=garbage`)).status).toBe(401);
  });

  it("rejects an expired session", async () => {
    const server = app();
    const token = tokenFrom(await register(server));
    await prisma.session.updateMany({ data: { createdAt: new Date(Date.now() - 7_200_000), expiresAt: new Date(Date.now() - 1_000) } });
    expect((await request(server).get("/api/v1/auth/me").set("Cookie", `${COOKIE}=${token}`)).status).toBe(401);
  });

  it("rejects the session of a user disabled after signing in (immediately)", async () => {
    const server = app();
    const token = tokenFrom(await register(server));
    await prisma.user.updateMany({ data: { status: "DISABLED" } });
    expect((await request(server).get("/api/v1/auth/me").set("Cookie", `${COOKIE}=${token}`)).status).toBe(401);
  });

  it("POST /logout revokes the session server-side and clears the cookie", async () => {
    const server = app();
    const token = tokenFrom(await register(server));

    const res = await request(server).post("/api/v1/auth/logout").set("Cookie", `${COOKIE}=${token}`).send({});
    expect(res.status).toBe(204);
    expect(sessionCookieFrom(res)).toMatch(/Expires=Thu, 01 Jan 1970/);

    // The old token is dead even if a copy of the cookie was kept.
    expect((await request(server).get("/api/v1/auth/me").set("Cookie", `${COOKIE}=${token}`)).status).toBe(401);
    expect(await prisma.auditLog.count({ where: { action: "auth.logged_out" } })).toBe(1);
  });

  it("uses the Secure __Host- cookie when configured for HTTPS", async () => {
    const res = await register(app({ cookieSecure: true }));
    const header = (res.headers["set-cookie"] as unknown as string[])[0] ?? "";
    expect(header).toMatch(/^__Host-aaharvatika_session=/);
    expect(header).toMatch(/Secure/);
  });
});

describe("rate limiting", () => {
  it("blocks an email after repeated failed logins — even with the right password", async () => {
    const server = app({
      authRateLimits: { perIp: { limit: 100, windowMs: 60_000 }, failedLoginsPerEmail: { limit: 3, windowMs: 60_000 } },
    });
    await register(server);
    for (let i = 0; i < 3; i++) {
      const res = await request(server).post("/api/v1/auth/login").send({ email: "asha@example.com", password: "wrong password!!" });
      expect(res.status).toBe(401);
    }
    const blocked = await request(server).post("/api/v1/auth/login").send({ email: "Asha@Example.com", password: PASSWORD });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("TOO_MANY_REQUESTS");

    // Another account is unaffected.
    await register(server, "ravi@example.com");
    const other = await request(server).post("/api/v1/auth/login").send({ email: "ravi@example.com", password: PASSWORD });
    expect(other.status).toBe(200);
  });

  it("limits auth requests per IP", async () => {
    const server = app({
      authRateLimits: { perIp: { limit: 2, windowMs: 60_000 }, failedLoginsPerEmail: { limit: 100, windowMs: 60_000 } },
    });
    expect((await register(server, "a1@example.com")).status).toBe(201);
    expect((await register(server, "a2@example.com")).status).toBe(201);
    const third = await register(server, "a3@example.com");
    expect(third.status).toBe(429);
    expect(third.headers["ratelimit"]).toBeDefined();
  });
});
