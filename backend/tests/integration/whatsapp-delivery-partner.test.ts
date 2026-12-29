import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createInboundRouter } from "../../src/modules/whatsapp/inbound-router.js";
import { createOwnerDispatcher } from "../../src/modules/whatsapp/owner-dispatcher.js";
import { createOwnerService } from "../../src/modules/whatsapp/owner.service.js";
import { createMockProvider, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { as, buildWorld, person, type Person, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * Delivery partners use the Android app and never WhatsApp. This replaces the old WhatsApp driver assistant: a partner
 * cannot link a number or send a command, no WhatsApp message is queued when a trip is assigned, and the assignment (and a
 * cancellation) reaches the partner as an in-app notification that only that partner can read.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const P1 = "+919876500401";
const DATE = "2027-01-15";
const HOME = { preference: "HOME_DELIVERY", line1: "Flat 4B, Rose Residency", area: "Kothrud", landmark: "Near the temple", city: "Pune", pinCode: "411038", latitude: 18.5074, longitude: 73.8077, instructions: null };
let w: World;
let mock: MockWhatsAppProvider;
let partner: Person;
let partner2: Person;
let partnerMember: string;
let seq = 0;
let n = 0;
const base = (messId = w.messA) => `/api/v1/messes/${messId}`;
const api = (who: Person) => as(w.server, who);
const router = createInboundRouter(createOwnerService(prisma, { deliveryEnabled: true }), createWhatsAppService(prisma, { deliveryEnabled: true }));
const say = (from: string, text: string) => router.handleInbound({ providerMessageId: `wamid.d.${++seq}`, from, text, messId: w.messA }) as Promise<{ outcome: string } | null>;

async function join(boss: Person, who: Person): Promise<string> {
  const inv = await api(boss).post(`${base()}/staff-invitations`, { name: who.email, phone: `+9198123${String(60000 + ++n)}`, role: "DELIVERY_PARTNER" });
  expect(inv.status, JSON.stringify(inv.body)).toBe(201);
  expect((await api(who).post(`/api/v1/staff-invitations/${inv.body.token}/accept`)).status).toBe(200);
  return (await prisma.messMember.findFirstOrThrow({ where: { userId: who.id, messId: w.messA } })).id;
}
async function makeTrip(partnerId = partnerMember) {
  for (const s of [w.ravi, w.priya]) expect((await api(w.boss).put(`${base()}/students/${s}/delivery-address`, HOME)).status).toBe(200);
  const res = await api(w.boss).post(`${base()}/delivery/trips`, { partnerMemberId: partnerId, serviceDate: DATE, studentIds: [w.ravi, w.priya] });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string };
}

beforeEach(async () => {
  w = await buildWorld(prisma, { whatsappConnected: true });
  mock = createMockProvider();
  partner = await person(w.server, "Partner");
  partner2 = await person(w.server, "PartnerTwo");
  partnerMember = await join(w.boss, partner);
  await join(w.boss, partner2);
}, 60_000);

describe("delivery partners and WhatsApp", () => {
  it("a partner cannot link a WhatsApp number or use any WhatsApp command, and nothing is queued for them", async () => {
    const code = (await api(partner).post("/api/v1/whatsapp/owner-link/code")).body;
    const outcome = code.code ? (await say(P1, `LINK ${code.code}`))?.outcome : "NO_CODE";
    expect(outcome).not.toBe("LINKED");
    expect(await prisma.whatsAppOwnerLink.count({ where: { userId: partner.id } })).toBe(0);
    for (const text of ["TRIPS", "START", "HELP", "END"]) await say(P1, text);
    await createOwnerDispatcher(prisma, mock).run();
    expect(mock.sent).toEqual([]);
    expect(await prisma.whatsAppOwnerMessage.count({ where: { topic: { startsWith: "DRIVER_" } } })).toBe(0);
  });

  it("assigning a trip sends no WhatsApp message at all", async () => {
    await makeTrip();
    expect(await prisma.whatsAppOwnerMessage.count()).toBe(0);
    expect(await prisma.whatsAppMessage.count({ where: { memberId: partnerMember } })).toBe(0);
  });
});

describe("in-app notifications for the partner", () => {
  const inbox = (who: Person) => api(who).get(`${base()}/delivery/my/notifications`);

  it("an assignment and a cancellation reach only that partner, with their own read state", async () => {
    const trip = await makeTrip();
    const mine = await inbox(partner);
    expect(mine.status).toBe(200);
    expect(mine.body.items).toEqual([expect.objectContaining({ kind: "trip_assigned", title: "New delivery assigned", body: "2 stops on 2027-01-15", link: `/trip/${trip.id}`, read: false, important: true })]);
    expect(mine.body.unread).toBe(1);
    expect(mine.headers["cache-control"]).toContain("no-store");
    expect((await inbox(partner2)).body).toMatchObject({ items: [], unread: 0 }); // another partner of the same mess
    expect((await api(w.boss).get(`${base()}/notifications`)).body.items.some((x: { kind: string }) => x.kind.startsWith("trip_"))).toBe(false); // not the messwala's inbox

    expect((await api(partner).post(`${base()}/delivery/my/notifications/read`, { all: true })).body).toEqual({ unread: 0 });
    expect((await api(w.boss).post(`${base()}/delivery/trips/${trip.id}/cancel`, {})).status).toBe(200);
    const after = await inbox(partner);
    expect(after.body.items.map((x: { kind: string }) => x.kind)).toEqual(["trip_cancelled", "trip_assigned"]);
    expect(after.body.unread).toBe(1);
    expect((await inbox(partner2)).body.items).toEqual([]);
  });

  it("is closed to the messwala, kitchen staff, students, another mess and strangers", async () => {
    await makeTrip();
    expect((await inbox(w.boss)).status).toBe(403);
    expect((await inbox(w.kitchen)).status).toBe(403);
    expect((await api(w.bossB).get(`${base()}/delivery/my/notifications`)).status).toBe(404);
    expect((await api(partner).get(`${base(w.messB)}/delivery/my/notifications`)).status).toBe(404);
    expect((await api(await person(w.server, "Nobody")).get(`${base()}/delivery/my/notifications`)).status).toBeGreaterThanOrEqual(403);
  });
});
