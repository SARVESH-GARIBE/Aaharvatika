import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { issueDashboardLink } from "../../src/modules/student-login/dashboard-link.js";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { createMockProvider, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * Personal dashboard links: student- and mess-specific, hashed at rest, single use, expiring, revocable, and refused the
 * same way whatever the reason. WhatsApp is the mock provider; nothing leaves the process.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const RAVI = "+919876500001"; // tiffin student of mess A (opted in)
const PRIYA = "+919876500002"; // student of mess A
const BASE = "https://app.example.test";

let w: World;
let mock: MockWhatsAppProvider;
let seq = 0;
const T = new Date();

const wa = () => createWhatsAppService(prisma, { clock: () => T });
const dispatcher = (appBaseUrl: string | undefined = BASE) => createWhatsAppDispatcher(prisma, mock, createMealsService(prisma, { clock: () => T }), { clock: () => T, ...(appBaseUrl ? { appBaseUrl } : {}) });
/** Texts LOGIN, sends the reply, and returns the whole reply text. */
async function loginReply(from: string, appBaseUrl?: string | null): Promise<string | null> {
  const before = mock.sent.length;
  await wa().handleInbound({ providerMessageId: `wamid.dl.${++seq}`, from, text: "login" });
  await (appBaseUrl === null ? dispatcher("") : dispatcher(appBaseUrl)).run();
  const sent = mock.sent.slice(before).find((m) => m.kind === "STUDENT_INFO");
  return sent && sent.kind === "STUDENT_INFO" ? sent.text : null;
}
const tokenIn = (text: string | null) => /#(dl_[A-Za-z0-9_-]{43})/.exec(text ?? "")?.[1] ?? null;
const exchange = (token: string, cookie?: string) => {
  const r = request(w.server).post("/api/v1/auth/student/link").send({ token });
  return cookie ? r.set("Cookie", cookie) : r;
};
const cookieOf = (res: request.Response) => ((res.headers["set-cookie"] as unknown as string[] | undefined)?.[0] ?? "").split(";")[0] ?? "";
const newLink = async (member = w.ravi, mess = w.messA) => (await issueDashboardLink(prisma, mess, member, new Date()))!;

beforeEach(async () => {
  w = await buildWorld(prisma);
  mock = createMockProvider();
}, 60_000);

describe("getting a link", () => {
  it("the LOGIN reply carries a link (fragment, not query) next to the code when the app address is known", async () => {
    const text = await loginReply(RAVI);
    expect(text).toMatch(/\b\d{6}\b/);
    expect(text).toContain(`${BASE}/s#dl_`);
    expect(text).not.toContain("?token");
  });

  it("without an app address the reply is the old code-only reply", async () => {
    const text = await loginReply(RAVI, null);
    expect(text).toMatch(/\b\d{6}\b/);
    expect(text).not.toContain("/s#");
  });

  it("only a hash is stored: the token and the phone number appear nowhere in the database", async () => {
    const token = tokenIn(await loginReply(RAVI))!;
    const everything = JSON.stringify([await prisma.studentDashboardLink.findMany(), await prisma.whatsAppMessage.findMany(), await prisma.auditLog.findMany()]);
    expect(everything).not.toContain(token);
    expect(everything).not.toContain(token.slice(3));
    expect(everything).not.toContain(RAVI);
    expect(await prisma.studentDashboardLink.findFirstOrThrow()).toMatchObject({ messId: w.messA, memberId: w.ravi, tokenHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });

  it("tokens are unpredictable: distinct and long", async () => {
    const tokens = await Promise.all([newLink(), newLink(w.priya), newLink(w.ravi)]);
    expect(new Set(tokens).size).toBe(3);
    for (const t of tokens) expect(t).toMatch(/^dl_[A-Za-z0-9_-]{43}$/);
  });

  it("a dine-in student, an unconfirmed student and a wrong number get no link", async () => {
    await prisma.messMember.update({ where: { id: w.priya }, data: { whatsappConfirmedAt: null, serviceMode: "DINE_IN" } });
    expect(await issueDashboardLink(prisma, w.messA, w.priya)).toBeNull();
    await prisma.messMember.update({ where: { id: w.priya }, data: { serviceMode: null } });
    expect(await issueDashboardLink(prisma, w.messA, w.priya)).toBeNull();
    await prisma.messMember.update({ where: { id: w.ravi }, data: { wrongNumberAt: new Date(), deactivatedAt: new Date(), whatsappConfirmedAt: null } });
    expect(await issueDashboardLink(prisma, w.messA, w.ravi)).toBeNull();
  });

  it("a newer link ends the older unused one", async () => {
    const first = await newLink();
    const second = await newLink();
    expect((await exchange(first)).status).toBe(401);
    expect((await exchange(second)).status).toBe(200);
  });
});

describe("opening a link", () => {
  it("signs the student in to their own memberships only, and sets no-store", async () => {
    const res = await exchange(await newLink());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(res.body).toMatchObject({ messId: w.messA, memberships: [expect.objectContaining({ messId: w.messA })] });
    expect(JSON.stringify(res.body)).not.toContain(PRIYA);
    const me = await request(w.server).get("/api/v1/student/me").set("Cookie", cookieOf(res));
    expect(me.status).toBe(200);
  });

  it("the session opens no staff route", async () => {
    const cookie = cookieOf(await exchange(await newLink()));
    for (const url of [`/api/v1/messes/${w.messA}`, `/api/v1/messes/${w.messA}/students`, `/api/v1/messes/${w.messA}/billing/policy`]) {
      expect([403, 404], url).toContain((await request(w.server).get(url).set("Cookie", cookie)).status);
    }
  });

  it("works once: a forwarded copy used afterwards is refused", async () => {
    const token = await newLink();
    expect((await exchange(token)).status).toBe(200);
    const again = await exchange(token);
    expect(again.status).toBe(401);
    expect(again.body.error.code).toBe("INVALID_LINK");
  });

  it("two simultaneous openings: exactly one wins", async () => {
    const token = await newLink();
    const results = await Promise.all([exchange(token), exchange(token), exchange(token)]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
  });

  it("an expired link is refused", async () => {
    const token = await newLink();
    await prisma.studentDashboardLink.updateMany({ data: { expiresAt: new Date(Date.now() - 1000), createdAt: new Date(Date.now() - 2000) } });
    expect((await exchange(token)).status).toBe(401);
  });

  it("an unknown, malformed or empty token is refused with the same answer as a used one", async () => {
    const used = await newLink();
    await exchange(used);
    const answers = await Promise.all([used, `dl_${"A".repeat(43)}`, "dl_short", "", "x".repeat(300)].map((t) => exchange(t)));
    for (const a of answers) expect([a.status, a.body.error.code]).toEqual([401, "INVALID_LINK"]);
    expect((await request(w.server).post("/api/v1/auth/student/link").send({})).status).toBe(401);
  });

  it("a deactivated student and a suspended mess kill the link", async () => {
    const cases: [string, () => Promise<unknown>][] = [
      ["deactivated", () => prisma.messMember.update({ where: { id: w.ravi }, data: { deactivatedAt: new Date() } })],
      ["suspended mess", () => prisma.mess.update({ where: { id: w.messA }, data: { status: "SUSPENDED" } })],
    ];
    for (const [name, change] of cases) {
      const token = await newLink();
      await change();
      expect((await exchange(token)).status, name).toBe(401);
      await buildBack();
    }
  });

  it("a link row naming a different person than the membership is refused (a membership itself can never move)", async () => {
    const token = await newLink();
    const other = await prisma.user.findFirstOrThrow({ where: { id: { not: (await prisma.messMember.findUniqueOrThrow({ where: { id: w.ravi } })).userId } } });
    await prisma.studentDashboardLink.updateMany({ data: { userId: other.id } });
    expect((await exchange(token)).status).toBe(401);
  });

  it("replaces the browser's previous session instead of stacking one", async () => {
    const first = cookieOf(await exchange(await newLink()));
    const second = cookieOf(await exchange(await newLink(), first));
    expect(second).not.toBe(first);
    expect((await request(w.server).get("/api/v1/student/me").set("Cookie", first)).status).toBe(401);
    expect((await request(w.server).get("/api/v1/student/me").set("Cookie", second)).status).toBe(200);
  });
});

async function buildBack() {
  await prisma.messMember.update({ where: { id: w.ravi }, data: { deactivatedAt: null } });
  await prisma.mess.update({ where: { id: w.messA }, data: { status: "ACTIVE" } });
}

describe("other mess, other student", () => {
  it("a link cannot be made for a member through another mess", async () => {
    expect(await issueDashboardLink(prisma, w.messB, w.ravi)).toBeNull();
    expect(await issueDashboardLink(prisma, w.messA, w.studentB)).toBeNull();
  });

  it("another mess's messwala cannot revoke it, and the link still works", async () => {
    const token = await newLink();
    const res = await as(w.server, w.bossB).post(`/api/v1/messes/${w.messB}/students/${w.ravi}/dashboard-link/revoke`);
    expect([403, 404]).toContain(res.status);
    expect((await exchange(token)).status).toBe(200);
  });

  it("a row moved to another mess does not open (mess and member must agree)", async () => {
    const token = await newLink();
    await prisma.studentDashboardLink.updateMany({ data: { messId: w.messB } });
    expect((await exchange(token)).status).toBe(401);
  });
});

describe("revoking", () => {
  it("the messwala ends a student's unused links, audited without the token", async () => {
    const token = await newLink();
    const res = await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/students/${w.ravi}/dashboard-link/revoke`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ revoked: 1 });
    expect((await exchange(token)).status).toBe(401);
    const rows = await prisma.auditLog.findMany({ where: { action: "member.dashboard_link_revoked" } });
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it("revoking needs a signed-in messwala", async () => {
    expect((await request(w.server).post(`/api/v1/messes/${w.messA}/students/${w.ravi}/dashboard-link/revoke`).send({})).status).toBe(401);
    const cookie = cookieOf(await exchange(await newLink()));
    const res = await request(w.server).post(`/api/v1/messes/${w.messA}/students/${w.ravi}/dashboard-link/revoke`).set("Cookie", cookie).send({});
    expect([403, 404]).toContain(res.status);
  });
});

describe("the LOGIN code keeps working (compatibility)", () => {
  it("is unchanged for students who ignore the link", async () => {
    const text = await loginReply(RAVI);
    const code = /\b(\d{6})\b/.exec(text!)?.[1];
    const res = await request(w.server).post("/api/v1/auth/student/login").send({ phone: RAVI, code });
    expect(res.status).toBe(200);
  });
});

describe("what a redeemed link can and cannot reach", () => {
  const portal = (cookie: string, path: string) => request(w.server).get(`/api/v1/student/messes/${path}`).set("Cookie", cookie);

  it("only the signed-in student's own data: another student's address, delivery and bill never appear", async () => {
    await as(w.server, w.boss).put(`/api/v1/messes/${w.messA}/students/${w.priya}/delivery-address`, { preference: "HOME_DELIVERY", line1: "Secret Lane 99", area: "Baner", city: "Pune", pinCode: "411045", latitude: 18.55, longitude: 73.79 });
    const cookie = cookieOf(await exchange(await newLink(w.ravi)));
    for (const tail of ["delivery-address", "delivery", "plan", "bill", "menu", "attendance"]) {
      const res = await portal(cookie, `${w.messA}/${tail}`);
      expect(JSON.stringify(res.body), tail).not.toContain("Secret Lane");
      expect(JSON.stringify(res.body), tail).not.toContain(PRIYA);
    }
  });

  it("another mess is closed to it, even the mess whose student shares nothing with this one", async () => {
    const cookie = cookieOf(await exchange(await newLink(w.ravi)));
    for (const tail of ["menu", "plan", "bill", "delivery-address", "delivery"]) {
      expect([403, 404], tail).toContain((await portal(cookie, `${w.messB}/${tail}`)).status);
    }
  });

  it("cannot confirm another student's delivery, and cannot write to staff routes", async () => {
    const cookie = cookieOf(await exchange(await newLink(w.ravi)));
    const post = (url: string, body: object = {}) => request(w.server).post(url).set("Cookie", cookie).send(body);
    expect([403, 404]).toContain((await post(`/api/v1/student/messes/${w.messA}/delivery/00000000-0000-7000-8000-000000000000/received`)).status);
    expect([401, 403, 404]).toContain((await post(`/api/v1/messes/${w.messA}/students/${w.priya}/dashboard-link/revoke`)).status);
    expect([401, 403, 404]).toContain((await request(w.server).put(`/api/v1/messes/${w.messA}/students/${w.ravi}/service-mode`).set("Cookie", cookie).send({ serviceMode: "DINE_IN" })).status);
    expect(await prisma.messMember.findUniqueOrThrow({ where: { id: w.ravi }, select: { serviceMode: true } })).toEqual({ serviceMode: null });
  });

  it("Priya's own link does not open Ravi's account, and a link names no one in the request", async () => {
    const priyaCookie = cookieOf(await exchange(await newLink(w.priya)));
    const me = await request(w.server).get("/api/v1/student/me").set("Cookie", priyaCookie);
    expect(me.body.memberships).toHaveLength(1);
    expect(JSON.stringify(me.body)).not.toContain(w.ravi);
    const res = await request(w.server).post("/api/v1/auth/student/link").send({ token: await newLink(w.ravi), memberId: w.priya, messId: w.messB, userId: "x" });
    expect(res.status).toBe(200);
    expect(res.body.messId).toBe(w.messA);
    expect(JSON.stringify(res.body.memberships)).not.toContain(w.priya);
  });
});

describe("the token never reaches logs or error output", () => {
  it("is absent from every log line and from the response of a refused link", async () => {
    const { buildTestApp } = await import("../helpers/app.js");
    const built = buildTestApp({ prisma });
    const token = await newLink();
    const ok = await request(built.app).post("/api/v1/auth/student/link").send({ token });
    const bad = await request(built.app).post("/api/v1/auth/student/link").send({ token });
    const worse = await request(built.app).post("/api/v1/auth/student/link").send({ token: `${token}x` });
    expect([ok.status, bad.status, worse.status]).toEqual([200, 401, 401]);
    expect(built.raw()).not.toContain(token);
    expect(built.raw()).not.toContain(token.slice(3));
    expect(JSON.stringify([bad.body, worse.body])).not.toContain(token);
    expect(bad.headers["referrer-policy"] ?? "").not.toContain("unsafe");
    expect(ok.headers["cache-control"]).toContain("no-store");
    expect(ok.headers["referrer-policy"]).toBe("no-referrer");
  });
});

describe("a person who is also staff somewhere gets no link", () => {
  const makeStaffElsewhere = async () => {
    const { userId } = await prisma.messMember.findUniqueOrThrow({ where: { id: w.ravi }, select: { userId: true } });
    await prisma.messMember.create({ data: { messId: w.messB, userId, role: "KITCHEN_STAFF" } });
    return userId;
  };

  it("no link is made for them, and one made earlier stops working once they become staff", async () => {
    const early = await newLink();
    await makeStaffElsewhere();
    expect(await issueDashboardLink(prisma, w.messA, w.ravi)).toBeNull();
    const res = await exchange(early);
    expect(res.status).toBe(401);
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("a deactivated staff role does not block a student", async () => {
    const userId = await makeStaffElsewhere();
    await prisma.messMember.updateMany({ where: { userId, messId: w.messB }, data: { deactivatedAt: new Date() } });
    expect(await issueDashboardLink(prisma, w.messA, w.ravi)).not.toBeNull();
  });
});
