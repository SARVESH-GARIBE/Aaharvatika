import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { as, buildWorld, person, type Person, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * GPS live delivery: the four-role access matrix, tenant isolation, assignment ownership, address rules and the
 * trip/GPS lifecycle, against the real test database. World: mess A (boss, kitchen, students Ravi and Priya) and mess B.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

let w: World;
let partner: Person;
let partner2: Person;
let n = 0;
const DATE = "2027-01-15";
const HOME = { preference: "HOME_DELIVERY", line1: "Flat 4B, Rose Residency", area: "Kothrud", landmark: "Near the temple", city: "Pune", pinCode: "411038", latitude: 18.5074, longitude: 73.8077, instructions: "Call at the gate" };
const base = (messId = w.messA) => `/api/v1/messes/${messId}`;
const api = (who: Person) => as(w.server, who);

async function join(messId: string, boss: Person, who: Person, role: "DELIVERY_PARTNER" | "KITCHEN_STAFF" = "DELIVERY_PARTNER"): Promise<string> {
  const inv = await api(boss).post(`${base(messId)}/staff-invitations`, { name: who.email, phone: `+9198123${String(50000 + ++n)}`, role });
  expect(inv.status, JSON.stringify(inv.body)).toBe(201);
  const acc = await api(who).post(`/api/v1/staff-invitations/${inv.body.token}/accept`);
  expect(acc.status, JSON.stringify(acc.body)).toBe(200);
  expect(acc.body).toMatchObject({ messId, role });
  return (await prisma.messMember.findFirstOrThrow({ where: { userId: who.id, messId } })).id;
}
let partnerMember: string;
let partner2Member: string;

beforeEach(async () => {
  w = await buildWorld(prisma);
  partner = await person(w.server, "Partner");
  partner2 = await person(w.server, "PartnerTwo");
  partnerMember = await join(w.messA, w.boss, partner);
  partner2Member = await join(w.messA, w.boss, partner2);
}, 60_000);

const setHome = (studentId: string, body: object = HOME, who: Person = w.boss, messId = w.messA) => api(who).put(`${base(messId)}/students/${studentId}/delivery-address`, body);
const makeTrip = async (students = [w.ravi, w.priya], partnerId = partnerMember) => {
  for (const s of students) expect((await setHome(s)).status).toBe(200);
  const res = await api(w.boss).post(`${base()}/delivery/trips`, { partnerMemberId: partnerId, serviceDate: DATE, studentIds: students });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; stops: { id: string; studentId: string; sequence: number }[] };
};
const mine = (who: Person, tripId: string, tail = "") => `${base()}/delivery/my/trips/${tripId}${tail}`;
const fix = (seq: number, extra: object = {}) => ({ clientSeq: seq, latitude: 18.51 + seq / 1000, longitude: 73.81, accuracyM: 12, speedMps: 6, recordedAt: new Date().toISOString(), ...extra });
const start = async (tripId: string, who = partner) => api(who).post(mine(who, tripId, "/start"));

describe("four-role access matrix", () => {
  it("each role reaches only its own delivery routes", async () => {
    const trip = await makeTrip();
    const manage = [`${base()}/delivery/trips`, `${base()}/delivery/partners`, `${base()}/delivery/trips/${trip.id}`];
    const run = [`${base()}/delivery/my/trips`, mine(partner, trip.id)];
    // MESSWALA: manage yes, partner routes no (delivery:run is not theirs)
    for (const u of manage) expect((await api(w.boss).get(u)).status, u).toBe(200);
    for (const u of run) expect((await api(w.boss).get(u)).status, u).toBe(403);
    // DELIVERY_PARTNER: partner routes yes, manage/students/billing/expenses/inventory no
    for (const u of run) expect((await api(partner).get(u)).status, u).toBe(200);
    for (const u of [...manage, `${base()}/students`, `${base()}/members`, `${base()}/billing/plans`, `${base()}/expenses`, `${base()}/inventory/items`, `${base()}/staff-invitations`, `${base()}/students/${w.ravi}/delivery-address`]) {
      expect((await api(partner).get(u)).status, u).toBe(403);
    }
    // KITCHEN_STAFF: neither
    for (const u of [...manage, ...run]) expect((await api(w.kitchen).get(u)).status, u).toBe(403);
  });

  it("a delivery partner cannot create trips, set addresses or invite anyone", async () => {
    expect((await api(partner).post(`${base()}/delivery/trips`, { partnerMemberId: partnerMember, serviceDate: DATE, studentIds: [w.ravi] })).status).toBe(403);
    expect((await setHome(w.ravi, HOME, partner)).status).toBe(403);
    expect((await api(partner).post(`${base()}/staff-invitations`, { name: "X", phone: "+919812300000" })).status).toBe(403);
  });

  it("kitchen staff cannot invite or add a delivery partner; the messwala can add one directly by email", async () => {
    expect((await api(w.kitchen).post(`${base()}/staff-invitations`, { name: "X", phone: "+919812300001", role: "DELIVERY_PARTNER" })).status).toBe(403);
    const stranger = await person(w.server, "Stranger");
    expect((await api(w.kitchen).post(`${base()}/members`, { email: stranger.email, role: "DELIVERY_PARTNER" })).status).toBe(403);
    expect((await api(partner).post(`${base()}/members`, { email: stranger.email, role: "DELIVERY_PARTNER" })).status).toBe(403);
    const res = await api(w.boss).post(`${base()}/members`, { email: stranger.email, role: "DELIVERY_PARTNER" });
    expect(res.status).toBe(201);
    expect(res.body.role).toBe("DELIVERY_PARTNER");
  });

  it("is unauthenticated-safe", async () => {
    const { default: request } = await import("supertest");
    expect((await request(w.server).get(`${base()}/delivery/my/trips`)).status).toBe(401);
    expect((await request(w.server).get(`${base()}/delivery/trips`)).status).toBe(401);
  });
});

describe("delivery partner membership", () => {
  it("is a real membership: one account can partner in several messes, and a kitchen account can too", async () => {
    const m2 = await join(w.messB, w.bossB, partner);
    expect(m2).not.toBe(partnerMember);
    const roles = await prisma.messMember.findMany({ where: { userId: partner.id }, select: { role: true } });
    expect(roles.map((r) => r.role)).toEqual(["DELIVERY_PARTNER", "DELIVERY_PARTNER"]);
    const kitchenJoin = await join(w.messB, w.bossB, w.kitchen, "DELIVERY_PARTNER");
    expect(kitchenJoin).toBeTruthy();
  });

  it("the invitation role is stored, shown in the list, and the partner is listed for the messwala", async () => {
    const { items } = (await api(w.boss).get(`${base()}/delivery/partners`)).body as { items: { memberId: string; active: boolean }[] };
    expect(items.map((i) => i.memberId).sort()).toEqual([partnerMember, partner2Member].sort());
    expect(JSON.stringify(items)).not.toMatch(/passwordHash|phone/);
  });

  it("login memberships include the partner role, so the dedicated interface can find it", async () => {
    const me = await api(partner).get("/api/v1/auth/me");
    expect(me.status).toBe(200);
    expect(JSON.stringify(me.body)).toContain("DELIVERY_PARTNER");
  });
});

describe("student delivery address", () => {
  it("HOME_DELIVERY needs line, area, city and PIN; MESS_PICKUP needs nothing", async () => {
    expect((await setHome(w.ravi, { preference: "HOME_DELIVERY", line1: "Room 2" })).status).toBe(400);
    expect((await setHome(w.ravi, { ...HOME, pinCode: "012345" })).status).toBe(400);
    expect((await setHome(w.ravi, { ...HOME, pinCode: "41103" })).status).toBe(400);
    expect((await setHome(w.ravi, { preference: "MESS_PICKUP" })).status).toBe(200);
    const home = await setHome(w.ravi);
    expect(home.status).toBe(200);
    expect(home.body).toMatchObject({ preference: "HOME_DELIVERY", city: "Pune", pinCode: "411038", latitude: 18.5074, saved: true });
  });

  it("validates coordinates: range, and both or neither", async () => {
    expect((await setHome(w.ravi, { ...HOME, latitude: 91 })).status).toBe(400);
    expect((await setHome(w.ravi, { ...HOME, longitude: 181 })).status).toBe(400);
    expect((await setHome(w.ravi, { ...HOME, longitude: null })).status).toBe(400);
    expect((await setHome(w.ravi, { ...HOME, latitude: null, longitude: null })).status).toBe(200);
  });

  it("an unsaved student reads as pickup with nothing filled in, and the address can be updated", async () => {
    const empty = await api(w.boss).get(`${base()}/students/${w.priya}/delivery-address`);
    expect(empty.body).toMatchObject({ saved: false, preference: "MESS_PICKUP", line1: null });
    await setHome(w.priya);
    expect((await setHome(w.priya, { ...HOME, line1: "Flat 9" })).body.line1).toBe("Flat 9");
  });

  it("is private to its mess: another mess's messwala cannot read or write it", async () => {
    await setHome(w.ravi);
    expect((await api(w.bossB).get(`${base()}/students/${w.ravi}/delivery-address`)).status).toBe(404);
    expect((await setHome(w.ravi, HOME, w.bossB)).status).toBe(404);
    expect((await setHome(w.studentB, HOME, w.boss)).status).toBe(404);
    expect((await api(w.boss).get(`${base(w.messB)}/students/${w.studentB}/delivery-address`)).status).toBe(404);
  });

  it("cannot be attached to a non-student membership", async () => {
    expect((await setHome(partnerMember)).status).toBe(404);
    await expect(prisma.studentDeliveryAddress.create({ data: { messId: w.messA, memberId: partnerMember, preference: "MESS_PICKUP" } })).rejects.toThrow();
  });

  it("student registration and enrollment still work with no address", async () => {
    const res = await api(w.boss).post(`${base()}/students`, { name: "Asha Nair", phone: "+919876500077" });
    expect(res.status).toBe(201);
    expect(await prisma.studentDeliveryAddress.count({ where: { memberId: res.body.id } })).toBe(0);
  });
});

describe("trips", () => {
  it("is built from students who chose home delivery, copies their address, and keeps the order", async () => {
    await setHome(w.ravi);
    expect((await api(w.boss).post(`${base()}/delivery/trips`, { partnerMemberId: partnerMember, serviceDate: DATE, studentIds: [w.ravi, w.priya] })).status).toBe(400);
    await setHome(w.priya, { preference: "MESS_PICKUP" });
    expect((await api(w.boss).post(`${base()}/delivery/trips`, { partnerMemberId: partnerMember, serviceDate: DATE, studentIds: [w.priya] })).status).toBe(400);
    const trip = await makeTrip([w.priya, w.ravi]);
    expect(trip.stops.map((s) => [s.studentId, s.sequence])).toEqual([[w.priya, 1], [w.ravi, 2]]);
    // A later address change does not move a delivery already planned.
    await setHome(w.ravi, { ...HOME, line1: "Flat 99" });
    const after = (await api(w.boss).get(`${base()}/delivery/trips/${trip.id}`)).body;
    expect(JSON.stringify(after)).toContain("Flat 4B");
    expect(JSON.stringify(after)).not.toContain("Flat 99");
  });

  it("only the mess's own active partner and students can be put on a trip", async () => {
    await setHome(w.ravi);
    const body = { serviceDate: DATE, studentIds: [w.ravi] };
    expect((await api(w.boss).post(`${base()}/delivery/trips`, { ...body, partnerMemberId: w.kitchenMemberId })).status).toBe(400);
    expect((await api(w.boss).post(`${base()}/delivery/trips`, { ...body, partnerMemberId: w.ravi })).status).toBe(400);
    expect((await api(w.boss).post(`${base()}/delivery/trips`, { partnerMemberId: partnerMember, serviceDate: DATE, studentIds: [w.studentB] })).status).toBe(400);
    expect((await api(w.boss).post(`${base()}/delivery/trips`, { ...body, partnerMemberId: partnerMember, mealTypeId: "01a293bd-540d-77ce-91cf-473a5775baa1" })).status).toBe(400);
  });

  it("another mess's messwala cannot see or change the trip", async () => {
    const trip = await makeTrip();
    expect((await api(w.bossB).get(`${base()}/delivery/trips/${trip.id}`)).status).toBe(404);
    expect((await api(w.bossB).get(`${base()}/delivery/trips`)).status).toBe(404);
    expect((await api(w.bossB).post(`${base(w.messB)}/delivery/trips/${trip.id}/cancel`)).status).toBe(404);
    expect((await api(w.bossB).get(`${base(w.messB)}/delivery/trips/${trip.id}`)).status).toBe(404);
    const list = await api(w.bossB).get(`${base(w.messB)}/delivery/trips`);
    expect(list.body.items).toEqual([]);
  });
});

describe("partner assignment ownership", () => {
  it("a partner sees only their own trips, with no student phone", async () => {
    const trip = await makeTrip();
    const mineList = (await api(partner).get(`${base()}/delivery/my/trips`)).body.items as { id: string; stops: object[] }[];
    expect(mineList.map((t) => t.id)).toEqual([trip.id]);
    expect(JSON.stringify(mineList)).not.toMatch(/phone|\+9198765/);
    expect((await api(partner2).get(`${base()}/delivery/my/trips`)).body.items).toEqual([]);
  });

  it("another partner of the same mess gets 404 on every action for that trip", async () => {
    const trip = await makeTrip();
    const stop = trip.stops[0]!.id;
    expect((await api(partner2).get(mine(partner2, trip.id))).status).toBe(404);
    expect((await start(trip.id, partner2)).status).toBe(404);
    expect((await api(partner2).post(mine(partner2, trip.id, "/locations"), { points: [fix(1)] })).status).toBe(404);
    expect((await api(partner2).post(mine(partner2, trip.id, `/stops/${stop}/delivered`))).status).toBe(404);
    expect((await api(partner2).post(mine(partner2, trip.id, "/delays"), { reason: "TRAFFIC" })).status).toBe(404);
    expect((await api(partner2).post(mine(partner2, trip.id, "/end"))).status).toBe(404);
  });

  it("a partner of another mess cannot reach it, and a partner's stops expose only their own addresses", async () => {
    const trip = await makeTrip();
    const outsider = await person(w.server, "Outsider");
    await join(w.messB, w.bossB, outsider);
    expect((await api(outsider).get(`/api/v1/messes/${w.messB}/delivery/my/trips/${trip.id}`)).status).toBe(404);
    expect((await api(outsider).get(mine(outsider, trip.id))).status).toBe(404);
  });

  it("a deactivated partner loses access at once", async () => {
    const trip = await makeTrip();
    await prisma.messMember.update({ where: { id: partnerMember }, data: { deactivatedAt: new Date() } });
    expect((await api(partner).get(mine(partner, trip.id))).status).toBe(404);
  });
});

describe("GPS and the trip lifecycle", () => {
  it("GPS is refused before the trip starts and after it ends, and a trip with no fix has no location", async () => {
    const trip = await makeTrip();
    const before = await api(partner).post(mine(partner, trip.id, "/locations"), { points: [fix(1)] });
    expect(before.status).toBe(409);
    expect(before.body.error.code).toBe("DELIVERY_STATE");
    expect((await start(trip.id)).status).toBe(200);
    expect((await api(w.boss).get(`${base()}/delivery/trips/${trip.id}`)).body.lastLocation).toBeNull();
    expect((await api(partner).post(mine(partner, trip.id, "/locations"), { points: [fix(1)] })).status).toBe(200);
    expect((await api(partner).post(mine(partner, trip.id, "/end"))).status).toBe(200);
    expect((await api(partner).post(mine(partner, trip.id, "/locations"), { points: [fix(2)] })).status).toBe(409);
    expect(await prisma.deliveryLocationPoint.count({ where: { tripId: trip.id } })).toBe(1);
  });

  it("uploads are idempotent by clientSeq and the newest fix wins, even when a batch arrives late", async () => {
    const trip = await makeTrip();
    await start(trip.id);
    const t0 = Date.now();
    const at = (s: number) => new Date(t0 + s * 1000).toISOString();
    const a = await api(partner).post(mine(partner, trip.id, "/locations"), { points: [fix(1, { recordedAt: at(1) }), fix(2, { recordedAt: at(2), latitude: 18.6 })] });
    expect(a.body).toEqual({ accepted: 2, duplicates: 0 });
    const again = await api(partner).post(mine(partner, trip.id, "/locations"), { points: [fix(2, { recordedAt: at(2) })] });
    expect(again.body).toEqual({ accepted: 0, duplicates: 1 });
    await api(partner).post(mine(partner, trip.id, "/locations"), { points: [fix(0, { recordedAt: at(-1), latitude: 18.0 })] });
    const view = (await api(w.boss).get(`${base()}/delivery/trips/${trip.id}`)).body;
    expect(view.lastLocation).toMatchObject({ latitude: 18.6, stale: false });
    expect(await prisma.deliveryLocationPoint.count({ where: { tripId: trip.id } })).toBe(3);
  });

  it("refuses unusable fixes: bad coordinates, far future, before the trip began, too inaccurate", async () => {
    const trip = await makeTrip();
    await start(trip.id);
    const send = (p: object) => api(partner).post(mine(partner, trip.id, "/locations"), { points: [p] });
    expect((await send(fix(1, { latitude: 120 }))).status).toBe(400);
    expect((await send(fix(1, { longitude: -200 }))).status).toBe(400);
    expect((await send(fix(1, { recordedAt: new Date(Date.now() + 3_600_000).toISOString() }))).status).toBe(400);
    expect((await send(fix(1, { recordedAt: new Date(Date.now() - 3_600_000).toISOString() }))).status).toBe(400);
    expect((await send(fix(1, { accuracyM: 5000 }))).status).toBe(400);
    expect((await api(partner).post(mine(partner, trip.id, "/locations"), { points: [] })).status).toBe(400);
    expect(await prisma.deliveryLocationPoint.count({ where: { tripId: trip.id } })).toBe(0);
  });

  it("marks a stale position as stale instead of live", async () => {
    const trip = await makeTrip();
    await start(trip.id);
    await api(partner).post(mine(partner, trip.id, "/locations"), { points: [fix(1)] });
    await prisma.deliveryTrip.update({ where: { id: trip.id }, data: { lastLocationAt: new Date(Date.now() - 10 * 60_000) } });
    expect((await api(w.boss).get(`${base()}/delivery/trips/${trip.id}`)).body.lastLocation).toMatchObject({ stale: true });
  });

  it("a partner can run only one trip at a time", async () => {
    const t1 = await makeTrip();
    const t2 = (await api(w.boss).post(`${base()}/delivery/trips`, { partnerMemberId: partnerMember, serviceDate: "2027-01-16", studentIds: [w.ravi] })).body;
    expect((await start(t1.id)).status).toBe(200);
    const second = await start(t2.id);
    expect(second.status).toBe(409);
    expect((await start(t1.id)).status).toBe(409);
  });

  it("completes by itself when every stop is confirmed (messwala recovery confirms a stop)", async () => {
    const trip = await makeTrip();
    await start(trip.id);
    const [s1, s2] = trip.stops;
    expect((await api(partner).post(mine(partner, trip.id, `/stops/${s1!.id}/delivered`))).status).toBe(200);
    expect((await api(partner).post(mine(partner, trip.id, `/stops/${s1!.id}/delivered`))).status).toBe(409);
    const c1 = await api(w.boss).post(`${base()}/delivery/trips/${trip.id}/stops/${s1!.id}/confirm`);
    expect(c1.body.status).toBe("ACTIVE");
    const c2 = await api(w.boss).post(`${base()}/delivery/trips/${trip.id}/stops/${s2!.id}/confirm`);
    expect(c2.body).toMatchObject({ status: "COMPLETED", completionReason: "ALL_CONFIRMED" });
    expect(c2.body.stops.map((s: { confirmedBy: string }) => s.confirmedBy)).toEqual(["MESSWALA", "MESSWALA"]);
    expect((await api(w.boss).post(`${base()}/delivery/trips/${trip.id}/stops/${s2!.id}/confirm`)).status).toBe(409);
  });

  it("times out on the server, and the messwala can reopen it within the window; manual completion works too", async () => {
    const trip = await makeTrip();
    await start(trip.id);
    await prisma.deliveryTrip.update({ where: { id: trip.id }, data: { timeoutAt: new Date(Date.now() - 1000) } });
    const view = (await api(w.boss).get(`${base()}/delivery/trips/${trip.id}`)).body;
    expect(view).toMatchObject({ status: "COMPLETED", completionReason: "TIMEOUT" });
    expect((await api(partner).post(mine(partner, trip.id, "/locations"), { points: [fix(1)] })).status).toBe(409);
    const re = await api(w.boss).post(`${base()}/delivery/trips/${trip.id}/reopen`);
    expect(re.body).toMatchObject({ status: "ACTIVE", completionReason: null });
    expect((await api(partner).post(mine(partner, trip.id, "/locations"), { points: [fix(1)] })).status).toBe(200);
    const done = await api(w.boss).post(`${base()}/delivery/trips/${trip.id}/complete`);
    expect(done.body).toMatchObject({ status: "COMPLETED", completionReason: "MANUAL" });
    await prisma.deliveryTrip.update({ where: { id: trip.id }, data: { endedAt: new Date(Date.now() - 13 * 3_600_000) } });
    expect((await api(w.boss).post(`${base()}/delivery/trips/${trip.id}/reopen`)).status).toBe(409);
  });

  it("cancelling stops the trip and its deliveries; GPS is then refused", async () => {
    const trip = await makeTrip();
    await start(trip.id);
    const c = await api(w.boss).post(`${base()}/delivery/trips/${trip.id}/cancel`);
    expect(c.body.status).toBe("CANCELLED");
    expect(c.body.stops.every((s: { status: string }) => s.status === "CANCELLED")).toBe(true);
    expect((await api(partner).post(mine(partner, trip.id, "/locations"), { points: [fix(1)] })).status).toBe(409);
    expect((await api(w.boss).post(`${base()}/delivery/trips/${trip.id}/cancel`)).status).toBe(409);
  });

  it("delay reasons are private to the messwala", async () => {
    const trip = await makeTrip();
    expect((await api(partner).post(mine(partner, trip.id, "/delays"), { reason: "TRAFFIC" })).status).toBe(409);
    await start(trip.id);
    expect((await api(partner).post(mine(partner, trip.id, "/delays"), { reason: "NOT_A_REASON" })).status).toBe(400);
    expect((await api(partner).post(mine(partner, trip.id, "/delays"), { reason: "STUDENT_UNREACHABLE", note: "Phone off", stopId: trip.stops[0]!.id })).status).toBe(201);
    expect((await api(partner).post(mine(partner, trip.id, "/delays"), { reason: "OTHER", stopId: "00000000-0000-7000-8000-000000000000" })).status).toBe(404);
    const list = await api(w.boss).get(`${base()}/delivery/trips/${trip.id}/delays`);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({ reason: "STUDENT_UNREACHABLE", note: "Phone off" });
    expect((await api(partner).get(`${base()}/delivery/trips/${trip.id}/delays`)).status).toBe(403);
    expect(JSON.stringify((await api(partner).get(mine(partner, trip.id))).body)).not.toMatch(/Phone off|STUDENT_UNREACHABLE/);
    expect((await api(w.bossB).get(`${base()}/delivery/trips/${trip.id}/delays`)).status).toBe(404);
  });

  it("writes an audit trail without coordinates or addresses", async () => {
    const trip = await makeTrip();
    await start(trip.id);
    await api(partner).post(mine(partner, trip.id, "/locations"), { points: [fix(1)] });
    const audit = JSON.stringify(await prisma.auditLog.findMany({ where: { messId: w.messA, action: { startsWith: "delivery" } } }));
    expect(audit).toContain("delivery_trip.created");
    expect(audit).toContain("delivery_trip.started");
    expect(audit).not.toMatch(/Rose Residency|411038|18\.5/);
  });
});

describe("partner trip history", () => {
  it("lists a cancelled trip only under history, and only for its own partner", async () => {
    const trip = await makeTrip();
    const cancel = await api(w.boss).post(`${base()}/delivery/trips/${trip.id}/cancel`, {});
    expect(cancel.status, JSON.stringify(cancel.body)).toBe(200);
    const ids = (r: { body: { items: { id: string }[] } }) => r.body.items.map((i) => i.id);
    expect(ids(await api(partner).get(`${base()}/delivery/my/trips`))).not.toContain(trip.id);
    expect(ids(await api(partner).get(`${base()}/delivery/my/trips?history=1`))).toContain(trip.id);
    expect(ids(await api(partner2).get(`${base()}/delivery/my/trips?history=1`))).not.toContain(trip.id);
    expect((await api(w.boss).get(`${base()}/delivery/my/trips?history=1`)).status).toBe(403);
    expect((await api(w.kitchen).get(`${base()}/delivery/my/trips?history=1`)).status).toBe(403);
  });
});
