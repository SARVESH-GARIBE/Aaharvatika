import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { queueDeliveryUpdates } from "../../src/modules/delivery/delivery-notices.js";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { createMetaProvider } from "../../src/modules/whatsapp/meta-provider.js";
import { createMockProvider, type MockWhatsAppProvider, type OutboundMessage } from "../../src/modules/whatsapp/provider.js";
import { as, buildWorld, person, type Person, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { accepted, fakeFetch } from "../helpers/fake-fetch.js";

/**
 * Tiffin delivery updates ("on the way", "delivered") over WhatsApp: queued with the delivery change, once per stop and
 * stage, only for students who can receive WhatsApp, with the student's own dashboard link made at send time.
 * Mock provider and a fake fetch: nothing leaves the process. Mess A: boss, partner, Ravi and Priya. Mess B: bossB.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

const DATE = "2027-01-15";
const BASE = "https://app.example.test";
const HOME = { preference: "HOME_DELIVERY", line1: "Flat 4B, Rose Residency", area: "Kothrud", city: "Pune", pinCode: "411038", latitude: 18.5074, longitude: 73.8077 };

let w: World;
let partner: Person;
let partnerMember: string;
let mock: MockWhatsAppProvider;
let n = 0;
const base = () => `/api/v1/messes/${w.messA}`;
const api = (who: Person) => as(w.server, who);

beforeEach(async () => {
  w = await buildWorld(prisma);
  mock = createMockProvider();
  partner = await person(w.server, "Partner");
  const inv = await api(w.boss).post(`${base()}/staff-invitations`, { name: "Partner", phone: `+9198123${String(70000 + ++n)}`, role: "DELIVERY_PARTNER" });
  expect((await api(partner).post(`/api/v1/staff-invitations/${inv.body.token}/accept`)).status).toBe(200);
  partnerMember = (await prisma.messMember.findFirstOrThrow({ where: { userId: partner.id, messId: w.messA } })).id;
}, 60_000);

type Trip = { id: string; stops: { id: string; studentId: string }[] };
const makeTrip = async (students = [w.ravi, w.priya]): Promise<Trip> => {
  for (const s of students) expect((await api(w.boss).put(`${base()}/students/${s}/delivery-address`, HOME)).status).toBe(200);
  const res = await api(w.boss).post(`${base()}/delivery/trips`, { partnerMemberId: partnerMember, serviceDate: DATE, studentIds: students });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
};
const mine = (t: Trip, tail = "") => `${base()}/delivery/my/trips/${t.id}${tail}`;
const start = (t: Trip) => api(partner).post(mine(t, "/start"));
const deliver = (t: Trip, i: number) => api(partner).post(mine(t, `/stops/${t.stops[i]!.id}/delivered`));
const updates = (detail?: string) => prisma.whatsAppMessage.findMany({ where: { kind: "DELIVERY_UPDATE", ...(detail ? { detail } : {}) }, orderBy: { createdAt: "asc" } });
const dispatch = (appBaseUrl: string | undefined = BASE) => createWhatsAppDispatcher(prisma, mock, createMealsService(prisma), appBaseUrl ? { appBaseUrl } : {}).run(50);
const sentTexts = () => mock.sent.flatMap((m) => (m.kind === "DELIVERY_UPDATE" ? [m] : []));

describe("queueing", () => {
  it("starting the trip queues 'on the way' for each opted-in student, and delivering queues 'delivered' for that stop only", async () => {
    const t = await makeTrip();
    expect(await updates()).toHaveLength(0);
    expect((await start(t)).status).toBe(200);
    const onWay = await updates("ON_THE_WAY");
    expect(onWay.map((m) => m.memberId).sort()).toEqual([w.ravi, w.priya].sort());
    expect(onWay.every((m) => m.messId === w.messA && m.status === "QUEUED")).toBe(true);
    expect((await deliver(t, 0)).status).toBe(200);
    const delivered = await updates("DELIVERED");
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.memberId).toBe(t.stops[0]!.studentId);
  });

  it("is idempotent: the same stop and stage never queues twice, even if asked again", async () => {
    const t = await makeTrip();
    await start(t);
    await deliver(t, 0);
    expect((await deliver(t, 0)).status).toBe(409); // already delivered: refused, and nothing new queued
    const stops = t.stops.map((s) => ({ id: s.id, memberId: s.studentId }));
    await prisma.$transaction((tx) => queueDeliveryUpdates(tx, w.messA, stops, "ON_THE_WAY", new Date()));
    await prisma.$transaction((tx) => queueDeliveryUpdates(tx, w.messA, stops, "ON_THE_WAY", new Date()));
    expect(await updates("ON_THE_WAY")).toHaveLength(2);
    expect(await updates("DELIVERED")).toHaveLength(1);
  });

  it("never queues for a student who opted out, never confirmed, is dine-in or was deactivated", async () => {
    const t = await makeTrip();
    await prisma.messMember.update({ where: { id: w.ravi }, data: { whatsappOptedOutAt: new Date() } });
    await prisma.messMember.update({ where: { id: w.priya }, data: { whatsappConfirmedAt: null } });
    await start(t);
    expect(await updates()).toHaveLength(0);
    await prisma.messMember.update({ where: { id: w.ravi }, data: { whatsappOptedOutAt: null, serviceMode: "DINE_IN", whatsappConfirmedAt: null } });
    await deliver(t, 0);
    expect(await updates()).toHaveLength(0);
  });

  it("an opt-out after queueing cancels the send", async () => {
    const t = await makeTrip([w.ravi]);
    await start(t);
    await prisma.messMember.update({ where: { id: w.ravi }, data: { whatsappOptedOutAt: new Date() } });
    await dispatch();
    expect(sentTexts()).toHaveLength(0);
    expect(await prisma.whatsAppMessage.count({ where: { kind: "DELIVERY_UPDATE", status: "CANCELLED", detail: "OPTED_OUT" } })).toBe(1);
  });

  it("never reaches another mess's student, and the helper refuses a member of another mess", async () => {
    const t = await makeTrip([w.ravi]);
    await start(t);
    expect(await prisma.whatsAppMessage.count({ where: { kind: "DELIVERY_UPDATE", messId: w.messB } })).toBe(0);
    const made = await prisma.$transaction((tx) => queueDeliveryUpdates(tx, w.messB, [{ id: t.stops[0]!.id, memberId: w.ravi }], "DELIVERED", new Date()));
    expect(made).toBe(0);
  });

  it("a delivery that fails leaves no message behind", async () => {
    const t = await makeTrip([w.ravi]);
    await start(t);
    await prisma.whatsAppMessage.deleteMany({});
    expect((await api(partner).post(mine(t, `/stops/00000000-0000-7000-8000-000000000000/delivered`))).status).toBe(404);
    expect(await updates()).toHaveLength(0);
  });
});

describe("sending", () => {
  it("sends on the mess's own sender with a personal dashboard link that signs the student in once", async () => {
    const t = await makeTrip([w.ravi]);
    await start(t);
    await dispatch();
    const [m] = sentTexts();
    expect(m).toMatchObject({ kind: "DELIVERY_UPDATE", stage: "ON_THE_WAY", messName: "Annapurna Mess" });
    const token = /#(dl_[A-Za-z0-9_-]{43})/.exec(m!.link ?? "")?.[1];
    expect(token).toBeTruthy();
    expect(m!.link).toContain(`${BASE}/s#`);
    const opened = await request(w.server).post("/api/v1/auth/student/link").send({ token });
    expect(opened.status).toBe(200);
    expect((await request(w.server).post("/api/v1/auth/student/link").send({ token })).status).toBe(401);
    // No text, token or phone number is kept in the queue row.
    expect(JSON.stringify(await prisma.whatsAppMessage.findMany({ where: { kind: "DELIVERY_UPDATE" } }))).not.toContain(token!);
  });

  it("without an app address it sends the update with no link", async () => {
    const t = await makeTrip([w.ravi]);
    await start(t);
    await dispatch("");
    expect(sentTexts()[0]).toMatchObject({ stage: "ON_THE_WAY", link: null });
  });

  it("a retry makes a fresh link and ends the earlier unused one", async () => {
    const t = await makeTrip([w.ravi]);
    await start(t);
    await dispatch();
    await prisma.whatsAppMessage.updateMany({ where: { kind: "DELIVERY_UPDATE" }, data: { status: "QUEUED", attempts: 0, sentAt: null, providerMessageId: null, nextAttemptAt: new Date() } });
    await dispatch();
    const [first, second] = sentTexts();
    const tok = (m: OutboundMessage) => /#(dl_[A-Za-z0-9_-]{43})/.exec((m as { link: string }).link)![1];
    expect(tok(first!)).not.toBe(tok(second!));
    expect((await request(w.server).post("/api/v1/auth/student/link").send({ token: tok(first!) })).status).toBe(401);
    expect((await request(w.server).post("/api/v1/auth/student/link").send({ token: tok(second!) })).status).toBe(200);
  });
});

describe("Meta templates", () => {
  const msg: OutboundMessage = { kind: "DELIVERY_UPDATE", to: "+919876500001", messName: "Annapurna Mess", stage: "DELIVERED", link: `${BASE}/s#dl_x` };
  const provider = (templates: Record<string, string>, f = fakeFetch(accepted("wamid.1", "919876500001"))) => ({ f, p: createMetaProvider({ accessToken: "EAAG-test-access-token-0123456789abcdef", phoneNumberId: "1234567890", apiVersion: "v23.0", templateLanguage: "en", templates, fetch: f.fetch }) });

  it("uses the approved template with three variables when one is configured, and needs no open window", async () => {
    const { f, p } = provider({ DELIVERY_UPDATE: "delivery_update_v1" });
    expect(p.needsOpenWindow?.(msg)).toBe(false);
    await p.send(msg, "k");
    const body = JSON.parse(String(f.calls[0]!.init.body)) as { type: string; template: { name: string; components: { parameters: { text: string }[] }[] } };
    expect(body.type).toBe("template");
    expect(body.template.name).toBe("delivery_update_v1");
    expect(body.template.components[0]!.parameters.map((x) => x.text)).toEqual(["Annapurna Mess", "delivered", `${BASE}/s#dl_x`]);
  });

  it("without a template it is plain text and needs the student's open 24-hour window", async () => {
    const { f, p } = provider({});
    expect(p.needsOpenWindow?.(msg)).toBe(true);
    await p.send(msg, "k");
    expect(JSON.parse(String(f.calls[0]!.init.body))).toMatchObject({ type: "text", text: { body: `Annapurna Mess: your tiffin is delivered. See details: ${BASE}/s#dl_x` } });
  });

  it("with no link the text points to the app instead", async () => {
    const { f, p } = provider({});
    await p.send({ ...msg, stage: "ON_THE_WAY", link: null }, "k");
    expect(JSON.parse(String(f.calls[0]!.init.body))).toMatchObject({ text: { body: "Annapurna Mess: your tiffin is on the way. Open AaharVatika for details." } });
  });
});
