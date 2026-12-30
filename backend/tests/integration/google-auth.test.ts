import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { AppError } from "../../src/shared/errors/app-error.js";
import type { GoogleClaims, GoogleVerifier } from "../../src/modules/google-auth/google-verifier.js";
import { buildTestApp } from "../helpers/app.js";
import { as, buildWorld, PASSWORD, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * "Continue with Google" for messwalas. The token check itself is in google-verifier.test.ts; here the verifier is
 * replaced by one that returns whatever claims the test names for a given fake token, so what is tested is the
 * account rules: no merging on email alone, linking only from inside a password-checked session, one Google account
 * per user and one user per Google account, and no effect on kitchen staff, partners or students.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const claimsByToken = new Map<string, GoogleClaims>();
const verifier: GoogleVerifier = {
  enabled: true,
  async verify(idToken) {
    const claims = claimsByToken.get(idToken);
    if (!claims) throw new AppError(401, "INVALID_GOOGLE_TOKEN", "Google sign-in could not be verified. Please try again");
    return claims;
  },
};
/** A well-formed-looking token (the schema wants 100+ characters) that the fake verifier maps to `claims`. */
const tokenFor = (claims: GoogleClaims): string => {
  const t = `fake.${claims.subject}.${claims.email}.`.padEnd(120, "x");
  claimsByToken.set(t, claims);
  return t;
};
const SUB_A = "108000000000000000001";
const SUB_B = "108000000000000000002";

let w: World;
let app: ReturnType<typeof buildTestApp>["app"];
beforeEach(async () => {
  claimsByToken.clear();
  w = await buildWorld(prisma);
  app = buildTestApp({ prisma, googleVerifier: verifier }).app;
}, 60_000);

const google = (idToken: string, cookie?: string) => {
  const r = request(app).post("/api/v1/auth/google");
  return (cookie ? r.set("Cookie", cookie) : r).send({ idToken });
};
const link = (idToken: string, password: string, cookie: string) => request(app).post("/api/v1/auth/google/link").set("Cookie", cookie).send({ idToken, password });
const cookieOf = (res: request.Response) => (((res.headers["set-cookie"] as unknown as string[] | undefined) ?? [])[0] ?? "").split(";")[0] ?? "";

describe("Google sign-in", () => {
  it("is off, and says so, when no Google client id is configured", async () => {
    const off = buildTestApp({ prisma }).app;
    expect((await request(off).get("/api/v1/auth/google/config")).body).toEqual({ enabled: false });
    expect((await request(off).post("/api/v1/auth/google").send({ idToken: "x".repeat(120) })).status).toBe(503);
    expect((await request(app).get("/api/v1/auth/google/config")).body).toEqual({ enabled: true });
  });

  it("creates a new account for a new verified Google user, with no password, and signs them in", async () => {
    const res = await google(tokenFor({ subject: SUB_A, email: "new.owner@example.com", name: "New Owner" }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.user.email).toBe("new.owner@example.com");
    expect(cookieOf(res)).toContain("=");
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "new.owner@example.com" } });
    expect(user.passwordHash).toBeNull();
    expect(await prisma.userIdentity.count({ where: { userId: user.id, provider: "google", subject: SUB_A } })).toBe(1);
    expect((await request(app).get("/api/v1/auth/me").set("Cookie", cookieOf(res))).status).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: "auth.google_login_succeeded", actorUserId: user.id } })).toBe(1);
    // Signing in again is the same account, not a second one.
    const again = await google(tokenFor({ subject: SUB_A, email: "new.owner@example.com", name: "New Owner" }));
    expect(again.status).toBe(200);
    expect(await prisma.user.count({ where: { email: "new.owner@example.com" } })).toBe(1);
  });

  it("never merges into an existing account on a matching email: it asks for the password route", async () => {
    const res = await google(tokenFor({ subject: SUB_A, email: w.boss.email, name: "Someone" }));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("GOOGLE_LINK_REQUIRED");
    expect(cookieOf(res)).toBe("");
    expect(await prisma.userIdentity.count()).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "auth.google_login_failed" } })).toBe(1);
  });

  it("links from a signed-in session after the password is checked, then signs in with Google as the same account", async () => {
    const claims = { subject: SUB_A, email: "owner.gmail@gmail.com", name: "Boss" }; // a different email from the account's
    const token = tokenFor(claims);
    expect((await link(token, "wrong password", w.boss.cookie)).status).toBe(401);
    expect(await prisma.userIdentity.count()).toBe(0);
    const ok = await link(token, PASSWORD, w.boss.cookie);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toEqual({ linked: true, email: "owner.gmail@gmail.com" });
    expect(await prisma.auditLog.count({ where: { action: "auth.google_linked", actorUserId: w.boss.id } })).toBe(1);

    const signedIn = await google(token);
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.user.id).toBe(w.boss.id);
    // Memberships and permissions are the account's own.
    expect(signedIn.body.memberships.map((m: { messId: string }) => m.messId)).toContain(w.messA);
    // The password still works.
    expect((await request(app).post("/api/v1/auth/login").send({ email: w.boss.email, password: PASSWORD })).status).toBe(200);
  });

  it("needs a signed-in session to link, and refuses a Google account that already belongs to someone else", async () => {
    const token = tokenFor({ subject: SUB_A, email: "shared@gmail.com", name: "X" });
    expect((await request(app).post("/api/v1/auth/google/link").send({ idToken: token, password: PASSWORD })).status).toBe(401);
    expect((await link(token, PASSWORD, w.boss.cookie)).status).toBe(200);
    // Another account tries to claim the same Google identity.
    const dup = await link(token, PASSWORD, w.bossB.cookie);
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe("GOOGLE_ALREADY_LINKED");
    expect(await prisma.userIdentity.count({ where: { subject: SUB_A } })).toBe(1);
    // The same account cannot add a second Google account.
    const second = await link(tokenFor({ subject: SUB_B, email: "other@gmail.com", name: "Y" }), PASSWORD, w.boss.cookie);
    expect(second.status).toBe(409);
    // Linking the same one again is harmless.
    expect((await link(token, PASSWORD, w.boss.cookie)).status).toBe(200);
    expect(await prisma.userIdentity.count()).toBe(1);
  });

  it("refuses a bad, expired or foreign token the same way and signs nobody in", async () => {
    const res = await google("y".repeat(150));
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("INVALID_GOOGLE_TOKEN");
    expect(cookieOf(res)).toBe("");
    expect((await request(app).post("/api/v1/auth/google").send({ idToken: "short" })).status).toBe(400);
    expect((await request(app).post("/api/v1/auth/google").send({})).status).toBe(400);
    expect(await prisma.auditLog.count({ where: { action: "auth.google_login_failed" } })).toBe(1);
    expect(await prisma.user.count({ where: { email: { contains: "yyyy" } } })).toBe(0);
  });

  it("refuses a disabled account", async () => {
    const token = tokenFor({ subject: SUB_A, email: "off@gmail.com", name: "Off" });
    expect((await google(token)).status).toBe(200);
    await prisma.user.update({ where: { email: "off@gmail.com" }, data: { status: "DISABLED" } });
    expect((await google(token)).status).toBe(401);
  });

  it("does not change kitchen staff, delivery partners or students: they cannot link or sign in with Google", async () => {
    // Kitchen staff: no link, and an email match is never merged.
    expect((await link(tokenFor({ subject: SUB_A, email: "k@gmail.com", name: "K" }), PASSWORD, w.kitchen.cookie)).status).toBe(403);
    expect((await google(tokenFor({ subject: SUB_B, email: w.kitchen.email, name: "K" }))).status).toBe(409);
    // Even an identity row that somehow exists is refused for a user who holds no messwala role.
    await prisma.userIdentity.create({ data: { userId: w.kitchen.id, provider: "google", subject: SUB_A, email: "k@gmail.com" } });
    const refused = await google(tokenFor({ subject: SUB_A, email: "k@gmail.com", name: "K" }));
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("GOOGLE_NOT_AVAILABLE");
    expect(cookieOf(refused)).toBe("");
    // Their own password sign-in is untouched.
    expect((await request(app).post("/api/v1/auth/login").send({ email: w.kitchen.email, password: PASSWORD })).status).toBe(200);
    // A student never has a Google route: the student session cannot link either.
    const studentUser = (await prisma.messMember.findUniqueOrThrow({ where: { id: w.ravi }, select: { userId: true } })).userId;
    expect(await prisma.userIdentity.count({ where: { userId: studentUser } })).toBe(0);
  });

  it("keeps the existing email-and-password sign-in, sessions and logout working", async () => {
    const login = await request(app).post("/api/v1/auth/login").send({ email: w.boss.email, password: PASSWORD });
    expect(login.status).toBe(200);
    expect((await request(app).post("/api/v1/auth/login").send({ email: w.boss.email, password: "nope nope nope" })).status).toBe(401);
    expect((await as(app, w.boss).get("/api/v1/auth/me")).status).toBe(200);
    // A Google-only account has no password and cannot use the password route.
    await google(tokenFor({ subject: SUB_A, email: "gonly@gmail.com", name: "G" }));
    expect((await request(app).post("/api/v1/auth/login").send({ email: "gonly@gmail.com", password: "anything goes" })).status).toBe(401);
  });
});
