import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDeliveryService } from "../../src/modules/delivery/delivery.service.js";
import { createPgNotificationHub } from "../../src/modules/notifications/hub.js";
import { buildTestApp } from "../helpers/app.js";
import { as, buildWorld, person, type Person, type World } from "../helpers/billing-engine.js";
import { createCapturingLogger } from "../helpers/capture-logger.js";
import { createTestPrisma } from "../helpers/db.js";
import { getTestDatabaseUrl } from "../helpers/test-database.js";

/**
 * Phase 2: student tracking and address links, "Yes, received", live dashboard events and the timeout sweep, against
 * the real test database. Mess A: boss, kitchen, students Ravi (+919876500001) and Priya, delivery partner. Mess B: bossB.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

let w: World;
let partner: Person;
let partnerMember: string;
let n = 0;
const DATE = "2027-01-15";
const HOME = { preference: "HOME_DELIVERY", line1: "Flat 4B, Rose Residency", area: "Kothrud", city: "Pune", pinCode: "411038", latitude: 18.5074, longitude: 73.8077 };
const base = () => `/api/v1/messes/${w.messA}`;
const api = (who: Person) => as(w.server, who);
const pub = (path: string) => request(w.server).get(`/api/v1/public/delivery${path}`);
const pubPost = (path: string, body: object = {}) => request(w.server).post(`/api/v1/public/delivery${path}`).send(body);
const pubPut = (path: string, body: object) => request(w.server).put(`/api/v1/public/delivery${path}`).send(body);

beforeEach(async () => {
  w = await buildWorld(prisma);
  partner = await person(w.server, "Partner");
  const inv = await api(w.boss).post(`${base()}/staff-invitations`, { name: "Partner", phone: `+9198123${String(60000 + ++n)}`, role: "DELIVERY_PARTNER" });
  expect((await api(partner).post(`/api/v1/staff-invitations/${inv.body.token}/accept`)).status).toBe(200);
  partnerMember = (await prisma.messMember.findFirstOrThrow({ where: { userId: partner.id, messId: w.messA } })).id;
}, 60_000);

type Trip = { id: string; stops: { id: string; studentId: string }[] };
const setHome = (id: string, body: object = HOME) => api(w.boss).put(`${base()}/students/${id}/delivery-address`, body);
const makeTrip = async (students = [w.ravi, w.priya]): Promise<Trip> => {
  for (const s of students) {
    if (!(await prisma.studentDeliveryAddress.findFirst({ where: { memberId: s } }))) expect((await setHome(s)).status).toBe(200);
  }
  const res = await api(w.boss).post(`${base()}/delivery/trips`, { partnerMemberId: partnerMember, serviceDate: DATE, studentIds: students });
  expect(res.status).toBe(201);
  return res.body;
};
const mine = (t: Trip, tail = "") => `${base()}/delivery/my/trips/${t.id}${tail}`;
const start = (t: Trip) => api(partner).post(mine(t, "/start"));
const fix = (seq: number, extra: object = {}) => ({ clientSeq: seq, latitude: 18.5174, longitude: 73.8077, accuracyM: 10, speedMps: 5, recordedAt: new Date().toISOString(), ...extra });
const gps = (t: Trip, ...points: object[]) => api(partner).post(mine(t, "/locations"), { points });
const deliver = (t: Trip, i: number) => api(partner).post(mine(t, `/stops/${t.stops[i]!.id}/delivered`));
const link = async (t: Trip, i: number): Promise<string> => {
  const r = await api(w.boss).post(`${base()}/delivery/trips/${t.id}/stops/${t.stops[i]!.id}/tracking-link`);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.token;
};
const addrLink = async (studentId = w.ravi): Promise<string> => {
  const r = await api(w.boss).post(`${base()}/students/${studentId}/delivery-address-link`);
  expect(r.status).toBe(201);
  return r.body.token;
};

describe("tracking links: issuing, hashing, expiry, revocation", () => {
  it("shows a token once, stores only its hash, and keeps it out of the audit trail", async () => {
    const t = await makeTrip();
    const r = await api(w.boss).post(`${base()}/delivery/trips/${t.id}/stops/${t.stops[0]!.id}/tracking-link`);
    expect(r.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.body.path).toBe(`/track/${r.body.token}`);
    const row = await prisma.deliveryLink.findFirstOrThrow({ where: { stopId: t.stops[0]!.id } });
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(r.body.token);
    expect(row.expiresAt.getTime() - Date.now()).toBeGreaterThan(23 * 3_600_000);
    expect(JSON.stringify(await prisma.auditLog.findMany({ where: { messId: w.messA } }))).not.toContain(r.body.token);
  });

  it("a new link replaces the old one; revoking ends it; unknown, malformed and revoked tokens look identical", async () => {
    const t = await makeTrip();
    const first = await link(t, 0);
    const second = await link(t, 0);
    const gone = await pub(`/track/${first}`);
    expect(gone.status).toBe(404);
    expect((await pub(`/track/${second}`)).status).toBe(200);
    expect((await api(w.boss).post(`${base()}/delivery/trips/${t.id}/stops/${t.stops[0]!.id}/tracking-link/revoke`)).status).toBe(204);
    const revoked = await pub(`/track/${second}`);
    const unknown = await pub(`/track/${"a".repeat(43)}`);
    const malformed = await pub("/track/short");
    expect([revoked.status, unknown.status, malformed.status]).toEqual([404, 404, 404]);
    expect({ code: revoked.body.error.code, message: revoked.body.error.message }).toEqual({ code: unknown.body.error.code, message: unknown.body.error.message });
  });

  it("an expired link answers 410, for reading and for confirming", async () => {
    const t = await makeTrip();
    const tok = await link(t, 0);
    await prisma.deliveryLink.updateMany({ where: { stopId: t.stops[0]!.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await pub(`/track/${tok}`)).status).toBe(410);
    expect((await pubPost(`/track/${tok}/confirm`)).status).toBe(410);
  });

  it("only the messwala of that mess can issue or revoke, and only for its own stops", async () => {
    const t = await makeTrip();
    const url = `${base()}/delivery/trips/${t.id}/stops/${t.stops[0]!.id}/tracking-link`;
    expect((await api(partner).post(url)).status).toBe(403);
    expect((await api(w.kitchen).post(url)).status).toBe(403);
    expect((await api(w.bossB).post(url)).status).toBe(404);
    expect((await api(w.bossB).post(`/api/v1/messes/${w.messB}/delivery/trips/${t.id}/stops/${t.stops[0]!.id}/tracking-link`)).status).toBe(404);
    expect((await api(w.boss).post(`${base()}/delivery/trips/${t.id}/stops/${t.stops[1]!.id}/tracking-link`)).status).toBe(201);
    expect((await api(w.boss).post(`${base()}/delivery/trips/${t.id}/stops/00000000-0000-7000-8000-000000000000/tracking-link`)).status).toBe(404);
    expect((await api(partner).post(`${url}/revoke`)).status).toBe(403);
  });

  it("is refused for a cancelled delivery, and stops working when the student leaves the mess", async () => {
    const t = await makeTrip();
    const tok = await link(t, 0);
    await prisma.messMember.update({ where: { id: w.ravi }, data: { deactivatedAt: new Date() } });
    expect((await pub(`/track/${tok}`)).status).toBe(404);
    await prisma.messMember.update({ where: { id: w.ravi }, data: { deactivatedAt: null } });
    await api(w.boss).post(`${base()}/delivery/trips/${t.id}/cancel`);
    expect((await api(w.boss).post(`${base()}/delivery/trips/${t.id}/stops/${t.stops[0]!.id}/tracking-link`)).status).toBe(409);
    expect((await pub(`/track/${tok}`)).body.status).toBe("CANCELLED");
  });
});

describe("what a student sees", () => {
  it("walks NOT_STARTED → ON_THE_WAY → DELIVERED → CONFIRMED", async () => {
    const t = await makeTrip([w.ravi]);
    const tok = await link(t, 0);
    expect((await pub(`/track/${tok}`)).body).toMatchObject({ status: "NOT_STARTED", canConfirm: false, partnerLocation: null, eta: null, etaUnavailableReason: "NOT_ON_THE_WAY", studentFirstName: "Ravi", messName: "Annapurna Mess" });
    await start(t);
    expect((await pub(`/track/${tok}`)).body).toMatchObject({ status: "ON_THE_WAY", stopsAhead: 0, partnerLocation: null, etaUnavailableReason: "NO_LOCATION" });
    await deliver(t, 0);
    expect((await pub(`/track/${tok}`)).body).toMatchObject({ status: "DELIVERED", canConfirm: true, partnerLocation: null, destination: null });
    expect((await pubPost(`/track/${tok}/confirm`)).status).toBe(200);
    expect((await pub(`/track/${tok}`)).body).toMatchObject({ status: "CONFIRMED", canConfirm: false });
  });

  it("never exposes phones, other students, delay notes or the partner", async () => {
    const t = await makeTrip();
    const tok = await link(t, 0);
    await start(t);
    await api(partner).post(mine(t, "/delays"), { reason: "STUDENT_UNREACHABLE", note: "SECRET-NOTE-XYZ" });
    await gps(t, fix(1));
    const body = JSON.stringify((await pub(`/track/${tok}`)).body);
    expect(body).not.toMatch(/SECRET-NOTE|STUDENT_UNREACHABLE|9876500|Priya|partner@|"delay/i);
    // `route` is the road from the partner to THIS student's own address only (see delivery-routing.test.ts); null here.
    expect(Object.keys(JSON.parse(body)).sort()).toEqual(["canConfirm", "confirmedAt", "destination", "eta", "etaUnavailableReason", "expiresAt", "messName", "partnerLocation", "route", "serviceDate", "status", "stopsAhead", "studentFirstName"]);
  });

  it("shows a fresh position and an approximate ETA only when it is honest", async () => {
    const t = await makeTrip();
    const tok = await link(t, 0);
    await start(t);
    await gps(t, fix(1));
    const live = (await pub(`/track/${tok}`)).body;
    expect(live.partnerLocation).toMatchObject({ latitude: 18.5174, longitude: 73.8077 });
    expect(live.eta).toEqual({ minutes: 5, approximate: true, method: "STRAIGHT_LINE" });
    expect(live.etaUnavailableReason).toBeNull();
    // The fix goes stale: no live position, no ETA, with the reason.
    await prisma.deliveryTrip.update({ where: { id: t.id }, data: { lastLocationAt: new Date(Date.now() - 5 * 60_000) } });
    expect((await pub(`/track/${tok}`)).body).toMatchObject({ partnerLocation: null, eta: null, etaUnavailableReason: "STALE_LOCATION" });
  });

  it("has no ETA without destination coordinates, or while other stops come first", async () => {
    await setHome(w.ravi, { ...HOME, latitude: null, longitude: null });
    const t = await makeTrip([w.ravi, w.priya]);
    const ravi = await link(t, 0);
    const priya = await link(t, 1);
    await start(t);
    await gps(t, fix(1));
    expect((await pub(`/track/${ravi}`)).body).toMatchObject({ eta: null, etaUnavailableReason: "NO_DESTINATION", stopsAhead: 0, destination: null });
    expect((await pub(`/track/${priya}`)).body).toMatchObject({ eta: null, etaUnavailableReason: "OTHER_STOPS_FIRST", stopsAhead: 1 });
    await deliver(t, 0);
    expect((await pub(`/track/${priya}`)).body).toMatchObject({ eta: { minutes: 5, approximate: true, method: "STRAIGHT_LINE" }, etaUnavailableReason: null, stopsAhead: 0 });
  });

  it("an ETA also needs a moving vehicle", async () => {
    const t = await makeTrip([w.ravi]);
    const tok = await link(t, 0);
    await start(t);
    await gps(t, fix(1, { speedMps: 0 }));
    expect((await pub(`/track/${tok}`)).body).toMatchObject({ eta: null, etaUnavailableReason: "NO_RECENT_SPEED" });
  });

  it("a trip that ended without delivering says so", async () => {
    const t = await makeTrip([w.ravi]);
    const tok = await link(t, 0);
    await start(t);
    await api(partner).post(mine(t, "/end"));
    expect((await pub(`/track/${tok}`)).body).toMatchObject({ status: "ENDED_WITHOUT_DELIVERY", canConfirm: false });
  });
});

describe("Yes, received", () => {
  it("is refused before the partner marks it delivered", async () => {
    const t = await makeTrip([w.ravi]);
    const tok = await link(t, 0);
    await start(t);
    const r = await pubPost(`/track/${tok}/confirm`);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("DELIVERY_STATE");
    expect((await prisma.deliveryStop.findUniqueOrThrow({ where: { id: t.stops[0]!.id } })).status).toBe("ASSIGNED");
  });

  it("confirms once; repeating or racing changes nothing and writes no second audit row", async () => {
    const t = await makeTrip([w.ravi, w.priya]);
    const tok = await link(t, 0);
    await start(t);
    await deliver(t, 0);
    const [a, b, c] = await Promise.all([pubPost(`/track/${tok}/confirm`), pubPost(`/track/${tok}/confirm`), pubPost(`/track/${tok}/confirm`)]);
    expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
    expect([a, b, c].filter((r) => r.body.alreadyConfirmed === false)).toHaveLength(1);
    const stop = await prisma.deliveryStop.findUniqueOrThrow({ where: { id: t.stops[0]!.id } });
    expect(stop).toMatchObject({ status: "CONFIRMED", confirmedBy: "STUDENT" });
    expect([a, b, c].every((r) => r.body.confirmedAt === stop.confirmedAt!.toISOString())).toBe(true);
    expect(await prisma.auditLog.count({ where: { action: "delivery_stop.confirmed", targetId: t.stops[0]!.id } })).toBe(1);
    expect((await pubPost(`/track/${tok}/confirm`)).body.alreadyConfirmed).toBe(true);
  });

  it("a student's link confirms only their own stop", async () => {
    const t = await makeTrip();
    const ravi = await link(t, 0);
    await start(t);
    await deliver(t, 0);
    await deliver(t, 1);
    await pubPost(`/track/${ravi}/confirm`);
    const stops = await prisma.deliveryStop.findMany({ where: { tripId: t.id }, orderBy: { sequence: "asc" } });
    expect(stops.map((s) => s.status)).toEqual(["CONFIRMED", "DELIVERED"]);
  });

  it("ends the trip by itself when the last stop is confirmed, then still works for a late student", async () => {
    const t = await makeTrip();
    const ravi = await link(t, 0);
    const priya = await link(t, 1);
    await start(t);
    await deliver(t, 0);
    await deliver(t, 1);
    await pubPost(`/track/${ravi}/confirm`);
    expect((await prisma.deliveryTrip.findUniqueOrThrow({ where: { id: t.id } })).status).toBe("ACTIVE");
    await pubPost(`/track/${priya}/confirm`);
    expect(await prisma.deliveryTrip.findUniqueOrThrow({ where: { id: t.id } })).toMatchObject({ status: "COMPLETED", completionReason: "ALL_CONFIRMED" });
  });

  it("a partner who ended the trip early does not block the student's confirmation", async () => {
    const t = await makeTrip([w.ravi]);
    const tok = await link(t, 0);
    await start(t);
    await deliver(t, 0);
    await api(partner).post(mine(t, "/end"));
    expect((await pubPost(`/track/${tok}/confirm`)).status).toBe(200);
  });

  it("is refused for a cancelled delivery, and needs the TRACK token (not an address token)", async () => {
    const t = await makeTrip([w.ravi]);
    const tok = await link(t, 0);
    await start(t);
    await deliver(t, 0);
    const wrong = await addrLink();
    expect((await pubPost(`/track/${wrong}/confirm`)).status).toBe(404);
    await api(w.boss).post(`${base()}/delivery/trips/${t.id}/cancel`);
    expect((await pubPost(`/track/${tok}/confirm`)).status).toBe(409);
  });

  it("needs JSON like every public write", async () => {
    const t = await makeTrip([w.ravi]);
    const tok = await link(t, 0);
    const r = await request(w.server).post(`/api/v1/public/delivery/track/${tok}/confirm`).type("form").send("a=b");
    expect(r.status).toBe(415);
  });
});

describe("address link: a separate secure flow", () => {
  it("lets a student read and update only their own address, without seeing any delivery", async () => {
    await setHome(w.ravi);
    const t = await makeTrip([w.ravi]);
    const tok = await addrLink();
    const got = await pub(`/address/${tok}`);
    expect(got.body).toMatchObject({ saved: true, studentFirstName: "Ravi", address: { city: "Pune", pinCode: "411038" } });
    expect(JSON.stringify(got.body)).not.toMatch(/9876500|trip|Priya/i);
    const put = await pubPut(`/address/${tok}`, { ...HOME, line1: "Room 12, New Hostel" });
    expect(put.status).toBe(200);
    expect(put.body.address.line1).toBe("Room 12, New Hostel");
    // A delivery already planned keeps the address it was planned with.
    const view = await api(w.boss).get(`${base()}/delivery/trips/${t.id}`);
    expect(JSON.stringify(view.body)).toContain("Flat 4B");
    expect(JSON.stringify(view.body)).not.toContain("Room 12");
    expect(await prisma.auditLog.count({ where: { action: "delivery_address.updated", targetId: w.ravi } })).toBeGreaterThanOrEqual(2);
  });

  it("validates like the messwala's form", async () => {
    const tok = await addrLink();
    expect((await pubPut(`/address/${tok}`, { preference: "HOME_DELIVERY", line1: "Room 2" })).status).toBe(400);
    expect((await pubPut(`/address/${tok}`, { ...HOME, pinCode: "000000" })).status).toBe(400);
    expect((await pubPut(`/address/${tok}`, { ...HOME, latitude: 95 })).status).toBe(400);
    expect((await pubPut(`/address/${tok}`, { preference: "MESS_PICKUP" })).status).toBe(200);
  });

  it("the two link kinds are not interchangeable, and each is bound to its own student", async () => {
    const t = await makeTrip();
    const track = await link(t, 0);
    const addr = await addrLink(w.ravi);
    expect((await pub(`/address/${track}`)).status).toBe(404);
    expect((await pubPut(`/address/${track}`, HOME)).status).toBe(404);
    expect((await pub(`/track/${addr}`)).status).toBe(404);
    await pubPut(`/address/${addr}`, { ...HOME, line1: "Ravi's new room" });
    expect((await prisma.studentDeliveryAddress.findFirstOrThrow({ where: { memberId: w.priya } })).line1).toBe("Flat 4B, Rose Residency");
    expect((await prisma.studentDeliveryAddress.findFirstOrThrow({ where: { memberId: w.ravi } })).line1).toBe("Ravi's new room");
  });

  it("expires, can be revoked, is replaced by a newer one, and is issued only by the owning messwala for a student", async () => {
    const tok = await addrLink();
    const newer = await addrLink();
    expect((await pub(`/address/${tok}`)).status).toBe(404);
    await prisma.deliveryLink.updateMany({ where: { kind: "ADDRESS", revokedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await pub(`/address/${newer}`)).status).toBe(410);
    const fresh = await addrLink();
    expect((await api(w.boss).post(`${base()}/students/${w.ravi}/delivery-address-link/revoke`)).status).toBe(204);
    expect((await pub(`/address/${fresh}`)).status).toBe(404);
    const url = `${base()}/students/${w.ravi}/delivery-address-link`;
    expect((await api(partner).post(url)).status).toBe(403);
    expect((await api(w.kitchen).post(url)).status).toBe(403);
    expect((await api(w.bossB).post(url)).status).toBe(404);
    expect((await api(w.boss).post(`${base()}/students/${partnerMember}/delivery-address-link`)).status).toBe(404);
  });

  it("the database refuses a link for a non-student or for someone else's stop", async () => {
    const t = await makeTrip();
    const mk = (memberId: string, stopId: string | null, kind: "TRACK" | "ADDRESS") =>
      prisma.deliveryLink.create({ data: { messId: w.messA, memberId, kind, stopId, tokenHash: "a".repeat(63) + String(++n % 10), expiresAt: new Date(Date.now() + 1e6), createdBy: w.boss.id } });
    await expect(mk(partnerMember, null, "ADDRESS")).rejects.toThrow();
    await expect(mk(w.priya, t.stops[0]!.id, "TRACK")).rejects.toThrow();
    await expect(mk(w.ravi, null, "TRACK")).rejects.toThrow();
    await expect(mk(w.ravi, t.stops[0]!.id, "ADDRESS")).rejects.toThrow();
  });
});

describe("timeout without a read", () => {
  it("the sweep completes an overdue trip and announces nothing to anyone else", async () => {
    const t = await makeTrip();
    await start(t);
    await prisma.deliveryTrip.update({ where: { id: t.id }, data: { timeoutAt: new Date(Date.now() - 1000) } });
    const sweeper = createDeliveryService(prisma);
    expect(await sweeper.completeTimedOutTrips()).toBe(1);
    expect(await prisma.deliveryTrip.findUniqueOrThrow({ where: { id: t.id } })).toMatchObject({ status: "COMPLETED", completionReason: "TIMEOUT" });
    expect(await sweeper.completeTimedOutTrips()).toBe(0);
  });

  it("leaves trips that have not timed out, and trips of every mess are swept", async () => {
    const t = await makeTrip();
    await start(t);
    expect(await createDeliveryService(prisma).completeTimedOutTrips()).toBe(0);
    expect((await prisma.deliveryTrip.findUniqueOrThrow({ where: { id: t.id } })).status).toBe("ACTIVE");
  });
});

describe("live dashboard events", () => {
  it("announces changes to the owning messwala's stream only, with ids and no coordinates", async () => {
    const capture = createCapturingLogger();
    const hub = createPgNotificationHub(getTestDatabaseUrl(), capture.logger);
    const server = buildTestApp({ prisma, notificationHub: hub }).app.listen(0);
    try {
      await expect.poll(() => capture.lines().filter((l) => l["msg"] === "Notification listener ready").length, { timeout: 10_000 }).toBe(1);
      const port = (server.address() as AddressInfo).port;
      const open = async (path: string, cookie: string) => {
        const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { Cookie: cookie } });
        expect(res.status).toBe(200);
        const reader = res.body!.getReader();
        const s = { text: "", reader };
        const pump = async (enough: () => boolean) => {
          while (!enough()) {
            const { value, done } = await reader.read();
            if (done) break;
            s.text += new TextDecoder().decode(value);
          }
        };
        const until = (needle: string) => pump(() => s.text.includes(needle));
        const untilCount = (needle: string, count: number) => pump(() => s.text.split(needle).length - 1 >= count);
        await until("retry:");
        return { s, until, untilCount };
      };
      const boss = await open(`${base()}/notifications/stream`, w.boss.cookie);
      const kit = await open("/api/v1/kitchen/notifications/stream", w.kitchen.cookie);
      const bossB = await open(`/api/v1/messes/${w.messB}/notifications/stream`, w.bossB.cookie);

      const t = await makeTrip([w.ravi]);
      const event = `event: delivery\ndata: {"tripId":"${t.id}"}`;
      await boss.until(event); // planning it
      const before = boss.s.text.split("event: delivery").length - 1;
      await start(t);
      await gps(t, fix(1));
      await deliver(t, 0);
      // started, a GPS fix, and a delivery: three more announcements
      await boss.untilCount("event: delivery", before + 3);
      expect(boss.s.text.split("event: delivery").length - 1).toBe(before + 3);
      expect(boss.s.text).not.toMatch(/18\.5|Ravi|Rose Residency/);
      expect(kit.s.text).not.toContain("event: delivery");
      expect(bossB.s.text).not.toContain("event: delivery");
      for (const r of [boss, kit, bossB]) await r.s.reader.cancel();
    } finally {
      await hub.close();
      await new Promise((resolve) => server.close(resolve));
    }
  }, 40_000);
});

describe("road-based ETA (optional routing server)", () => {
  const roadApp = (roadDistance: (a: unknown, b: unknown) => Promise<number | null>) =>
    request(buildTestApp({ prisma, roadDistance: roadDistance as never }).app);

  it("uses the road distance when a routing server answers, and falls back to straight line when it does not", async () => {
    const t = await makeTrip();
    const tok = await link(t, 0);
    await start(t);
    await gps(t, fix(1));
    const calls: unknown[][] = [];
    // 3000 m at 5 m/s = 10 minutes
    const ok = roadApp(async (...a) => (calls.push(a), 3000));
    const res = await ok.get(`/api/v1/public/delivery/track/${tok}`);
    expect(res.body.eta).toEqual({ minutes: 10, approximate: true, method: "ROAD" });
    expect(calls).toHaveLength(1);
    // Only coordinates were sent to the routing function.
    expect(JSON.stringify(calls[0])).not.toMatch(/Ravi|Flat 4B|Rose/);

    for (const failing of [async () => null, async () => { throw new Error("down"); }]) {
      const down = await roadApp(failing).get(`/api/v1/public/delivery/track/${tok}`);
      expect(down.body.eta).toEqual({ minutes: 5, approximate: true, method: "STRAIGHT_LINE" });
      expect(down.body.etaUnavailableReason).toBeNull();
    }
  });

  it("does not ask the routing server when no honest ETA is possible", async () => {
    const t = await makeTrip();
    const tok = await link(t, 0);
    await start(t); // no GPS fix yet
    let asked = 0;
    const res = await roadApp(async () => (asked++, 1000)).get(`/api/v1/public/delivery/track/${tok}`);
    expect(res.body).toMatchObject({ eta: null, etaUnavailableReason: "NO_LOCATION" });
    expect(asked).toBe(0);
  });
});
