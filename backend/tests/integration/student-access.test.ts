import request from "supertest";
import type { Express } from "express";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { STUDENT_ACCESS } from "@aaharvatika/shared";
import type { OtpSender } from "../../src/modules/otp/otp-sender.js";
import { hashSessionToken } from "../../src/modules/auth/session-token.js";
import { createDashboardLinkService, purgeExpiredStudentAccess } from "../../src/modules/student-access/dashboard-link.service.js";
import { OTP_MAX_ATTEMPTS, purgeExpiredStudentOtps } from "../../src/modules/student-access/student-access.service.js";
import { createStudentSessionService } from "../../src/modules/student-access/student-session.service.js";
import { buildTestApp } from "../helpers/app.js";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { sessionCookieForPhone } from "../helpers/student-session.js";

/**
 * Passwordless student access: the shared Kitchen QR (names the mess only) + a phone proved by a one-time code, and the
 * personal WhatsApp link. Both start a STUDENT session (own table, own cookie) that no staff route reads.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const BASE = "https://app.example.test";
const LOOSE = { perIp: { limit: 1000, windowMs: 60_000 }, failedLoginsPerEmail: { limit: 1000, windowMs: 60_000 } };
const RAVI = "+919876500001";
const PRIYA = "+919876500002";
const BINA = "+919876500009"; // a student of mess B
const STUDENT_COOKIE = "aaharvatika_student";

let w: World;
let app: Express;
let raw: () => string;
let codes: { to: string; code: string; messName: string }[];
let qrToken: string;

const fakeOtp = (): OtpSender => ({
  configured: true,
  async send(m) {
    codes.push(m);
  },
});
const setCookieOf = (res: request.Response, name = STUDENT_COOKIE) => (res.headers["set-cookie"] as unknown as string[] | undefined)?.find((c) => c.startsWith(`${name}=`));
const cookieOf = (res: request.Response) => setCookieOf(res)!.split(";")[0]!;
const lastCode = (to: string) => [...codes].reverse().find((c) => c.to === to)?.code;
const del = (server: Express, p: { cookie: string }, url: string) => request(server).delete(url).set("Cookie", p.cookie).set("Content-Type", "application/json").send({});

async function makeQr(server: Express, owner = w.boss, messId = w.messA): Promise<string> {
  const res = await as(server, owner).post(`/api/v1/messes/${messId}/kitchen-qr`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.qr.token as string;
}
const requestCode = (token: string, phone: string) => request(app).post("/api/v1/student-access/request-code").send({ token, phone });
const verify = (token: string, phone: string, code: string, remember = false) => request(app).post("/api/v1/student-access/verify").send({ token, phone, code, remember });
/** A full QR sign-in for one student; returns the student cookie. */
async function signInByQr(phone: string, remember = false): Promise<string> {
  await requestCode(qrToken, phone);
  const res = await verify(qrToken, phone, lastCode(phone)!, remember);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return cookieOf(res);
}
const memberOf = (phone: string) => prisma.messMember.findFirstOrThrow({ where: { role: "STUDENT", user: { phone } }, select: { id: true, messId: true } });
const linkService = () => createDashboardLinkService(prisma, { sessions: createStudentSessionService(prisma), appBaseUrl: BASE });
const tokenOfUrl = (url: string) => url.split("#")[1]!;

beforeEach(async () => {
  w = await buildWorld(prisma);
  codes = [];
  const built = buildTestApp({ prisma, config: { appBaseUrl: BASE, authRateLimits: LOOSE }, otpSender: fakeOtp() });
  app = built.app;
  raw = built.raw;
  qrToken = await makeQr(app);
}, 60_000);

describe("the Kitchen QR", () => {
  it("is created by the messwala, carries only the mess, and is shown to the kitchen staff", async () => {
    const res = await as(app, w.boss).get(`/api/v1/messes/${w.messA}/kitchen-qr`);
    expect(res.body.qr.token).toBe(qrToken);
    expect(res.body.qr.url).toBe(`${BASE}/k/${qrToken}`);
    expect(res.body.qr.matrix.size).toBeGreaterThan(0);
    const blob = JSON.stringify(res.body);
    for (const secret of [RAVI, PRIYA, "Ravi", w.ravi, w.priya]) expect(blob).not.toContain(secret);
    const kitchen = await as(app, w.kitchen).get("/api/v1/kitchen/kitchen-qr");
    expect(kitchen.status).toBe(200);
    expect(kitchen.body).toMatchObject({ messName: "Annapurna Mess", qr: { token: qrToken } });
  });

  it("can be managed only by the mess's own messwala", async () => {
    expect((await as(app, w.kitchen).post(`/api/v1/messes/${w.messA}/kitchen-qr`)).status).toBe(403);
    expect((await del(app, w.kitchen, `/api/v1/messes/${w.messA}/kitchen-qr`)).status).toBe(403);
    expect([403, 404]).toContain((await as(app, w.bossB).get(`/api/v1/messes/${w.messA}/kitchen-qr`)).status);
    expect([403, 404]).toContain((await as(app, w.bossB).post(`/api/v1/messes/${w.messA}/kitchen-qr`)).status);
    expect((await request(app).get(`/api/v1/messes/${w.messA}/kitchen-qr`)).status).toBe(401);
    expect((await request(app).get("/api/v1/kitchen/kitchen-qr")).status).toBe(401);
    // a student session is not a messwala session
    const cookie = await signInByQr(RAVI);
    expect((await request(app).post(`/api/v1/messes/${w.messA}/kitchen-qr`).set("Cookie", cookie).send({})).status).toBe(401);
  });

  it("answers the public page with the mess's name only; an invalid, revoked or replaced token is the same 404", async () => {
    const ok = await request(app).get(`/api/v1/public/kitchen-qr/${qrToken}`);
    expect(ok.body).toEqual({ messName: "Annapurna Mess", otpAvailable: true });
    expect((await request(app).get("/api/v1/public/kitchen-qr/not-a-token")).status).toBe(404);
    expect((await request(app).get("/api/v1/public/kitchen-qr/AAAAAAAAAAAAAAAAAAAAAA")).status).toBe(404);

    const next = await makeQr(app);
    expect(next).not.toBe(qrToken);
    expect((await request(app).get(`/api/v1/public/kitchen-qr/${qrToken}`)).status).toBe(404); // replaced
    expect((await requestCode(qrToken, RAVI)).status).toBe(404);
    expect(codes).toHaveLength(0);
    expect((await request(app).get(`/api/v1/public/kitchen-qr/${next}`)).status).toBe(200);

    expect((await del(app, w.boss, `/api/v1/messes/${w.messA}/kitchen-qr`)).status).toBe(200);
    expect((await request(app).get(`/api/v1/public/kitchen-qr/${next}`)).status).toBe(404); // revoked
    expect(await prisma.messKitchenQr.count({ where: { messId: w.messA, revokedAt: null } })).toBe(0);
  });

  it("does not open another mess: a number that is not a student of the scanned mess gets nothing", async () => {
    // Bina studies at mess B; the QR is mess A's.
    const res = await requestCode(qrToken, BINA);
    expect(res.body).toEqual({ sent: true });
    expect(codes).toHaveLength(0);
    expect(await prisma.studentAccessOtp.count()).toBe(0);
    expect((await verify(qrToken, BINA, "123456")).status).toBe(401);
    // and mess B's own QR works for her, not for Ravi
    const qrB = await makeQr(app, w.bossB, w.messB);
    await requestCode(qrB, RAVI);
    expect(lastCode(RAVI)).toBeUndefined();
    await requestCode(qrB, BINA);
    expect(lastCode(BINA)).toMatch(/^\d{6}$/);
  });

  it("stops a suspended mess from admitting anyone", async () => {
    await prisma.mess.update({ where: { id: w.messA }, data: { status: "SUSPENDED" } });
    expect((await request(app).get(`/api/v1/public/kitchen-qr/${qrToken}`)).status).toBe(404);
  });
});

describe("one-time code", () => {
  it("answers every number alike, sends only to a student of this mess, and stores only hashes", async () => {
    const known = await requestCode(qrToken, RAVI);
    const unknown = await requestCode(qrToken, "+919812345670");
    expect(known.status).toBe(200);
    expect(unknown.body).toEqual(known.body);
    expect(codes.map((c) => c.to)).toEqual([RAVI]);
    const code = lastCode(RAVI)!;
    expect(code).toMatch(/^\d{6}$/);
    const rows = await prisma.studentAccessOtp.findMany();
    expect(rows).toHaveLength(1);
    const stored = JSON.stringify(rows[0]);
    expect(stored).not.toContain(code);
    expect(stored).not.toContain(RAVI);
    expect(raw()).not.toContain(code);
  });

  it("signs the right student in with a student session: no staff session, no meal recorded", async () => {
    const before = { sessions: await prisma.session.count(), collections: await prisma.mealCollection.count(), passes: await prisma.mealPass.count() };
    await requestCode(qrToken, RAVI);
    const res = await verify(qrToken, RAVI, lastCode(RAVI)!);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ messId: w.messA, messName: "Annapurna Mess" });
    expect(res.headers["cache-control"]).toContain("no-store");
    const cookie = setCookieOf(res)!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(JSON.stringify(res.body)).not.toMatch(/token|password|hash/i);

    const me = await request(app).get("/api/v1/student/me").set("Cookie", cookieOf(res));
    expect(me.body.memberships).toEqual([{ membershipId: w.ravi, messId: w.messA, messName: "Annapurna Mess", displayName: "Ravi Kumar" }]);
    expect({ sessions: await prisma.session.count(), collections: await prisma.mealCollection.count(), passes: await prisma.mealPass.count() }).toEqual(before);
    expect(await prisma.studentSession.count()).toBe(1);
  });

  it("refuses a wrong code, reports nothing different for any failure, and records no collection", async () => {
    await requestCode(qrToken, RAVI);
    const good = lastCode(RAVI)!;
    const wrong = good === "000000" ? "111111" : "000000";
    const bad = await verify(qrToken, RAVI, wrong);
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe("INVALID_CODE");
    expect(setCookieOf(bad)).toBeUndefined();
    const noRequest = await verify(qrToken, PRIYA, "123456"); // never asked for a code
    expect(noRequest.status).toBe(401);
    expect(noRequest.body.error.code).toBe("INVALID_CODE");
    expect(await prisma.mealCollection.count()).toBe(0);
    expect(await prisma.studentSession.count()).toBe(0);
  });

  it("works once: a reused or replaced code is refused", async () => {
    await requestCode(qrToken, RAVI);
    const code = lastCode(RAVI)!;
    expect((await verify(qrToken, RAVI, code)).status).toBe(200);
    expect((await verify(qrToken, RAVI, code)).status).toBe(401);
    // a newer code replaces an older unused one
    await prisma.studentAccessOtp.deleteMany();
    await requestCode(qrToken, PRIYA);
    const first = lastCode(PRIYA)!;
    await prisma.studentAccessOtp.updateMany({ data: { createdAt: new Date(Date.now() - 120_000) } });
    await requestCode(qrToken, PRIYA);
    const second = lastCode(PRIYA)!;
    if (first !== second) expect((await verify(qrToken, PRIYA, first)).status).toBe(401);
  });

  it("expires after ten minutes", async () => {
    await requestCode(qrToken, RAVI);
    await prisma.studentAccessOtp.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await verify(qrToken, RAVI, lastCode(RAVI)!)).status).toBe(401);
  });

  it("locks after five wrong tries, even for the right code afterwards", async () => {
    await requestCode(qrToken, RAVI);
    const good = lastCode(RAVI)!;
    const wrong = good === "000000" ? "111111" : "000000";
    for (let i = 0; i < OTP_MAX_ATTEMPTS; i++) expect((await verify(qrToken, RAVI, wrong)).status).toBe(401);
    expect((await verify(qrToken, RAVI, good)).status).toBe(401);
    expect(await prisma.studentSession.count()).toBe(0);
  });

  it("throttles resends without revealing who is registered", async () => {
    await requestCode(qrToken, RAVI);
    const second = await requestCode(qrToken, RAVI);
    expect(second.body).toEqual({ sent: true });
    expect(codes.filter((c) => c.to === RAVI)).toHaveLength(1); // the second one was withheld, the answer is the same
  });

  it("says plainly when no provider is configured, and sends nothing", async () => {
    const off = buildTestApp({ prisma, config: { appBaseUrl: BASE, authRateLimits: LOOSE } }).app; // default: disabled
    const info = await request(off).get(`/api/v1/public/kitchen-qr/${qrToken}`);
    expect(info.body.otpAvailable).toBe(false);
    const res = await request(off).post("/api/v1/student-access/request-code").send({ token: qrToken, phone: RAVI });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("OTP_NOT_CONFIGURED");
    expect(await prisma.studentAccessOtp.count()).toBe(0);
  });

  it("remembers a phone for 30 days and a plain entry for 12 hours", async () => {
    await signInByQr(RAVI, true);
    await signInByQr(PRIYA, false);
    const day = 24 * 3_600_000;
    const remembered = await prisma.studentSession.findFirstOrThrow({ where: { memberId: w.ravi } });
    const plain = await prisma.studentSession.findFirstOrThrow({ where: { memberId: w.priya } });
    expect(Math.round((remembered.expiresAt.getTime() - remembered.createdAt.getTime()) / day)).toBe(STUDENT_ACCESS.rememberedDays);
    expect(Math.round((plain.expiresAt.getTime() - plain.createdAt.getTime()) / 3_600_000)).toBe(STUDENT_ACCESS.sessionHours);
  });

  it("is rate limited per IP like every other sign-in route", async () => {
    const tight = buildTestApp({ prisma, config: { appBaseUrl: BASE, authRateLimits: { perIp: { limit: 2, windowMs: 60_000 }, failedLoginsPerEmail: { limit: 1000, windowMs: 60_000 } } }, otpSender: fakeOtp() }).app;
    const call = () => request(tight).post("/api/v1/student-access/verify").send({ token: qrToken, phone: RAVI, code: "123456" });
    expect((await call()).status).toBe(401);
    expect((await call()).status).toBe(401);
    expect((await call()).status).toBe(429);
  });
});

describe("personal dashboard link", () => {
  it("is made at send time, carries its token in the fragment, and is stored only as a hash", async () => {
    const url = (await linkService().issueUrl(w.messA, w.ravi))!;
    expect(url).toMatch(new RegExp(`^${BASE}/s#dl_[A-Za-z0-9_-]{43}$`));
    const token = tokenOfUrl(url);
    const rows = await prisma.studentDashboardLink.findMany();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0])).not.toContain(token);
    expect(url).not.toContain(RAVI);
    expect(url).not.toContain(w.ravi); // no student id, phone or database id in the address
    expect(url).not.toContain(w.messA);
  });

  it("opens the dashboard once, with a student session and no staff permission", async () => {
    const token = tokenOfUrl((await linkService().issueUrl(w.messA, w.ravi))!);
    const res = await request(app).post("/api/v1/student-access/link").send({ token });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ messId: w.messA, messName: "Annapurna Mess" });
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.headers["cache-control"]).toContain("no-store");
    const cookie = cookieOf(res);
    expect((await request(app).get("/api/v1/student/me").set("Cookie", cookie)).body.memberships[0].membershipId).toBe(w.ravi);
    expect((await request(app).get("/api/v1/auth/me").set("Cookie", cookie)).status).toBe(401); // not a staff session
    expect((await request(app).get(`/api/v1/messes/${w.messA}/students`).set("Cookie", cookie)).status).toBe(401);
    // single use
    const again = await request(app).post("/api/v1/student-access/link").send({ token });
    expect(again.status).toBe(401);
    expect(again.body.error.code).toBe("INVALID_LINK");
    // the token never reached the server log
    expect(raw()).not.toContain(token);
  });

  it("gives one answer for every kind of bad link", async () => {
    const good = tokenOfUrl((await linkService().issueUrl(w.messA, w.ravi))!);
    const tampered = good.slice(0, -1) + (good.endsWith("A") ? "B" : "A");
    const attempts: unknown[] = [
      { token: tampered },
      { token: "dl_short" },
      { token: "not-even-close" },
      {},
      { token: 42 },
      { token: `dl_${"A".repeat(43)}` },
    ];
    const bodies: string[] = [];
    for (const body of attempts) {
      const res = await request(app).post("/api/v1/student-access/link").send(body as object);
      expect([res.status, res.body.error.code]).toEqual([401, "INVALID_LINK"]);
      bodies.push(JSON.stringify(res.body.error.message));
    }
    expect(new Set(bodies).size).toBe(1);
    // the genuine link is still unused afterwards
    expect((await request(app).post("/api/v1/student-access/link").send({ token: good })).status).toBe(200);
  });

  it("refuses an expired link", async () => {
    const token = tokenOfUrl((await linkService().issueUrl(w.messA, w.ravi))!);
    await prisma.studentDashboardLink.updateMany({ data: { createdAt: new Date(Date.now() - 3 * 86_400_000), expiresAt: new Date(Date.now() - 1000) } });
    expect((await request(app).post("/api/v1/student-access/link").send({ token })).status).toBe(401);
  });

  it("lets only one of two simultaneous openings win", async () => {
    const token = tokenOfUrl((await linkService().issueUrl(w.messA, w.ravi))!);
    const results = await Promise.all([1, 2, 3].map(() => request(app).post("/api/v1/student-access/link").send({ token })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await prisma.studentSession.count()).toBe(1);
  });

  it("ends a forwarded copy once the first one is opened", async () => {
    const svc = linkService();
    const first = tokenOfUrl((await svc.issueUrl(w.messA, w.ravi))!);
    const second = tokenOfUrl((await svc.issueUrl(w.messA, w.ravi))!);
    expect((await request(app).post("/api/v1/student-access/link").send({ token: first })).status).toBe(200);
    expect((await request(app).post("/api/v1/student-access/link").send({ token: second })).status).toBe(401);
  });

  it("is bound to its own student: it opens Ravi's dashboard and never Priya's or Bina's", async () => {
    const token = tokenOfUrl((await linkService().issueUrl(w.messA, w.ravi))!);
    const cookie = cookieOf(await request(app).post("/api/v1/student-access/link").send({ token }));
    const me = await request(app).get("/api/v1/student/me").set("Cookie", cookie);
    expect(me.body.memberships).toHaveLength(1);
    expect(me.body.memberships[0].membershipId).toBe(w.ravi);
    expect((await request(app).get(`/api/v1/student/messes/${w.messB}/bill`).set("Cookie", cookie)).status).toBe(404); // another mess
    expect((await request(app).get(`/api/v1/student/messes/${w.messA}/bill`).set("Cookie", cookie)).status).toBe(200); // their own
  });

  it("is never made for someone who may not have one", async () => {
    const svc = linkService();
    await prisma.messMember.update({ where: { id: w.priya }, data: { deactivatedAt: new Date() } });
    expect(await svc.issueUrl(w.messA, w.priya)).toBeNull();
    expect(await svc.issueUrl(w.messB, w.ravi)).toBeNull(); // Ravi is not a student of mess B
    expect(await svc.issueUrl(w.messA, w.kitchenMemberId)).toBeNull(); // staff are not students
    const off = createDashboardLinkService(prisma, { sessions: createStudentSessionService(prisma), appBaseUrl: null });
    expect(await off.issueUrl(w.messA, w.ravi)).toBeNull(); // no site address: no link
    await prisma.mess.update({ where: { id: w.messA }, data: { status: "SUSPENDED" } });
    expect(await svc.issueUrl(w.messA, w.ravi)).toBeNull();
  });

  it("stops working when the student is deactivated, and is revocable by the messwala", async () => {
    const svc = linkService();
    const a = tokenOfUrl((await svc.issueUrl(w.messA, w.ravi))!);
    await prisma.messMember.update({ where: { id: w.ravi }, data: { deactivatedAt: new Date() } });
    expect((await request(app).post("/api/v1/student-access/link").send({ token: a })).status).toBe(401);
    await prisma.messMember.update({ where: { id: w.ravi }, data: { deactivatedAt: null } });

    const b = tokenOfUrl((await svc.issueUrl(w.messA, w.ravi))!);
    const cookie = cookieOf(await request(app).post("/api/v1/student-access/link").send({ token: b }));
    const c = tokenOfUrl((await svc.issueUrl(w.messA, w.ravi))!);
    // another mess's messwala cannot revoke Ravi; the mess's own messwala can, and everything ends
    expect([403, 404]).toContain((await as(app, w.bossB).post(`/api/v1/messes/${w.messB}/students/${w.ravi}/dashboard-access/revoke`)).status);
    expect([403, 404]).toContain((await as(app, w.bossB).post(`/api/v1/messes/${w.messA}/students/${w.ravi}/dashboard-access/revoke`)).status);
    expect((await as(app, w.kitchen).post(`/api/v1/messes/${w.messA}/students/${w.ravi}/dashboard-access/revoke`)).status).toBe(403);
    const revoked = await as(app, w.boss).post(`/api/v1/messes/${w.messA}/students/${w.ravi}/dashboard-access/revoke`);
    expect(revoked.body).toEqual({ links: 1, sessions: 1 });
    expect((await request(app).get("/api/v1/student/me").set("Cookie", cookie)).status).toBe(401);
    expect((await request(app).post("/api/v1/student-access/link").send({ token: c })).status).toBe(401);
    expect(await prisma.auditLog.count({ where: { action: "student_access.revoked", messId: w.messA } })).toBe(1);
  });

  it("does not let the tenant of another mess revoke a student it does not own", async () => {
    const svc = linkService();
    const t = tokenOfUrl((await svc.issueUrl(w.messA, w.ravi))!);
    // bossB acts inside HIS OWN mess with Ravi's id: no such student there
    const res = await as(app, w.bossB).post(`/api/v1/messes/${w.messB}/students/${w.ravi}/dashboard-access/revoke`);
    expect(res.status).toBe(404);
    expect((await request(app).post("/api/v1/student-access/link").send({ token: t })).status).toBe(200);
  });
});

describe("student session isolation", () => {
  it("is not a staff session and a staff session is not a student session", async () => {
    const student = await sessionCookieForPhone(prisma, RAVI);
    for (const path of [`/api/v1/messes/${w.messA}/students`, `/api/v1/messes/${w.messA}/members`, `/api/v1/messes/${w.messA}/expenses`, "/api/v1/kitchen/today", "/api/v1/auth/profile", "/api/v1/auth/me"]) {
      const res = await request(app).get(path).set("Cookie", student);
      expect([path, res.status]).toEqual([path, 401]);
    }
    for (const staff of [w.boss, w.bossB, w.kitchen]) {
      expect((await request(app).get("/api/v1/student/me").set("Cookie", staff.cookie)).status).toBe(401);
      expect((await request(app).get(`/api/v1/student/messes/${w.messA}/bill`).set("Cookie", staff.cookie)).status).toBe(401);
    }
  });

  it("does not let a student reach another student's records", async () => {
    const ravi = await sessionCookieForPhone(prisma, RAVI);
    const priya = await sessionCookieForPhone(prisma, PRIYA);
    const a = await request(app).get(`/api/v1/student/messes/${w.messA}/bill`).set("Cookie", ravi);
    const b = await request(app).get(`/api/v1/student/messes/${w.messA}/bill`).set("Cookie", priya);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(JSON.stringify(a.body)).not.toEqual(JSON.stringify(b.body)); // each sees their own bill
    // nothing in a request can choose another student
    const me = await request(app).get(`/api/v1/student/me?membershipId=${w.priya}&userId=x`).set("Cookie", ravi).set("X-Student-Id", w.priya);
    expect(me.body.memberships.map((m: { membershipId: string }) => m.membershipId)).toEqual([w.ravi]);
    const bina = await sessionCookieForPhone(prisma, BINA);
    expect((await request(app).get(`/api/v1/student/messes/${w.messA}/bill`).set("Cookie", bina)).status).toBe(404);
  });

  it("rejects an expired, revoked or deactivated session and a forged cookie", async () => {
    const cookie = await sessionCookieForPhone(prisma, RAVI);
    const me = () => request(app).get("/api/v1/student/me").set("Cookie", cookie);
    expect((await me()).status).toBe(200);
    await prisma.studentSession.updateMany({ data: { revokedAt: new Date() } });
    expect((await me()).status).toBe(401);
    await prisma.studentSession.updateMany({ data: { revokedAt: null, createdAt: new Date(Date.now() - 3_600_000), expiresAt: new Date(Date.now() - 1000) } });
    expect((await me()).status).toBe(401);
    await prisma.studentSession.updateMany({ data: { expiresAt: new Date(Date.now() + 3_600_000) } });
    await prisma.messMember.update({ where: { id: w.ravi }, data: { deactivatedAt: new Date() } });
    expect((await me()).status).toBe(401);
    expect((await request(app).get("/api/v1/student/me").set("Cookie", `${STUDENT_COOKIE}=${"A".repeat(43)}`)).status).toBe(401);
    expect((await request(app).get("/api/v1/student/me").set("Cookie", `${STUDENT_COOKIE}=garbage`)).status).toBe(401);
  });

  it("answers MESS_SUSPENDED for a suspended mess", async () => {
    const cookie = await sessionCookieForPhone(prisma, RAVI);
    await prisma.mess.update({ where: { id: w.messA }, data: { status: "SUSPENDED" } });
    const res = await request(app).get(`/api/v1/student/messes/${w.messA}/bill`).set("Cookie", cookie);
    expect([res.status, res.body.error.code]).toEqual([403, "MESS_SUSPENDED"]);
  });

  it("renews a session in the second half of its life, never past the absolute limit", async () => {
    const cookie = await sessionCookieForPhone(prisma, RAVI);
    const fresh = await request(app).get("/api/v1/student/me").set("Cookie", cookie);
    expect(setCookieOf(fresh)).toBeUndefined();
    await prisma.studentSession.updateMany({ data: { expiresAt: new Date(Date.now() + 10 * 60_000) } });
    const renewed = await request(app).get("/api/v1/student/me").set("Cookie", cookie);
    expect(setCookieOf(renewed)).toMatch(/HttpOnly/i);
    expect(setCookieOf(renewed)!.split(";")[0]).toBe(cookie);
    expect((await prisma.studentSession.findFirstOrThrow()).expiresAt.getTime()).toBeGreaterThan(Date.now() + 11 * 3_600_000);
    // past the absolute limit the session is not extended
    const day = 86_400_000;
    const soon = new Date(Date.now() + 5 * 60_000);
    await prisma.studentSession.updateMany({ data: { createdAt: new Date(Date.now() - STUDENT_ACCESS.maxDays * day + 5 * 60_000), expiresAt: soon } });
    const capped = await request(app).get("/api/v1/student/me").set("Cookie", cookie);
    expect(capped.status).toBe(200);
    expect(setCookieOf(capped)).toBeUndefined();
    expect((await prisma.studentSession.findFirstOrThrow()).expiresAt.getTime()).toBe(soon.getTime());
  });

  it("signs this device out", async () => {
    const cookie = await signInByQr(RAVI);
    expect((await request(app).post("/api/v1/student-access/logout").set("Cookie", cookie).send({})).status).toBe(204);
    expect((await request(app).get("/api/v1/student/me").set("Cookie", cookie)).status).toBe(401);
    const token = cookie.split("=")[1]!;
    expect((await prisma.studentSession.findFirstOrThrow({ where: { tokenHash: hashSessionToken(token) } })).revokedAt).not.toBeNull();
  });

  it("starts a fresh session on every entry and ends the one the browser had", async () => {
    const first = await signInByQr(RAVI);
    await prisma.studentAccessOtp.deleteMany();
    await requestCode(qrToken, RAVI);
    const res = await request(app).post("/api/v1/student-access/verify").set("Cookie", first).send({ token: qrToken, phone: RAVI, code: lastCode(RAVI)!, remember: false });
    const second = cookieOf(res);
    expect(second).not.toBe(first);
    expect((await request(app).get("/api/v1/student/me").set("Cookie", first)).status).toBe(401);
    expect((await request(app).get("/api/v1/student/me").set("Cookie", second)).status).toBe(200);
  });

  it("cannot change data with a plain cross-site style request (JSON is required)", async () => {
    const cookie = await sessionCookieForPhone(prisma, RAVI);
    const res = await request(app).post("/api/v1/student-access/logout").set("Cookie", cookie).set("Content-Type", "text/plain").send("x");
    expect(res.status).toBe(415);
  });
});

describe("existing sign-in and housekeeping are untouched", () => {
  it("still signs the three operational roles in with their password", async () => {
    for (const p of [w.boss, w.kitchen]) {
      const res = await request(app).post("/api/v1/auth/login").send({ email: p.email, password: "correct horse battery" });
      expect(res.status).toBe(200);
      expect(res.headers["set-cookie"]?.[0]).toMatch(/^aaharvatika_session=/);
    }
  });

  it("deletes expired links, ended sessions and spent codes, and keeps live ones", async () => {
    const svc = linkService();
    await svc.issueUrl(w.messA, w.ravi);
    await sessionCookieForPhone(prisma, RAVI);
    await requestCode(qrToken, PRIYA);
    const week = 8 * 86_400_000;
    await prisma.studentDashboardLink.create({
      data: { messId: w.messA, memberId: w.ravi, userId: (await prisma.messMember.findUniqueOrThrow({ where: { id: w.ravi } })).userId, tokenHash: "f".repeat(64), createdAt: new Date(Date.now() - week), expiresAt: new Date(Date.now() - week + 3_600_000) },
    });
    await prisma.studentSession.updateMany({ data: {} });
    const m = await memberOf(RAVI);
    await prisma.studentSession.create({ data: { messId: m.messId, memberId: m.id, userId: (await prisma.messMember.findUniqueOrThrow({ where: { id: m.id } })).userId, tokenHash: "e".repeat(64), source: "DASHBOARD_LINK", createdAt: new Date(Date.now() - 2 * week), expiresAt: new Date(Date.now() - week) } });
    await prisma.studentAccessOtp.updateMany({ data: { expiresAt: new Date(Date.now() - 2 * 3_600_000) } });
    const r = await purgeExpiredStudentAccess(prisma);
    expect(r).toEqual({ links: 1, sessions: 1 });
    expect(await purgeExpiredStudentOtps(prisma)).toBe(1);
    expect(await prisma.studentDashboardLink.count()).toBe(1);
    expect(await prisma.studentSession.count()).toBe(1);
  });
});
