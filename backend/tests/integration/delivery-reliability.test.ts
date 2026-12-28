import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GPS_LIMITS } from "../../src/modules/delivery/limits.js";
import { createDeliveryService } from "../../src/modules/delivery/delivery.service.js";
import { buildTestApp } from "../helpers/app.js";
import { as, buildWorld, person, type Person, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * GPS reliability (Phase B): the upload rate limit, who may upload to which trip, and how long the GPS trail is kept.
 * Real test database. Mess A: boss, kitchen, students, delivery partner. Mess B: bossB.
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

const points = (tripId: string) => prisma.deliveryLocationPoint.count({ where: { tripId } });
const DAY = 86_400_000;
const agoDays = (d: number) => new Date(Date.now() - d * DAY);
const setTimes = (tripId: string, endedAt: Date | null, startedAt: Date) => prisma.$executeRaw`UPDATE delivery_trips SET ended_at = ${endedAt}, started_at = ${startedAt} WHERE id = ${tripId}::uuid`;
/** A second partner of mess A, with their own trip over the same students. */
async function otherPartner(): Promise<{ who: Person; trip: Trip }> {
  const who = await person(w.server, "Partner2");
  const inv = await api(w.boss).post(`${base()}/staff-invitations`, { name: "Partner2", phone: `+9198123${String(70000 + ++n)}`, role: "DELIVERY_PARTNER" });
  expect((await api(who).post(`/api/v1/staff-invitations/${inv.body.token}/accept`)).status).toBe(200);
  const member = (await prisma.messMember.findFirstOrThrow({ where: { userId: who.id, messId: w.messA } })).id;
  expect((await setHome(w.priya)).status).toBe(200);
  const res = await api(w.boss).post(`${base()}/delivery/trips`, { partnerMemberId: member, serviceDate: DATE, studentIds: [w.priya] });
  expect(res.status).toBe(201);
  return { who, trip: res.body };
}

describe("upload rate limit", () => {
  it("allows a normal run and a catch-up, refuses a flood with 429, and a refused request stores nothing", async () => {
    const t = await makeTrip();
    expect((await start(t)).status).toBe(200);
    for (let i = 0; i < GPS_LIMITS.locationUploadsPerMinute; i++) expect((await gps(t, fix(i))).status, `request ${i}`).toBe(200);
    const refused = await gps(t, fix(9999));
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe("TOO_MANY_REQUESTS");
    expect(await points(t.id)).toBe(GPS_LIMITS.locationUploadsPerMinute); // the refused fix was not stored
  }, 120_000);

  it("lets a phone empty a full offline queue (2000 fixes, 20 batches of 100) in one go, then refuses only the flood beyond the allowance", async () => {
    const t = await makeTrip();
    expect((await start(t)).status).toBe(200);
    // The phone keeps at most 2000 fixes (MAX_QUEUED) and sends 100 per request: a worst-case reconnect is 20 requests.
    // The phone was offline for most of an hour: the fixes were recorded after the trip started, but long before they arrive.
    await setTimes(t.id, null, new Date(Date.now() - 2 * 3_600_000));
    const t0 = Date.now() - 3_000_000;
    for (let b = 0; b < 20; b++) {
      const batch = Array.from({ length: 100 }, (_, i) => fix(b * 100 + i, { recordedAt: new Date(t0 + (b * 100 + i) * 1000).toISOString() }));
      const res = await gps(t, ...batch);
      expect(res.status, `batch ${b}`).toBe(200);
      expect(res.body).toMatchObject({ accepted: 100, duplicates: 0 });
    }
    expect(await points(t.id)).toBe(2000);
    // The same burst sent again (the phone did not hear the answers) changes nothing: every fix is a duplicate.
    const again = await gps(t, ...Array.from({ length: 100 }, (_, i) => fix(i, { recordedAt: new Date(t0 + i * 1000).toISOString() })));
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ accepted: 0, duplicates: 100 });
    expect(await points(t.id)).toBe(2000);
    // A batch beyond the per-request cap is refused outright, not partly stored.
    expect((await gps(t, ...Array.from({ length: 101 }, (_, i) => fix(5000 + i)))).status).toBe(400);
  }, 120_000);

  it("counts each account separately: one partner flooding does not slow another", async () => {
    const t = await makeTrip([w.ravi]);
    const other = await otherPartner();
    expect((await start(t)).status).toBe(200);
    expect((await api(other.who).post(`${base()}/delivery/my/trips/${other.trip.id}/start`)).status).toBe(200);
    for (let i = 0; i < GPS_LIMITS.locationUploadsPerMinute; i++) await gps(t, fix(i));
    expect((await gps(t, fix(500))).status).toBe(429);
    const ok = await api(other.who).post(`${base()}/delivery/my/trips/${other.trip.id}/locations`, { points: [fix(0)] });
    expect(ok.status).toBe(200);
  }, 120_000);

  it("a refused request does not use up the allowance of someone who may not call the route at all", async () => {
    const t = await makeTrip();
    for (let i = 0; i < 5; i++) expect((await api(w.boss).post(mine(t, "/locations"), { points: [fix(i)] })).status).toBe(403);
    expect((await start(t)).status).toBe(200);
    expect((await gps(t, fix(0))).status).toBe(200);
  });

  it("keeps idempotency: the same fix sent twice is stored once and reported as a duplicate", async () => {
    const t = await makeTrip();
    await start(t);
    const first = await gps(t, fix(1), fix(2));
    expect(first.body).toEqual({ accepted: 2, duplicates: 0 });
    const again = await gps(t, fix(1), fix(2), fix(3));
    expect(again.body).toEqual({ accepted: 1, duplicates: 2 });
    expect(await points(t.id)).toBe(3);
  });
});

describe("who may upload a location, and to which trip", () => {
  it("nobody but the partner on that trip: not the owner, kitchen staff, another partner, another mess, or a stranger", async () => {
    const t = await makeTrip();
    await start(t);
    const other = await otherPartner();
    const before = await points(t.id);
    const path = mine(t, "/locations");
    const body = { points: [fix(77)] };
    expect((await api(w.boss).post(path, body)).status).toBe(403);
    expect((await api(w.kitchen).post(path, body)).status).toBe(403);
    expect((await api(w.bossB).post(path, body)).status).toBe(404); // another mess: its existence is not even confirmed
    expect((await api(other.who).post(path, body)).status).toBe(404); // a trip that is not theirs does not exist for them
    expect((await request(w.server).post(path).send(body)).status).toBe(401);
    expect(await points(t.id)).toBe(before);
  });

  it("a partner cannot reach their trip through another mess's address, and cannot start or end someone else's trip", async () => {
    const t = await makeTrip();
    const other = await otherPartner();
    const viaB = await api(partner).post(`/api/v1/messes/${w.messB}/delivery/my/trips/${t.id}/locations`, { points: [fix(1)] });
    expect([403, 404]).toContain(viaB.status);
    expect((await api(other.who).post(mine(t, "/start"))).status).toBe(404);
    expect((await api(other.who).post(mine(t, "/end"))).status).toBe(404);
    expect(await points(t.id)).toBe(0);
  });

  it("only an ACTIVE trip accepts positions, and what the owner of another mess can read is nothing", async () => {
    const t = await makeTrip();
    expect((await gps(t, fix(1))).status).toBe(409); // planned
    await start(t);
    expect((await gps(t, fix(1))).status).toBe(200);
    await api(partner).post(mine(t, "/end"));
    expect((await gps(t, fix(2))).status).toBe(409); // ended
    expect((await api(w.bossB).get(`/api/v1/messes/${w.messB}/delivery/trips/${t.id}`)).status).toBe(404);
    expect((await api(w.bossB).get(`/api/v1/messes/${w.messA}/delivery/trips/${t.id}`)).status).toBe(404);
    const mineList = await api(partner).get(`${base()}/delivery/my/trips`);
    expect(mineList.body.items.map((x: { id: string }) => x.id)).toEqual([t.id]);
  });
});

describe("GPS trail retention", () => {
  const sweeper = () => createDeliveryService(prisma);
  async function endedTrip(daysAgo: number, how: "end" | "cancel" = "end"): Promise<Trip> {
    const t = await makeTrip([w.ravi]);
    if (how === "cancel") {
      expect((await api(w.boss).post(`${base()}/delivery/trips/${t.id}/cancel`)).status).toBe(200);
      return t;
    }
    await start(t);
    expect((await gps(t, fix(1), fix(2))).status).toBe(200);
    await api(partner).post(mine(t, "/end"));
    await setTimes(t.id, agoDays(daysAgo), agoDays(daysAgo + 0.1));
    return t;
  }

  it("deletes the trail and the last-seen position of a trip that ended long ago, and only that", async () => {
    const old = await endedTrip(GPS_LIMITS.locationRetentionDays + 1);
    expect(await points(old.id)).toBe(2);
    expect((await prisma.deliveryTrip.findUniqueOrThrow({ where: { id: old.id } })).lastLatitude).not.toBeNull();

    const result = await sweeper().purgeOldLocationPoints();
    expect(result.points).toBeGreaterThanOrEqual(2);
    expect(await points(old.id)).toBe(0);
    const row = await prisma.deliveryTrip.findUniqueOrThrow({ where: { id: old.id } });
    expect([row.lastLatitude, row.lastLongitude, row.lastLocationAt]).toEqual([null, null, null]);
    expect(row.status).toBe("COMPLETED"); // the trip itself, its stops and its audit trail are untouched
    expect(await prisma.deliveryStop.count({ where: { tripId: old.id } })).toBe(1);
  });

  it("deletes the trail of an old CANCELLED trip too, and respects the 30-day line to the minute", async () => {
    const cancelled = await endedTrip(0, "cancel");
    await prisma.deliveryLocationPoint.create({ data: { messId: w.messA, tripId: cancelled.id, clientSeq: 1, latitude: 18.5, longitude: 73.8, recordedAt: agoDays(40) } });
    await prisma.$executeRaw`UPDATE delivery_trips SET ended_at = ${agoDays(GPS_LIMITS.locationRetentionDays + 1)}, last_latitude = 18.5, last_longitude = 73.8, last_location_at = ${agoDays(40)} WHERE id = ${cancelled.id}::uuid`;
    const justInside = await endedTrip(GPS_LIMITS.locationRetentionDays - 1 / 1440); // a minute short of 30 days
    const justOutside = await endedTrip(GPS_LIMITS.locationRetentionDays + 1 / 1440); // a minute past it
    await sweeper().purgeOldLocationPoints();
    expect(await points(cancelled.id)).toBe(0);
    expect((await prisma.deliveryTrip.findUniqueOrThrow({ where: { id: cancelled.id } })).lastLatitude).toBeNull();
    expect(await points(justInside.id)).toBe(2);
    expect(await points(justOutside.id)).toBe(0);
  });

  it("deletes a very large trail in bounded batches, finishes, and leaves a running trip's trail alone", async () => {
    const old = await endedTrip(GPS_LIMITS.locationRetentionDays + 2);
    const running = await makeTrip([w.priya]);
    await start(running);
    await gps(running, fix(1));
    await setTimes(running.id, null, agoDays(GPS_LIMITS.locationRetentionDays + 5));
    // More than two batches' worth (the purge deletes 5000 at a time).
    for (const [tripId, count] of [[old.id, 12_000], [running.id, 6_000]] as const) {
      await prisma.$executeRaw`
        INSERT INTO delivery_location_points (id, mess_id, trip_id, client_seq, latitude, longitude, recorded_at)
        SELECT gen_random_uuid(), ${w.messA}::uuid, ${tripId}::uuid, 1000 + g, 18.5, 73.8, now() - interval '40 days' + g * interval '1 second' FROM generate_series(1, ${count}::int) g`;
    }
    const first = await sweeper().purgeOldLocationPoints();
    expect(first.points).toBe(2 + 12_000);
    expect(await points(old.id)).toBe(0);
    expect(await points(running.id)).toBe(1 + 6_000);
    expect(await sweeper().purgeOldLocationPoints()).toMatchObject({ points: 0 }); // finished; nothing left to retry
  }, 120_000);

  it("keeps a trail that is still inside the retention time", async () => {
    const recent = await endedTrip(GPS_LIMITS.locationRetentionDays - 5);
    await sweeper().purgeOldLocationPoints();
    expect(await points(recent.id)).toBe(2);
    expect((await prisma.deliveryTrip.findUniqueOrThrow({ where: { id: recent.id } })).lastLatitude).not.toBeNull();
  });

  it("never touches a running trip, however old its start, nor a planned one", async () => {
    const running = await makeTrip([w.ravi]);
    await start(running);
    await gps(running, fix(1), fix(2), fix(3));
    await setTimes(running.id, null, agoDays(GPS_LIMITS.locationRetentionDays + 10));
    await sweeper().purgeOldLocationPoints();
    expect(await points(running.id)).toBe(3);
    expect((await prisma.deliveryTrip.findUniqueOrThrow({ where: { id: running.id } })).status).toBe("ACTIVE");
  });

  it("is repeatable (a second run deletes nothing more) and removes old trails of every mess without touching recent ones", async () => {
    const old = await endedTrip(GPS_LIMITS.locationRetentionDays + 3);
    const recent = await endedTrip(2);
    const first = await sweeper().purgeOldLocationPoints();
    expect(first.points).toBeGreaterThanOrEqual(2);
    expect(await points(old.id)).toBe(0);
    expect(await points(recent.id)).toBe(2);
    expect(await sweeper().purgeOldLocationPoints()).toMatchObject({ points: 0 });
  });
});
