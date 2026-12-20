import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { EmailMessage } from "../../src/modules/email/email.js";
import { buildTestApp } from "../helpers/app.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const OLD = "correct horse battery";
const NEW = "a brand new password";
const EMAIL = "asha.reset@example.com";
let sent: EmailMessage[] = [];
let failSending = false;

function build(withEmail = true) {
  return buildTestApp({
    prisma,
    config: { appBaseUrl: "https://app.example.com/" },
    ...(withEmail ? { emailSender: { delivers: true, async send(m: EmailMessage) { if (failSending) throw new Error("down"); sent.push(m); } } } : {}),
  });
}
let app: ReturnType<typeof build>["app"];
let logs: () => string;

beforeEach(async () => {
  await resetDatabase(prisma);
  sent = [];
  failSending = false;
  const built = build();
  app = built.app;
  logs = built.raw;
});

const register = () => request(app).post("/api/v1/auth/register").send({ email: EMAIL, name: "Asha", password: OLD });
const forgot = (email = EMAIL) => request(app).post("/api/v1/auth/password/forgot").send({ email });
const reset = (token: string, newPassword = NEW) => request(app).post("/api/v1/auth/password/reset").send({ token, newPassword });
const login = (password: string) => request(app).post("/api/v1/auth/login").send({ email: EMAIL, password });
const tokenIn = (m: EmailMessage) => /reset-password#([\w-]+)/.exec(m.text)![1]!;

describe("password reset", () => {
  it("is unavailable, and sends nothing, without an email sender", async () => {
    const off = build(false).app;
    expect((await request(off).get("/api/v1/auth/password/reset-availability")).body).toEqual({ available: false });
    const res = await request(off).post("/api/v1/auth/password/forgot").send({ email: EMAIL });
    expect([res.status, res.body.error.code]).toEqual([503, "PASSWORD_RESET_UNAVAILABLE"]);
  });

  it("emails a link to the configured app address; the link sets a new password once and signs out everywhere", async () => {
    const cookie = (await register()).headers["set-cookie"]!;
    const res = await forgot("  Asha.Reset@Example.com ").set("Host", "attacker.example");
    expect([res.status, res.body]).toEqual([202, { delivered: true }]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(EMAIL);
    expect(sent[0]!.text).toContain("https://app.example.com/reset-password#");
    const token = tokenIn(sent[0]!);

    const stored = await prisma.passwordResetToken.findFirstOrThrow();
    expect(stored.tokenHash).not.toContain(token);
    expect(logs()).not.toContain(token);

    expect((await reset(token)).status).toBe(204);
    expect((await request(app).get("/api/v1/auth/me").set("Cookie", cookie)).status).toBe(401);
    expect((await login(OLD)).status).toBe(401);
    expect((await login(NEW)).status).toBe(200);
    const again = await reset(token, "yet another password");
    expect([again.status, again.body.error.code]).toEqual([400, "RESET_LINK_INVALID"]);
    expect((await login(NEW)).status).toBe(200);
  });

  it("answers the same for an unknown address and sends nothing", async () => {
    const res = await forgot("nobody@example.com");
    expect([res.status, res.body]).toEqual([202, { delivered: true }]);
    expect(sent).toHaveLength(0);
  });

  it("refuses an expired or made-up token and a short password", async () => {
    await register();
    await forgot();
    const token = tokenIn(sent[0]!);
    expect((await reset(token, "short")).status).toBe(400);
    expect((await reset("x".repeat(43))).body.error.code).toBe("RESET_LINK_INVALID");
    await prisma.passwordResetToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await reset(token)).body.error.code).toBe("RESET_LINK_INVALID");
    expect((await login(OLD)).status).toBe(200);
  });

  it("does not send a second email within a minute", async () => {
    await register();
    await forgot();
    expect((await forgot()).status).toBe(202);
    expect(sent).toHaveLength(1);
  });

  it("says so when the email could not be sent, and keeps no usable link", async () => {
    await register();
    failSending = true;
    const res = await forgot();
    expect([res.status, res.body.error.code]).toEqual([503, "RESET_EMAIL_FAILED"]);
    expect(await prisma.passwordResetToken.count()).toBe(0);
  });
});
