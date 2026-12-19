import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EmailMessage, EmailSender } from "../../src/modules/email/email.js";
import { buildTestApp } from "../helpers/app.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";

/** Email OTP sign-up: a fake sender captures messages (nothing is sent); the account exists only after verify. */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
const outbox: EmailMessage[] = [];
let failNext = false;
const sender: EmailSender = {
  delivers: true,
  async send(m) {
    if (failNext) {
      failNext = false;
      throw new Error("provider down");
    }
    outbox.push(m);
  },
};
const server = () => buildTestApp({ prisma, emailSender: sender, config: { emailVerification: true } }).app;
const codeFor = (to: string) => /(\d{6})/.exec([...outbox].reverse().find((m) => m.to === to)!.text)![1]!;
const body = (email: string) => ({ email, name: "Asha Messwala", password: "correct horse battery" });
const back = (email: string, ms: number) =>
  prisma.emailVerification.update({ where: { email }, data: { lastSentAt: new Date(Date.now() - ms) } });

let app: ReturnType<typeof server>;
beforeAll(async () => {
  // Fixed addresses and hourly send limits: leftovers from an earlier run on this database would break the counts.
  await resetDatabase(prisma);
  await prisma.emailVerification.deleteMany();
  app = server();
});

describe("email OTP registration", () => {
  it("creates the account only after the emailed code is verified, and signs in", async () => {
    const email = "asha.otp@example.com";
    const start = await request(app).post("/api/v1/auth/register/start").send(body(email));
    expect(start.status).toBe(202);
    expect(start.body).toMatchObject({ email });
    expect(await prisma.user.count({ where: { email } })).toBe(0);
    const row = await prisma.emailVerification.findUniqueOrThrow({ where: { email } });
    const code = codeFor(email);
    expect(row.codeHash).not.toContain(code); // stored hashed
    expect(row.passwordHash).not.toContain("correct horse");

    const ok = await request(app).post("/api/v1/auth/register/verify").send({ email, code });
    expect(ok.status).toBe(201);
    expect(ok.body.user).toMatchObject({ email, name: "Asha Messwala" });
    expect(String(ok.headers["set-cookie"])).toContain("aaharvatika");
    expect(await prisma.emailVerification.count({ where: { email } })).toBe(0);
    // The code cannot be used twice, and the address is now taken.
    expect((await request(app).post("/api/v1/auth/register/verify").send({ email, code })).status).toBe(400);
    expect((await request(app).post("/api/v1/auth/register/start").send(body(email))).body.error.code).toBe("EMAIL_TAKEN");
    // The new account signs in with its password.
    expect((await request(app).post("/api/v1/auth/login").send({ email, password: "correct horse battery" })).status).toBe(200);
  });

  it("refuses direct sign-up, wrong codes beyond the attempt limit, and expired codes", async () => {
    expect((await request(app).post("/api/v1/auth/register").send(body("direct@example.com"))).body.error.code).toBe("EMAIL_VERIFICATION_REQUIRED");
    const email = "guess@example.com";
    await request(app).post("/api/v1/auth/register/start").send(body(email));
    const right = codeFor(email);
    const wrong = right === "000000" ? "111111" : "000000";
    const first = await request(app).post("/api/v1/auth/register/verify").send({ email, code: wrong });
    expect([first.status, first.body.error.code, first.body.error.details]).toEqual([400, "OTP_INVALID", { attemptsLeft: 4 }]);
    for (let i = 0; i < 4; i++) await request(app).post("/api/v1/auth/register/verify").send({ email, code: wrong });
    const locked = await request(app).post("/api/v1/auth/register/verify").send({ email, code: right });
    expect([locked.status, locked.body.error.code]).toEqual([429, "OTP_ATTEMPTS_EXCEEDED"]);
    expect(await prisma.user.count({ where: { email } })).toBe(0);

    const late = "late@example.com";
    await request(app).post("/api/v1/auth/register/start").send(body(late));
    await prisma.emailVerification.update({ where: { email: late }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await request(app).post("/api/v1/auth/register/verify").send({ email: late, code: codeFor(late) })).body.error.code).toBe("OTP_EXPIRED");
    expect((await request(app).post("/api/v1/auth/register/verify").send({ email: late, code: "12ab" })).status).toBe(400);
  });

  it("resends only after the cooldown, caps sends, and a new code replaces the old one", async () => {
    const email = "resend@example.com";
    await request(app).post("/api/v1/auth/register/start").send(body(email));
    const old = codeFor(email);
    expect((await request(app).post("/api/v1/auth/register/resend").send({ email })).body.error.code).toBe("RESEND_COOLDOWN");
    await back(email, 61_000);
    expect((await request(app).post("/api/v1/auth/register/resend").send({ email })).status).toBe(202);
    const fresh = codeFor(email);
    if (fresh !== old) expect((await request(app).post("/api/v1/auth/register/verify").send({ email, code: old })).body.error.code).toBe("OTP_INVALID");
    for (let i = 0; i < 3; i++) {
      await back(email, 61_000);
      expect((await request(app).post("/api/v1/auth/register/resend").send({ email })).status).toBe(202);
    }
    await back(email, 61_000);
    expect((await request(app).post("/api/v1/auth/register/resend").send({ email })).body.error.code).toBe("TOO_MANY_CODES");
    expect((await request(app).post("/api/v1/auth/register/resend").send({ email: "nobody@example.com" })).status).toBe(404);
  });

  it("never claims delivery: no sender → 503, a failed send → 503 and the code is unusable", async () => {
    const off = buildTestApp({ prisma, config: { emailVerification: true } }).app;
    expect((await request(off).post("/api/v1/auth/register/start").send(body("nomail@example.com"))).body.error.code).toBe("EMAIL_NOT_CONFIGURED");
    failNext = true;
    const failed = await request(app).post("/api/v1/auth/register/start").send(body("fail@example.com"));
    expect([failed.status, failed.body.error.code]).toEqual([503, "EMAIL_SEND_FAILED"]);
    const row = await prisma.emailVerification.findUniqueOrThrow({ where: { email: "fail@example.com" } });
    expect(row.expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
  });
});
