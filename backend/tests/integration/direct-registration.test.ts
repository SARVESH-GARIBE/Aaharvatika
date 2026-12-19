import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildTestApp } from "../helpers/app.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";

/**
 * Sign-up WITHOUT email verification (REQUIRE_EMAIL_VERIFICATION=false, the default while no email provider exists):
 * the account is created directly, signed in, and the rest of the product behaves as before.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
const body = (email: string, over: Record<string, unknown> = {}) => ({ email, name: "Asha Messwala", password: "correct horse battery", ...over });

let off: ReturnType<typeof buildTestApp>["app"];
let on: ReturnType<typeof buildTestApp>["app"];
beforeAll(async () => {
  await resetDatabase(prisma);
  off = buildTestApp({ prisma, config: { emailVerification: false } }).app;
  on = buildTestApp({ prisma, emailSender: { delivers: true, async send() {} }, config: { emailVerification: true } }).app;
});

describe("registration without email verification", () => {
  it("tells the sign-up page which path applies", async () => {
    expect((await request(off).get("/api/v1/auth/config")).body).toEqual({ emailVerificationRequired: false });
    const withCodes = await request(on).get("/api/v1/auth/config");
    expect(withCodes.body).toEqual({ emailVerificationRequired: true });
    expect(withCodes.headers["cache-control"]).toContain("no-store");
  });

  it("creates the account directly: signed in, password hashed, no role, no mess, audited", async () => {
    const email = "direct.asha@example.com";
    const res = await request(off).post("/api/v1/auth/register").send(body(email));
    expect(res.status).toBe(201);
    expect(String(res.headers["set-cookie"])).toMatch(/aaharvatika_session=/);
    expect(res.body.user).toMatchObject({ email, name: "Asha Messwala" });
    expect(res.body.memberships).toEqual([]); // a new account belongs to no mess and holds no role

    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(user.passwordHash).toBeTruthy();
    expect(user.passwordHash).not.toContain("correct horse");
    expect(user.status).toBe("ACTIVE");
    expect(await prisma.auditLog.count({ where: { action: "auth.registered", actorUserId: user.id } })).toBe(1);
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1);

    // The session works, and so does a later sign-in with the same password.
    const cookie = res.headers["set-cookie"]!;
    expect((await request(off).get("/api/v1/auth/me").set("Cookie", cookie)).status).toBe(200);
    expect((await request(off).post("/api/v1/auth/login").send({ email, password: "correct horse battery" })).status).toBe(200);
    expect((await request(off).post("/api/v1/auth/login").send({ email, password: "wrong password here" })).status).toBe(401);
  });

  it("keeps the same rules: a taken email is refused, a short password is refused, and nothing is created", async () => {
    const email = "dup.asha@example.com";
    expect((await request(off).post("/api/v1/auth/register").send(body(email))).status).toBe(201);
    const again = await request(off).post("/api/v1/auth/register").send(body(email, { name: "Someone Else" }));
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("EMAIL_TAKEN");
    expect(await prisma.user.count({ where: { email } })).toBe(1);

    const weak = await request(off).post("/api/v1/auth/register").send(body("weak.asha@example.com", { password: "short" }));
    expect(weak.status).toBe(400);
    expect(await prisma.user.count({ where: { email: "weak.asha@example.com" } })).toBe(0);
    expect((await request(off).post("/api/v1/auth/register").send({ email: "not-an-email", name: "X", password: "correct horse battery" })).status).toBe(400);
  });

  it("does not expose the code flow while verification is off", async () => {
    expect((await request(off).post("/api/v1/auth/register/start").send(body("start.asha@example.com"))).status).toBe(404);
    expect((await request(off).post("/api/v1/auth/register/verify").send({ email: "start.asha@example.com", code: "123456" })).status).toBe(404);
  });

  it("a sign-up left waiting from when codes were on does not block registering directly", async () => {
    const email = "pending.asha@example.com";
    expect((await request(on).post("/api/v1/auth/register/start").send(body(email))).status).toBe(202);
    expect(await prisma.emailVerification.count({ where: { email } })).toBe(1);
    expect((await request(off).post("/api/v1/auth/register").send(body(email))).status).toBe(201);
    expect(await prisma.user.count({ where: { email } })).toBe(1);
  });

  it("stays strict when verification is required: direct sign-up is refused", async () => {
    const res = await request(on).post("/api/v1/auth/register").send(body("blocked.asha@example.com"));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("EMAIL_VERIFICATION_REQUIRED");
    expect(await prisma.user.count({ where: { email: "blocked.asha@example.com" } })).toBe(0);
  });

  it("a new account can create a mess in a chosen city; the mess is ACTIVE at once (no approval) with the dashboard open, and is tenant-scoped", async () => {
    const reg = await request(off).post("/api/v1/auth/register").send(body("mess.asha@example.com"));
    const cookie = reg.headers["set-cookie"]!;
    const created = await request(off).post("/api/v1/messes").set("Cookie", cookie).send({ name: "Asha's Mess", city: "Pune" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: "Asha's Mess", city: "Pune", status: "ACTIVE" });
    const stored = await prisma.mess.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(stored.city).toBe("Pune");
    // Immediate access: operational routes that need an ACTIVE mess answer 200 for the new owner.
    const mess = `/api/v1/messes/${created.body.id}`;
    expect((await request(off).get(`${mess}/students`).set("Cookie", cookie)).status).toBe(200);
    expect((await request(off).get(`${mess}/meal-types`).set("Cookie", cookie)).status).toBe(200);
    const me = await request(off).get("/api/v1/auth/me").set("Cookie", cookie);
    expect(me.body.memberships).toHaveLength(1);
    expect(me.body.memberships[0]).toMatchObject({ messId: created.body.id, role: "MESSWALA", messStatus: "ACTIVE" });

    // Another new account sees nothing of that mess.
    const other = await request(off).post("/api/v1/auth/register").send(body("other.asha@example.com"));
    expect((await request(off).get(`/api/v1/messes/${created.body.id}`).set("Cookie", other.headers["set-cookie"]!)).status).toBe(404);
  });

  it("refuses a city outside the list and an unknown city, and still accepts a mess with no city (older clients)", async () => {
    const reg = await request(off).post("/api/v1/auth/register").send(body("city.asha@example.com"));
    const cookie = reg.headers["set-cookie"]!;
    const post = (b: Record<string, unknown>) => request(off).post("/api/v1/messes").set("Cookie", cookie).send(b);
    expect((await post({ name: "Elsewhere", city: "Bengaluru" })).status).toBe(400);
    expect((await post({ name: "Empty city", city: "" })).status).toBe(400);
    expect((await post({ name: "Lowercase", city: "pune" })).status).toBe(400);
    expect((await post({ city: "Pune" })).status).toBe(400); // the name is still required
    expect((await post({ name: "No city given" })).status).toBe(201);
  });
});
