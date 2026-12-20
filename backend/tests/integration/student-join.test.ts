import { createHmac } from "node:crypto";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createJoinService, purgeOldJoinRequests } from "../../src/modules/join/join.service.js";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { createMessService } from "../../src/modules/mess/mess.service.js";
import { createStudentService } from "../../src/modules/students/student.service.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { createInboundRouter } from "../../src/modules/whatsapp/inbound-router.js";
import { createOwnerService } from "../../src/modules/whatsapp/owner.service.js";
import { createMockProvider } from "../../src/modules/whatsapp/provider.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { buildTestApp } from "../helpers/app.js";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { connectNumber } from "../helpers/whatsapp-connection.js";

/**
 * Joining a mess from its QR, against the real test database: the public form, the VERIFY message, the messwala's
 * decision and the welcome. World: mess A (boss; Ravi, Priya, a kitchen account) and mess B (bossB; Bina), each
 * with a connected number.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const NEW = "+919812345678";
const RAVI = "+919876500001";
const SECRET = "a-test-app-secret-of-32-characters!";

let w: World;
let seq = 0;

beforeEach(async () => {
  w = await buildWorld(prisma);
  await connectNumber(prisma, w.messA, "100001", w.boss.id);
  await connectNumber(prisma, w.messB, "100002", w.bossB.id);
}, 60_000);

const owner = (who = w.boss) => as(w.server, who);
const link = async (messId = w.messA, who = w.boss) => (await owner(who).post(`/api/v1/messes/${messId}/join-link`, {})).body.token as string;
const submit = (token: string, phone = NEW, name = "Neha Patil") => request(w.server).post(`/api/v1/public/join/${token}`).send({ name, phone });
const service = () => createJoinService(prisma, createStudentService(prisma, createMessService(prisma)));
const router = () => createInboundRouter(createOwnerService(prisma), createWhatsAppService(prisma), service());
const send = (messId: string, from: string, text: string, id = `wamid.join.${++seq}`) =>
  router().handleInbound({ providerMessageId: id, from, text, messId }) as Promise<{ outcome: string } | null>;
const list = async (messId = w.messA, who = w.boss) => (await owner(who).get(`/api/v1/messes/${messId}/join-requests`)).body as { items: { id: string; name: string; phone: string }[]; unverified: number };
const approve = (id: string, messId = w.messA, who = w.boss) => owner(who).post(`/api/v1/messes/${messId}/join-requests/${id}/approve`, {});
const flush = async () => {
  const mock = createMockProvider();
  await createWhatsAppDispatcher(prisma, mock, createMealsService(prisma)).run();
  return mock.sent;
};
/** Form, VERIFY from the phone, and the waiting request's id. */
async function verified(phone = NEW, name = "Neha Patil", messId = w.messA, who = w.boss) {
  const token = await link(messId, who);
  const res = await submit(token, phone, name);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  expect((await send(messId, phone, res.body.message))?.outcome).toBe("VERIFY_OK");
  return (await list(messId, who)).items.find((i) => i.phone === phone)!.id;
}

describe("the joining link", () => {
  it("is created, shown, replaced and turned off; only a live token resolves, and only to its own mess", async () => {
    const first = await link();
    expect(first).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(first).not.toContain(w.messA);
    const info = await request(w.server).get(`/api/v1/public/join/${first}`);
    expect(info.body).toEqual({ messName: "Annapurna Mess", city: null, whatsappReady: true });
    expect(info.headers["cache-control"]).toContain("no-store");

    const second = await link();
    expect((await request(w.server).get(`/api/v1/public/join/${first}`)).status).toBe(404);
    expect((await submit(first)).status).toBe(404);
    expect((await request(w.server).get(`/api/v1/public/join/${second}`)).status).toBe(200);
    for (const bad of ["x".repeat(22), "short", w.messA]) expect((await request(w.server).get(`/api/v1/public/join/${bad}`)).status).toBe(404);

    await prisma.mess.update({ where: { id: w.messA }, data: { joinTokenExpiresAt: new Date(Date.now() - 1000) } });
    expect((await submit(second)).status).toBe(404);
    const third = await link();
    expect((await request(w.server).delete(`/api/v1/messes/${w.messA}/join-link`).set("Cookie", w.boss.cookie)).body).toMatchObject({ enabled: false, token: null });
    expect((await submit(third)).status).toBe(404);
  });

  it("is the messwala's alone: kitchen staff, another mess's owner and signed-out callers are refused", async () => {
    for (const who of [w.kitchen, w.bossB]) {
      expect((await owner(who).get(`/api/v1/messes/${w.messA}/join-link`)).status).toBeGreaterThanOrEqual(403);
      expect((await owner(who).post(`/api/v1/messes/${w.messA}/join-link`, {})).status).toBeGreaterThanOrEqual(403);
      expect((await owner(who).get(`/api/v1/messes/${w.messA}/join-requests`)).status).toBeGreaterThanOrEqual(403);
    }
    expect((await request(w.server).get(`/api/v1/messes/${w.messA}/join-requests`)).status).toBe(401);
  });
});

describe("asking and verifying", () => {
  it("gives the message to send and a wa.me link; asking changes nothing about members", async () => {
    const members = await prisma.messMember.count();
    const res = await submit(await link());
    expect(res.status).toBe(202);
    expect(res.body.message).toMatch(/^VERIFY [A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(res.body.whatsappUrl).toBe(`https://wa.me/919000000000?text=${encodeURIComponent(res.body.message)}`);
    expect(await prisma.messMember.count()).toBe(members);
    expect(await list()).toEqual({ items: [], unverified: 1 });
    const row = await prisma.joinRequest.findFirstOrThrow();
    expect(row.codeHash).not.toContain(res.body.message.slice(7).replace("-", ""));
  });

  it("is verified only by the right code, from that phone, on that mess's number, once", async () => {
    const { message } = (await submit(await link())).body;
    expect((await send(w.messA, "+919800000000", message))?.outcome).toBe("VERIFY_NO_MATCH");
    expect((await send(w.messB, NEW, message))?.outcome).toBe("VERIFY_NO_MATCH");
    expect((await send(w.messA, NEW, "VERIFY AAAA-AAAA"))?.outcome).toBe("VERIFY_NO_MATCH");
    expect((await list()).items).toEqual([]);

    expect((await send(w.messA, NEW, message.toLowerCase(), "wamid.once"))?.outcome).toBe("VERIFY_OK");
    expect((await send(w.messA, NEW, message, "wamid.once"))?.outcome).toBe("DUPLICATE");
    expect((await send(w.messA, NEW, message))?.outcome).toBe("VERIFY_NO_MATCH"); // the code is spent
    expect((await list()).items).toHaveLength(1);
    expect((await list(w.messB, w.bossB)).items).toEqual([]);
  });

  it("refuses an expired code, and stops guessing after a few tries", async () => {
    const { message } = (await submit(await link())).body;
    await prisma.joinRequest.updateMany({ data: { codeExpiresAt: new Date(Date.now() - 1000) } });
    expect((await send(w.messA, NEW, message))?.outcome).toBe("VERIFY_NO_MATCH");
    for (let i = 0; i < 4; i++) await send(w.messA, NEW, `VERIFY BBBB-BBB${i + 2}`);
    expect((await send(w.messA, NEW, "VERIFY CCCC-CCCC"))?.outcome).toBe("VERIFY_RATE_LIMITED");
  });

  it("keeps one open request per mess and phone, and the form cannot rewrite a verified one", async () => {
    const token = await link();
    const a = (await submit(token)).body.message;
    const b = (await submit(token, NEW, "Neha P")).body.message;
    expect(await prisma.joinRequest.count()).toBe(1);
    expect((await send(w.messA, NEW, a))?.outcome).toBe("VERIFY_NO_MATCH");
    expect((await send(w.messA, NEW, b))?.outcome).toBe("VERIFY_OK");

    const again = await submit(token, NEW, "Somebody Else");
    expect(again.status).toBe(202); // the same answer as for a new number
    expect((await list()).items).toMatchObject([{ name: "Neha P", phone: NEW }]);
    expect((await send(w.messA, NEW, again.body.message))?.outcome).toBe("VERIFY_OK");
    expect(await prisma.joinRequest.count()).toBe(1);
  });

  it("expires what nobody verified or decided, and later deletes it", async () => {
    const id = await verified();
    await prisma.joinRequest.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await list()).items).toEqual([]);
    expect((await approve(id)).status).toBe(404);
    expect((await prisma.joinRequest.findFirstOrThrow()).status).toBe("EXPIRED");
    expect(await purgeOldJoinRequests(prisma, new Date(Date.now() + 40 * 86_400_000))).toBe(1);
  });

  it("works through the signed webhook, and a sender to an unknown number is ignored", async () => {
    const app = buildTestApp({ prisma, config: { whatsappWebhook: { appSecret: SECRET, verifyToken: "a-test-verify-token" } } }).app;
    const { message } = (await submit(await link())).body;
    const deliver = (phoneNumberId: string, id: string) => {
      const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field: "messages", value: { metadata: { phone_number_id: phoneNumberId }, messages: [{ id, from: NEW.slice(1), type: "text", text: { body: message } }] } }] }] });
      return request(app).post("/api/v1/whatsapp/webhook").set("Content-Type", "application/json").set("X-Hub-Signature-256", `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`).send(body);
    };
    expect((await deliver("999999", "wamid.web.1")).status).toBe(200);
    expect((await list()).items).toEqual([]);
    expect((await deliver("100001", "wamid.web.2")).status).toBe(200);
    expect((await list()).items).toHaveLength(1);
  });
});

describe("approval and rejection", () => {
  it("approval enrols the student, records their opt-in and sends one welcome, never before", async () => {
    const id = await verified();
    expect(await flush()).toEqual([]);

    const res = await approve(id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.welcome).toBe("QUEUED");
    const member = await prisma.messMember.findUniqueOrThrow({ where: { id: res.body.studentId }, include: { user: true, whatsappConsents: true } });
    expect(member).toMatchObject({ messId: w.messA, role: "STUDENT", displayName: "Neha Patil" });
    expect(member.user.phone).toBe(NEW);
    expect(member.whatsappConfirmedAt).not.toBeNull();
    expect(member.whatsappConsents).toMatchObject([{ kind: "OPT_IN", source: "STUDENT_WHATSAPP", joinRequestId: id, inviteId: null }]);
    expect((await flush()).map((m) => [m.kind, m.to])).toEqual([["OPT_IN_CONFIRMED", NEW]]);
    expect((await approve(id)).status).toBe(404);
    expect(await flush()).toEqual([]);
    expect((await send(w.messA, NEW, "MENU"))?.outcome).toBe("INFO_QUEUED");
  });

  it("rejection creates nothing and sends nothing", async () => {
    const id = await verified();
    const users = await prisma.user.count();
    expect((await owner().post(`/api/v1/messes/${w.messA}/join-requests/${id}/reject`, {})).status).toBe(204);
    expect(await prisma.user.count()).toBe(users);
    expect((await approve(id)).status).toBe(404);
    expect(await flush()).toEqual([]);
  });

  it("another mess's owner cannot see, approve or reject it", async () => {
    const id = await verified();
    expect((await approve(id, w.messB, w.bossB)).status).toBe(404);
    expect((await owner(w.bossB).post(`/api/v1/messes/${w.messB}/join-requests/${id}/reject`, {})).status).toBe(404);
    expect((await approve(id, w.messA, w.bossB)).status).toBeGreaterThanOrEqual(403);
    expect((await approve(id, w.messA, w.kitchen)).status).toBeGreaterThanOrEqual(403);
    expect((await list()).items).toHaveLength(1);
  });

  it("an existing student joins a second mess on the same account", async () => {
    const before = await prisma.user.findUniqueOrThrow({ where: { phone: RAVI } });
    const id = await verified(RAVI, "Ravi", w.messB, w.bossB);
    const res = await approve(id, w.messB, w.bossB);
    expect(res.status).toBe(200);
    expect(await prisma.user.count({ where: { phone: RAVI } })).toBe(1);
    const memberships = await prisma.messMember.findMany({ where: { userId: before.id }, select: { messId: true } });
    expect(memberships.map((m) => m.messId).sort()).toEqual([w.messA, w.messB].sort());
  });

  it("an existing member is not added twice", async () => {
    const id = await verified(RAVI, "Ravi");
    const res = await approve(id);
    expect(res.body.studentId).toBe(w.ravi);
    expect(await prisma.messMember.count({ where: { messId: w.messA, user: { phone: RAVI } } })).toBe(1);
  });

  it("sends no free text outside WhatsApp's 24 hours, and says so", async () => {
    const id = await verified();
    await prisma.whatsAppInbound.updateMany({ where: { command: "VERIFY" }, data: { receivedAt: new Date(Date.now() - 25 * 3_600_000) } });
    const res = await approve(id);
    expect(res.body.welcome).toBe("TEMPLATE_REQUIRED");
    expect(await flush()).toEqual([]);
  });

  it("does not opt in someone who sent STOP after verifying", async () => {
    const id = await verified();
    await new Promise((r) => setTimeout(r, 20));
    await send(w.messA, NEW, "STOP");
    const res = await approve(id);
    expect(res.body.welcome).toBe("OPTED_OUT");
    expect((await prisma.messMember.findUniqueOrThrow({ where: { id: res.body.studentId } })).whatsappConfirmedAt).toBeNull();
    expect(await flush()).toEqual([]);
  });
});
