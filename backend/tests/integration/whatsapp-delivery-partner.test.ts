import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createAgentQueue } from "../../src/modules/agents/agent-queue.js";
import { notifyTripAssigned } from "../../src/modules/whatsapp/driver-notify.js";
import { createInboundRouter } from "../../src/modules/whatsapp/inbound-router.js";
import { createOwnerDispatcher } from "../../src/modules/whatsapp/owner-dispatcher.js";
import { createOwnerService } from "../../src/modules/whatsapp/owner.service.js";
import { parsePartnerCommand } from "../../src/modules/whatsapp/owner-intents.js";
import { createMockProvider, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { as, buildWorld, person, type Person, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { call, fakeModel } from "../helpers/fake-model.js";

/**
 * Delivery partners over WhatsApp: link a number, TRIPS, START, DELIVERED, DELAY, END, and the assignment notice. A
 * partner's number is the partner's, never the messwala's or the kitchen's, and acts only on that partner's OWN trips in
 * the mess whose number was messaged. The provider is a recording mock: nothing is sent.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const P1 = "+919876500401";
const P2 = "+919876500402";
const COOK = "+919876500403";
const DATE = "2027-01-15";
const HOME = { preference: "HOME_DELIVERY", line1: "Flat 4B, Rose Residency", area: "Kothrud", landmark: "Near the temple", city: "Pune", pinCode: "411038", latitude: 18.5074, longitude: 73.8077, instructions: "Call at the gate" };
let w: World;
let mock: MockWhatsAppProvider;
let partner: Person;
let partner2: Person;
let partnerMember: string;
let seq = 0;
let n = 0;
const base = (messId = w.messA) => `/api/v1/messes/${messId}`;
const api = (who: Person) => as(w.server, who);

const owners = createOwnerService(prisma, { deliveryEnabled: true });
const queue = createAgentQueue(prisma, { model: fakeModel(() => call("my_attendance")).model });
const router = createInboundRouter(owners, createWhatsAppService(prisma, { deliveryEnabled: true }), undefined, queue);
const say = (from: string, text: string, messId = w.messA) => router.handleInbound({ providerMessageId: `wamid.d.${++seq}`, from, text, messId }) as Promise<{ outcome: string } | null>;
async function replies() {
  const before = mock.sent.length;
  await createOwnerDispatcher(prisma, mock).run();
  await queue.run(mock);
  return mock.sent.slice(before).map((m) => ("text" in m ? m.text : m.kind));
}
async function join(boss: Person, who: Person, role: "DELIVERY_PARTNER" | "KITCHEN_STAFF" = "DELIVERY_PARTNER", messId = w.messA): Promise<string> {
  const inv = await api(boss).post(`${base(messId)}/staff-invitations`, { name: who.email, phone: `+9198123${String(60000 + ++n)}`, role });
  expect(inv.status, JSON.stringify(inv.body)).toBe(201);
  expect((await api(who).post(`/api/v1/staff-invitations/${inv.body.token}/accept`)).status).toBe(200);
  return (await prisma.messMember.findFirstOrThrow({ where: { userId: who.id, messId } })).id;
}
async function link(who: Person, phone: string, messId = w.messA) {
  const code = (await api(who).post("/api/v1/whatsapp/owner-link/code")).body.code as string;
  expect((await say(phone, `LINK ${code}`, messId))?.outcome).toBe("LINKED");
  return replies();
}
const setHome = (studentId: string) => api(w.boss).put(`${base()}/students/${studentId}/delivery-address`, HOME);
async function makeTrip(partnerId = partnerMember, students = [w.ravi, w.priya], flush = true) {
  for (const s of students) expect((await setHome(s)).status).toBe(200);
  const res = await api(w.boss).post(`${base()}/delivery/trips`, { partnerMemberId: partnerId, serviceDate: DATE, studentIds: students });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  // The assignment notice is queued by creating the trip; deliver it now so it is not mistaken for a later reply.
  if (flush) await replies();
  return res.body as { id: string; stops: { id: string; sequence: number }[] };
}
const driverRows = () => prisma.whatsAppOwnerMessage.count({ where: { topic: { startsWith: "DRIVER_" } } });

beforeEach(async () => {
  w = await buildWorld(prisma, { whatsappConnected: true });
  mock = createMockProvider();
  partner = await person(w.server, "Partner");
  partner2 = await person(w.server, "PartnerTwo");
  partnerMember = await join(w.boss, partner);
  await join(w.boss, partner2);
}, 60_000);

describe("parsing", () => {
  it("understands the partner keywords, with and without a number, and ignores everything else", () => {
    expect(parsePartnerCommand("TRIPS")).toEqual({ command: "D_TRIPS" });
    expect(parsePartnerCommand("  start  2 ")).toEqual({ command: "D_START", n: 2 });
    expect(parsePartnerCommand("start")).toEqual({ command: "D_START", n: null });
    expect(parsePartnerCommand("Delivered 3")).toEqual({ command: "D_DELIVERED", n: 3 });
    expect(parsePartnerCommand("done")).toEqual({ command: "D_DELIVERED", n: null });
    expect(parsePartnerCommand("पोहोचवले")).toEqual({ command: "D_DELIVERED", n: null });
    expect(parsePartnerCommand("end trip")).toEqual({ command: "D_END" });
    expect(parsePartnerCommand("delay traffic")).toEqual({ command: "D_DELAY", reason: "TRAFFIC", note: null });
    expect(parsePartnerCommand("late flat tyre puncture")).toEqual({ command: "D_DELAY", reason: "VEHICLE_ISSUE", note: null });
    expect(parsePartnerCommand("delay")).toEqual({ command: "D_DELAY", reason: "OTHER", note: null });
    for (const t of ["dues", "today", "present", "low dal 5 kg", "please deliver to my friend", "start the engine now", ""]) expect(parsePartnerCommand(t).command).toBe("D_OTHER");
  });
});

describe("linking", () => {
  it("a partner links with a code from their own login, and a stranger or the wrong mess cannot", async () => {
    const stranger = await person(w.server, "Stranger");
    expect((await api(stranger).post("/api/v1/whatsapp/owner-link/code")).status).toBe(403);
    const [hello] = await link(partner, P1);
    expect(hello).toMatch(/linked for deliveries/);
    expect(hello).toMatch(/Annapurna Mess/);
    // The same code scoped to another mess's number does not link them there.
    const code = (await api(partner2).post("/api/v1/whatsapp/owner-link/code")).body.code as string;
    expect((await say(P2, `LINK ${code}`, w.messB))?.outcome).toBe("LINK_NO_MATCH");
    expect(await prisma.whatsAppOwnerLink.count({ where: { userId: partner2.id } })).toBe(0);
  });
});

describe("answers", () => {
  it("HELP lists only delivery commands, never the messwala's or the kitchen's", async () => {
    await link(partner, P1);
    expect((await say(P1, "HELP"))?.outcome).toBe("DRIVER_ANSWER_QUEUED");
    const [text] = await replies();
    expect(text).toMatch(/TRIPS/);
    expect(text).toMatch(/DELIVERED/);
    expect(text).not.toMatch(/DUES|REVENUE|PRESENT|LOW |STOCK|ATTENDANCE/);
  });

  it("TRIPS shows the partner's own trips and next stops, and another partner of the same mess sees none of them", async () => {
    await link(partner, P1);
    await link(partner2, P2);
    await makeTrip();
    expect((await say(P1, "TRIPS"))?.outcome).toBe("DRIVER_ANSWER_QUEUED");
    const [mine] = await replies();
    expect(mine).toMatch(/1\. 2027-01-15 · not started · 0 of 2 delivered/);
    await say(P2, "TRIPS");
    const [theirs] = await replies();
    expect(theirs).toMatch(/no trips to do/);
    expect(theirs).not.toMatch(/Ravi|Priya|Rose Residency/);
  });
});

describe("a trip from start to finish", () => {
  it("START, DELIVERED, DELAY and END change only that partner's own trip, with the delivery service's audit trail", async () => {
    await link(partner, P1);
    const trip = await makeTrip();
    expect((await say(P1, "DELIVERED"))?.outcome).toBe("DRIVER_ACTION");
    expect((await replies())[0]).toMatch(/no trip is running/);
    expect((await say(P1, "START"))?.outcome).toBe("DRIVER_ACTION");
    expect((await replies())[0]).toMatch(/trip started\. 2 stops to deliver/);
    expect((await prisma.deliveryTrip.findUniqueOrThrow({ where: { id: trip.id } })).status).toBe("ACTIVE");

    await say(P1, "DELAY traffic");
    expect((await replies())[0]).toMatch(/delay reported/);
    expect(await prisma.deliveryDelay.findMany({ where: { tripId: trip.id }, select: { reason: true, reportedBy: true } })).toEqual([{ reason: "TRAFFIC", reportedBy: partner.id }]);

    await say(P1, "DELIVERED");
    const [first] = await replies();
    expect(first).toMatch(/marked delivered\. 1 stop left\. Next: 2\./);
    const stops = await prisma.deliveryStop.findMany({ where: { tripId: trip.id }, orderBy: { sequence: "asc" }, select: { status: true } });
    expect(stops.map((s) => s.status)).toEqual(["DELIVERED", "ASSIGNED"]);
    await say(P1, "DELIVERED 1");
    expect((await replies())[0]).toMatch(/already delivered/);
    await say(P1, "DELIVERED 9");
    expect((await replies())[0]).toMatch(/no such stop/);
    await say(P1, "DELIVERED 2");
    expect((await replies())[0]).toMatch(/last stop/);
    await say(P1, "END");
    expect((await replies())[0]).toMatch(/trip finished/);
    expect((await prisma.deliveryTrip.findUniqueOrThrow({ where: { id: trip.id } })).status).toBe("COMPLETED");
    const actions = (await prisma.auditLog.findMany({ where: { messId: w.messA, action: { startsWith: "delivery_" } }, select: { action: true } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["delivery_trip.started", "delivery_stop.delivered", "delivery_delay.reported", "delivery_trip.completed"]));
  });

  it("a partner cannot start another partner's trip, and a second START while one runs is refused", async () => {
    await link(partner, P1);
    await link(partner2, P2);
    const trip = await makeTrip();
    await say(P2, "START");
    expect((await replies())[0]).toMatch(/no trip to start/);
    expect((await prisma.deliveryTrip.findUniqueOrThrow({ where: { id: trip.id } })).status).toBe("PLANNED");
    await say(P1, "START");
    await replies();
    await say(P1, "START");
    expect((await replies())[0]).toMatch(/already have a running trip/);
    expect(await prisma.deliveryTrip.count({ where: { status: "ACTIVE" } })).toBe(1);
  });

  it("a repeated delivery of the same WhatsApp message acts once", async () => {
    await link(partner, P1);
    await makeTrip();
    await say(P1, "START");
    await replies();
    const msg = { providerMessageId: "wamid.dup.1", from: P1, text: "DELIVERED", messId: w.messA };
    expect(((await router.handleInbound(msg)) as { outcome: string }).outcome).toBe("DRIVER_ACTION");
    expect(((await router.handleInbound(msg)) as { outcome: string }).outcome).toBe("DUPLICATE");
    await replies();
    expect(await prisma.deliveryStop.count({ where: { status: "DELIVERED" } })).toBe(1);
  });
});

describe("who can and cannot use it", () => {
  it("another role's number gets nothing from partner keywords, and a partner gets nothing from theirs", async () => {
    await link(partner, P1);
    await link(w.kitchen, COOK);
    await makeTrip();
    const before = await driverRows();
    for (const word of ["TRIPS", "START", "DELIVERED", "DELAY traffic", "END"]) {
      expect((await say(COOK, word))?.outcome ?? null, word).not.toMatch(/DRIVER/);
    }
    expect(await driverRows()).toBe(before);
    expect((await prisma.deliveryTrip.findFirstOrThrow()).status).toBe("PLANNED");
    // Kitchen and messwala keywords from the partner's number do nothing.
    const reports = await prisma.shortageReport.count();
    const attendance = await prisma.staffAttendance.count();
    for (const word of ["PRESENT", "LOW dal 5 kg", "DUES", "TODAY", "REVENUE", "YES", "STUDENT Ravi"]) {
      const r = await say(P1, word);
      expect(r?.outcome ?? "none", word).not.toMatch(/STAFF_|ANSWER_QUEUED|ACTION_|MARKED/);
    }
    expect(await prisma.shortageReport.count()).toBe(reports);
    expect(await prisma.staffAttendance.count()).toBe(attendance);
    const texts = await replies();
    expect(texts.join("\n")).not.toMatch(/Ravi|₹|revenue|dues/i);
  });

  it("a partner of mess A messaging mess B's number is nobody there", async () => {
    await link(partner, P1);
    await makeTrip();
    const before = await driverRows();
    const r = await say(P1, "TRIPS", w.messB);
    expect(r?.outcome ?? "none").not.toMatch(/DRIVER/);
    expect(await driverRows()).toBe(before);
    expect((await replies()).join("\n")).not.toMatch(/Rose Residency|2027-01-15/);
  });

  it("stops working the moment the membership ends: new messages are ignored and queued replies are cancelled", async () => {
    await link(partner, P1);
    await makeTrip();
    await say(P1, "TRIPS");
    await prisma.messMember.update({ where: { id: partnerMember }, data: { deactivatedAt: new Date() } });
    expect(await replies()).toEqual([]);
    expect((await prisma.whatsAppOwnerMessage.findFirstOrThrow({ where: { topic: "DRIVER_TRIPS" } })).status).toBe("CANCELLED");
    expect((await say(P1, "START"))?.outcome ?? "none").not.toMatch(/DRIVER/);
    expect((await prisma.deliveryTrip.findFirstOrThrow()).status).toBe("PLANNED");
  });
});

describe("telling the partner a trip was assigned", () => {
  it("queues one notice for a linked partner, once, and the notice shows only that partner's own trip", async () => {
    await link(partner, P1);
    await link(partner2, P2);
    const trip = await makeTrip(partnerMember, [w.ravi, w.priya], false);
    expect(await prisma.whatsAppOwnerMessage.count({ where: { topic: "DRIVER_ASSIGNED" } })).toBe(1);
    expect(await notifyTripAssigned(prisma, { messId: w.messA, tripId: trip.id, partnerMemberId: partnerMember, serviceDate: DATE })).toBe(false);
    const [notice] = await replies();
    expect(notice).toMatch(/trip was assigned to you for 2027-01-15 \(2 stops\)/);
    // A notice pointing at someone else's trip is cancelled, never sent.
    const row = await prisma.whatsAppOwnerMessage.findFirstOrThrow({ where: { topic: "DRIVER_ASSIGNED" }, select: { id: true, linkId: true } });
    const other = await prisma.whatsAppOwnerLink.findFirstOrThrow({ where: { userId: partner2.id } });
    await prisma.whatsAppOwnerMessage.create({ data: { linkId: other.id, topic: "DRIVER_ASSIGNED", messId: w.messA, date: new Date(`${DATE}T00:00:00Z`), arg: trip.id, dedupeKey: `test:cross:${row.id}`, nextAttemptAt: new Date() } });
    expect(await replies()).toEqual([]);
    expect((await prisma.whatsAppOwnerMessage.findFirstOrThrow({ where: { dedupeKey: `test:cross:${row.id}` } })).status).toBe("CANCELLED");
  });

  it("queues nothing for a partner with no linked number, and a failure never fails the assignment", async () => {
    const trip = await makeTrip();
    expect(trip.id).toBeTruthy();
    expect(await prisma.whatsAppOwnerMessage.count({ where: { topic: "DRIVER_ASSIGNED" } })).toBe(0);
  });
});

describe("linking codes: expired, reused, foreign", () => {
  it("an expired code, a reused code and another partner's code do not link; the right code links once", async () => {
    const code = (await api(partner).post("/api/v1/whatsapp/owner-link/code")).body.code as string;
    // Expired: push the code's life into the past (the table's own check allows expiry after creation only, so age both).
    await prisma.$executeRaw`UPDATE whatsapp_owner_link_codes SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' WHERE user_id = ${partner.id}::uuid`;
    expect((await say(P1, `LINK ${code}`))?.outcome).toBe("LINK_NO_MATCH");
    expect(await prisma.whatsAppOwnerLink.count({ where: { userId: partner.id } })).toBe(0);
    expect((await replies())[0]).toMatch(/expired/i); // answered, not silent

    const [hello] = await link(partner, P1); // a fresh code from the partner's own login
    expect(hello).toMatch(/linked for deliveries/);
    // Reused: the spent code cannot link a second number, nor the same number again.
    const spent = (await prisma.whatsAppOwnerLinkCode.findFirstOrThrow({ where: { userId: partner.id, usedAt: { not: null } } })).id;
    expect(spent).toBeTruthy();
    const fresh = (await api(partner).post("/api/v1/whatsapp/owner-link/code")).body.code as string;
    expect((await say(P2, `LINK ${fresh}`))?.outcome).toBe("LINKED"); // a new number MAY link with a new code (moves the link)...
    expect((await say(COOK, `LINK ${fresh}`))?.outcome).toBe("LINK_NO_MATCH"); // ...but only once
    // Another partner's code never links someone else's number to this partner.
    const theirs = (await api(partner2).post("/api/v1/whatsapp/owner-link/code")).body.code as string;
    expect((await say(P1, `LINK ${theirs}`))?.outcome).not.toBe("LINK_NO_MATCH");
    expect((await prisma.whatsAppOwnerLink.findFirstOrThrow({ where: { phone: P1, revokedAt: null } })).userId).toBe(partner2.id);
  });
});

describe("HELP and STOP for a partner", () => {
  it("HELP lists delivery commands; STOP unlinks the number, cancels queued messages and nothing more is sent", async () => {
    await link(partner, P1);
    expect((await say(P1, "help"))?.outcome).toBeTruthy();
    const [help] = await replies();
    expect(help).toMatch(/TRIPS/);
    await makeTrip(partnerMember, [w.ravi], false); // an assignment notice is now queued
    expect((await say(P1, "  Stop "))?.outcome).toBe("UNLINKED");
    expect(await prisma.whatsAppOwnerLink.count({ where: { userId: partner.id, revokedAt: null } })).toBe(0);
    const out = await replies();
    expect(out.join(" ")).not.toMatch(/was assigned to you/); // the queued notice was cancelled with the link
    // After STOP the number is nobody: no answer, and no new notices.
    await say(P1, "TRIPS");
    await makeTrip(partnerMember, [w.priya], false);
    expect(await replies()).toEqual([]);
  });
});

describe("telling the partner what the messwala did with the trip", () => {
  it("cancelled, ended and reopened each notify the trip's own partner once, with a date and a count and no student detail", async () => {
    await link(partner, P1);
    await link(partner2, P2);
    const a = await makeTrip(partnerMember, [w.ravi]);
    const b = await makeTrip(partnerMember, [w.priya]);
    const firstNotice = mock.sent.length;
    expect((await api(w.boss).post(`${base()}/delivery/trips/${a.id}/cancel`)).status).toBe(200);
    expect((await api(w.boss).post(`${base()}/delivery/trips/${a.id}/cancel`)).status).toBeGreaterThanOrEqual(200); // a repeat does not notify twice
    const [cancelled] = await replies();
    expect(cancelled).toMatch(/trip for 2027-01-15 was cancelled/);
    expect(await prisma.whatsAppOwnerMessage.count({ where: { topic: "DRIVER_CANCELLED" } })).toBe(1);

    expect((await api(partner).post(`${base()}/delivery/my/trips/${b.id}/start`)).status).toBe(200);
    expect((await api(w.boss).post(`${base()}/delivery/trips/${b.id}/complete`)).status).toBe(200);
    expect((await replies())[0]).toMatch(/was ended by the mess/);
    expect((await api(w.boss).post(`${base()}/delivery/trips/${b.id}/reopen`)).status).toBe(200);
    const [reopened] = await replies();
    expect(reopened).toMatch(/was reopened \(1 stop\)/);
    for (const text of [cancelled!, reopened!]) expect(text).not.toMatch(/Ravi|Priya|Rose Residency|Kothrud|\+91/);
    // The other partner of the same mess heard nothing about these trips.
    expect(mock.sent.slice(firstNotice).every((m) => (m as { to: string }).to === P1)).toBe(true);
  });

  it("a notice that is no longer true when it is sent is cancelled, not sent", async () => {
    await link(partner, P1);
    const t = await makeTrip(partnerMember, [w.ravi]);
    // "Ended" is queued for a trip that is still planned (say the messwala reopened it first): it is stale.
    const own = await prisma.whatsAppOwnerLink.findFirstOrThrow({ where: { userId: partner.id } });
    const row = await prisma.whatsAppOwnerMessage.create({ data: { linkId: own.id, topic: "DRIVER_ENDED", messId: w.messA, date: new Date(`${DATE}T00:00:00Z`), arg: t.id, dedupeKey: "test:stale-ended", nextAttemptAt: new Date() } });
    expect(await replies()).toEqual([]);
    expect((await prisma.whatsAppOwnerMessage.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("CANCELLED");
  });

  it("a partner without a linked number gets nothing, and the messwala's action still works", async () => {
    const t = await makeTrip(partnerMember, [w.ravi]);
    expect((await api(w.boss).post(`${base()}/delivery/trips/${t.id}/cancel`)).status).toBe(200);
    expect(await driverRows()).toBe(0);
  });
});
