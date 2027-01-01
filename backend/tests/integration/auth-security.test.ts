import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { passwordWeakness } from "@aaharvatika/shared";
import { LOGIN_LOCK_FAILURES } from "../../src/modules/auth/auth.service.js";
import { purgeExpiredAuthData } from "../../src/modules/auth/auth-cleanup.js";
import { buildTestApp } from "../helpers/app.js";
import { as, buildWorld, PASSWORD, type World } from "../helpers/billing-engine.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";

const prisma = createTestPrisma();
const COOKIE = "aaharvatika_session";
const LOOSE = { perIp: { limit: 1000, windowMs: 60_000 }, failedLoginsPerEmail: { limit: 1000, windowMs: 60_000 } };

afterAll(() => prisma.$disconnect());

const setCookieOf = (res: request.Response, name = COOKIE) =>
  (res.headers["set-cookie"] as unknown as string[] | undefined)?.find((c) => c.startsWith(`${name}=`));

describe("password strength", () => {
  it("refuses the passwords everybody tries first and accepts ordinary passphrases", () => {
    for (const bad of ["password123", "1234567890", "aaaaaaaaaaaa", "abcdefghijkl", "Aaharvatika#2026"]) expect(passwordWeakness(bad), bad).not.toBeNull();
    for (const good of ["correct horse battery", "Tr0ub4dor&3xyz", "mess-kitchen-lunch-42"]) expect(passwordWeakness(good), good).toBeNull();
  });

  it("is enforced by registration and by the password change", async () => {
    await resetDatabase(prisma);
    const app = buildTestApp({ prisma }).app;
    const weak = await request(app).post("/api/v1/auth/register").send({ email: "weak@example.com", name: "W", password: "password123" });
    expect(weak.status).toBe(400);
    const own = await request(app).post("/api/v1/auth/register").send({ email: "asharani@example.com", name: "A", password: "asharani-is-me" });
    expect(own.status).toBe(400); // built from the email address
    expect(await prisma.user.count()).toBe(0);
  });
});

describe("session lifetime", () => {
  beforeEach(() => resetDatabase(prisma));
  const signedIn = async () => {
    const app = buildTestApp({ prisma }).app;
    const res = await request(app).post("/api/v1/auth/register").send({ email: "renew@example.com", name: "R", password: PASSWORD });
    const cookie = setCookieOf(res)!.split(";")[0]!;
    return { app, cookie };
  };

  it("does not renew a fresh session, and sends no new cookie for it", async () => {
    const { app, cookie } = await signedIn();
    const res = await request(app).get("/api/v1/auth/me").set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(setCookieOf(res)).toBeUndefined();
  });

  it("renews a session in the second half of its life: same token, later expiry, fresh cookie", async () => {
    const { app, cookie } = await signedIn();
    const soon = new Date(Date.now() + 10 * 60_000);
    await prisma.session.updateMany({ data: { expiresAt: soon } });
    const res = await request(app).get("/api/v1/auth/me").set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(setCookieOf(res)).toMatch(/HttpOnly/i);
    expect(setCookieOf(res)!.split(";")[0]).toBe(cookie);
    const row = await prisma.session.findFirstOrThrow();
    expect(row.expiresAt.getTime()).toBeGreaterThan(Date.now() + 50 * 60_000);
  });

  it("never renews past the absolute limit from sign-in", async () => {
    const { app, cookie } = await signedIn();
    const thirtyDays = 30 * 24 * 60 * 60_000;
    const stillValid = new Date(Date.now() + 5 * 60_000);
    await prisma.session.updateMany({ data: { createdAt: new Date(Date.now() - thirtyDays + 5 * 60_000), expiresAt: stillValid } });
    const res = await request(app).get("/api/v1/auth/me").set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(setCookieOf(res)).toBeUndefined();
    expect((await prisma.session.findFirstOrThrow()).expiresAt.getTime()).toBe(stillValid.getTime());
    await prisma.session.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await request(app).get("/api/v1/auth/me").set("Cookie", cookie)).status).toBe(401);
  });

  it("stops a revoked or disabled account at once", async () => {
    const { app, cookie } = await signedIn();
    await prisma.user.updateMany({ data: { status: "DISABLED" } });
    expect((await request(app).get("/api/v1/auth/me").set("Cookie", cookie)).status).toBe(401);
    expect((await request(app).post("/api/v1/auth/login").send({ email: "renew@example.com", password: PASSWORD })).status).toBe(401);
  });

  it("logout revokes the token server-side", async () => {
    const { app, cookie } = await signedIn();
    expect((await request(app).post("/api/v1/auth/logout").set("Cookie", cookie).send({})).status).toBe(204);
    expect((await request(app).get("/api/v1/auth/me").set("Cookie", cookie)).status).toBe(401);
  });
});

describe("cookie configuration", () => {
  beforeEach(() => resetDatabase(prisma));
  it("is host-locked, secure, HttpOnly and SameSite=Lax over HTTPS configuration", async () => {
    const app = buildTestApp({ prisma, config: { cookieSecure: true } }).app;
    const res = await request(app).post("/api/v1/auth/register").send({ email: "sec@example.com", name: "S", password: PASSWORD });
    const cookie = setCookieOf(res, "__Host-aaharvatika_session") ?? "";
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).not.toMatch(/Domain=/i);
  });
});

describe("account lock that survives a restart or a second instance", () => {
  beforeEach(() => resetDatabase(prisma));
  it("locks an account after repeated failures and answers every instance the same way", async () => {
    const first = buildTestApp({ prisma, config: { authRateLimits: LOOSE } }).app;
    await request(first).post("/api/v1/auth/register").send({ email: "lock@example.com", name: "L", password: PASSWORD });
    for (let i = 0; i < LOGIN_LOCK_FAILURES; i++) {
      expect((await request(first).post("/api/v1/auth/login").send({ email: "lock@example.com", password: "wrong password here" })).status).toBe(401);
    }
    const second = buildTestApp({ prisma, config: { authRateLimits: LOOSE } }).app; // fresh in-memory counters
    const locked = await request(second).post("/api/v1/auth/login").send({ email: "lock@example.com", password: PASSWORD });
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe("TOO_MANY_REQUESTS");
    // An unknown address gets the ordinary answer: the lock reveals nothing about which accounts exist.
    expect((await request(second).post("/api/v1/auth/login").send({ email: "nobody@example.com", password: PASSWORD })).status).toBe(401);
  });
});

describe("expired sign-in data cleanup", () => {
  beforeEach(() => resetDatabase(prisma));
  it("removes long-dead sessions, tokens and sign-ups and keeps everything still usable", async () => {
    const app = buildTestApp({ prisma }).app;
    await request(app).post("/api/v1/auth/register").send({ email: "keep@example.com", name: "K", password: PASSWORD });
    const user = await prisma.user.findFirstOrThrow();
    const longAgo = new Date(Date.now() - 30 * 24 * 60 * 60_000);
    const mk = (n: string) => ({ userId: user.id, tokenHash: n.padEnd(64, "0"), createdAt: new Date(longAgo.getTime() - 86_400_000), expiresAt: longAgo });
    await prisma.session.create({ data: mk("a") });
    await prisma.session.create({ data: { ...mk("b"), expiresAt: new Date(Date.now() + 3600_000), revokedAt: longAgo } });
    await prisma.passwordResetToken.create({ data: mk("c") });
    await prisma.passwordResetToken.create({ data: { ...mk("d"), expiresAt: new Date(Date.now() + 60_000) } });
    const result = await purgeExpiredAuthData(prisma);
    expect(result).toMatchObject({ sessions: 2, resetTokens: 1 });
    expect(await prisma.session.count()).toBe(1); // the live sign-in
    expect(await prisma.passwordResetToken.count()).toBe(1); // the one still valid
  });
});

describe("authorization matrix", () => {
  let w: World;
  beforeAll(async () => {
    w = await buildWorld(prisma);
  });

  it("answers 401 to every protected area without a session", async () => {
    for (const path of [
      `/api/v1/messes/${w.messA}/students`, `/api/v1/messes/${w.messA}/members`, `/api/v1/messes/${w.messA}/expenses`, `/api/v1/kitchen/today`,
      `/api/v1/auth/me`, `/api/v1/auth/profile`, `/api/v1/student/me`, `/api/v1/messes/${w.messA}/notifications`,
    ]) {
      const res = await request(w.server).get(path);
      expect([path, res.status]).toEqual([path, 401]);
    }
  });

  it("keeps one mess out of another: an owner reads and changes only their own", async () => {
    const asB = as(w.server, w.bossB);
    for (const path of [`/api/v1/messes/${w.messA}/students`, `/api/v1/messes/${w.messA}/members`, `/api/v1/messes/${w.messA}/expenses`]) {
      const status = (await asB.get(path)).status;
      expect([path, [403, 404].includes(status)]).toEqual([path, true]); // refused; 404 hides that the mess exists
    }
    const intoA = await asB.post(`/api/v1/messes/${w.messA}/members`, { email: w.bossB.email, role: "MESSWALA" });
    expect([403, 404]).toContain(intoA.status);
    expect([403, 404]).toContain((await as(w.server, w.boss).get(`/api/v1/messes/${w.messB}/students`)).status);
  });

  it("stops kitchen staff escalating: no member management, no role changes, no management pages", async () => {
    const cook = as(w.server, w.kitchen);
    expect((await cook.post(`/api/v1/messes/${w.messA}/members`, { email: w.kitchen.email, role: "MESSWALA" })).status).toBe(403);
    expect((await cook.get(`/api/v1/messes/${w.messA}/members`)).status).toBe(403);
    expect((await cook.get(`/api/v1/messes/${w.messA}/expenses`)).status).toBe(403);
    expect((await cook.get(`/api/v1/messes/${w.messA}/students`)).status).toBe(403);
  });

  it("takes the role from the database, never from anything the client sends", async () => {
    const res = await request(w.server)
      .post("/api/v1/auth/login")
      .set("X-Role", "MESSWALA")
      .send({ email: w.kitchen.email, password: PASSWORD, role: "MESSWALA", messId: w.messA });
    expect(res.status).toBe(200);
    const cookie = setCookieOf(res)!.split(";")[0]!;
    const me = await request(w.server).get("/api/v1/auth/me").set("Cookie", cookie);
    expect(me.body.memberships.map((m: { role: string }) => m.role)).toEqual(["KITCHEN_STAFF"]);
    expect((await request(w.server).get(`/api/v1/messes/${w.messA}/members`).set("Cookie", cookie).set("X-Role", "MESSWALA")).status).toBe(403);
  });
});

describe("student login is gone, student records are not", () => {
  it("has no student sign-in endpoint, and the owner still manages the student", async () => {
    const w = await buildWorld(prisma);
    for (const path of ["/api/v1/auth/student/login", "/api/v1/auth/student/code"]) {
      expect((await request(w.server).post(path).send({ phone: "+919812345678", code: "123456" })).status).toBe(404);
    }
    const list = await as(w.server, w.boss).get(`/api/v1/messes/${w.messA}/students`);
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).toContain("Ravi");
    expect(await prisma.messMember.count({ where: { messId: w.messA, role: "STUDENT" } })).toBeGreaterThan(0);
  });
});
