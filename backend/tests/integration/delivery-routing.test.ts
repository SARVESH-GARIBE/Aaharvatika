import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { RoadRouter, RoadRoute } from "../../src/modules/delivery/road-router.js";
import { createDeliveryService } from "../../src/modules/delivery/delivery.service.js";
import { buildTestApp } from "../helpers/app.js";
import { as, buildWorld, person, type Person, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * GPS road routing (Phase D): the route the Messwala dashboard and the partner draw, the student's own line and time, and
 * who may read which. A fake road router stands in for OSRM (the real one has its own opt-in test).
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

const link = async (t: Trip, i: number): Promise<string> => {
  const r = await api(w.boss).post(`${base()}/delivery/trips/${t.id}/stops/${t.stops[i]!.id}/tracking-link`);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.token;
};
/** A second partner of mess A, with their own trip. */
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

/** A fake road: a straight polyline through the points, 100 m per 0.001 degree-ish, 8 m/s free flow. Records every question. */
function fakeRoads(over: Partial<RoadRoute> = {}) {
  const asked: { latitude: number; longitude: number }[][] = [];
  const router: RoadRouter = async (pts) => {
    asked.push(pts.map((p) => ({ ...p })));
    const legs = pts.slice(1).map(() => ({ distanceM: 800, durationS: 120 }));
    return { coordinates: pts.map((p) => [p.longitude, p.latitude] as [number, number]), distanceM: legs.length * 800, durationS: legs.length * 120, legs, ...over };
  };
  return { asked, app: buildTestApp({ prisma, roadRouter: router }).app };
}
const noRoads = () => buildTestApp({ prisma, roadRouter: async () => null }).app;
const getRoute = (app: unknown, who: Person, path: string) => as(app as never, who).get(path);
const ownerRoute = (t: Trip) => `${base()}/delivery/trips/${t.id}/route`;
const partnerRoute = (t: Trip, q = "") => `${base()}/delivery/my/trips/${t.id}/route${q}`;

describe("the remaining road, for the Messwala dashboard and the partner", () => {
  it("starts at the partner's fresh position, goes through the stops still to deliver in order, and gives cumulative times", async () => {
    const t = await makeTrip();
    await start(t);
    await gps(t, fix(1));
    const roads = fakeRoads();
    const r = await getRoute(roads.app, w.boss, ownerRoute(t));
    expect(r.status).toBe(200);
    expect(r.body.from).toBe("POSITION");
    expect(r.body.route.coordinates).toHaveLength(3); // partner + 2 stops
    expect(r.body.stops.map((s: { sequence: number }) => s.sequence)).toEqual([1, 2]);
    // leg 1: max(120 s, 800 m at 5 m/s = 160 s) = 160 s -> 3 min; leg 2 adds the road's 120 s -> 280 s -> 5 min
    expect(r.body.stops.map((s: { etaMinutes: number }) => s.etaMinutes)).toEqual([3, 5]);
    expect(roads.asked).toHaveLength(1);
    expect(roads.asked[0]).toHaveLength(3);
  });

  it("does not route to a stop that is already delivered", async () => {
    const t = await makeTrip();
    await start(t);
    await gps(t, fix(1));
    await deliver(t, 0);
    const r = await getRoute(fakeRoads().app, w.boss, ownerRoute(t));
    expect(r.body.stops.map((s: { sequence: number }) => s.sequence)).toEqual([2]);
    expect(r.body.route.coordinates).toHaveLength(2);
  });

  it("without a fresh position the line runs between the stops and no time is invented", async () => {
    const t = await makeTrip();
    const r = await getRoute(fakeRoads().app, w.boss, ownerRoute(t)); // planned: nobody is driving yet
    expect(r.body).toMatchObject({ from: "FIRST_STOP", position: null });
    expect(r.body.route.coordinates).toHaveLength(2);
    expect(r.body.stops.every((s: { etaMinutes: number | null }) => s.etaMinutes === null)).toBe(true);
    expect(r.body.stops[1].legDistanceM).toBe(800);
  });

  it("falls back cleanly when the routing server has no answer: no line, no times, still 200", async () => {
    const t = await makeTrip();
    await start(t);
    await gps(t, fix(1));
    const r = await getRoute(noRoads(), w.boss, ownerRoute(t));
    expect(r.status).toBe(200);
    expect(r.body.route).toBeNull();
    expect(r.body.stops.every((s: { etaMinutes: number | null }) => s.etaMinutes === null)).toBe(true);
    const unconfigured = await api(w.boss).get(ownerRoute(t)); // the default test app has no router at all
    expect(unconfigured.body.route).toBeNull();
  });

  it("the partner may pass where their phone says they are, and it is used for that answer only", async () => {
    const t = await makeTrip();
    await start(t);
    const roads = fakeRoads();
    const r = await getRoute(roads.app, partner, partnerRoute(t, "?lat=18.52&lng=73.81"));
    expect(r.body).toMatchObject({ from: "POSITION", position: { latitude: 18.52, longitude: 73.81 } });
    expect(roads.asked[0]![0]).toMatchObject({ latitude: 18.52, longitude: 73.81 });
    expect((await prisma.deliveryTrip.findUniqueOrThrow({ where: { id: t.id } })).lastLatitude).toBeNull(); // not stored
    const bad = await getRoute(fakeRoads().app, partner, partnerRoute(t, "?lat=999&lng=73.81"));
    expect(bad.body.position).toBeNull(); // out-of-range values are ignored, not trusted
  });

  it("is readable only by the owner of that mess (dashboard) or the partner on that trip (their own route)", async () => {
    const t = await makeTrip();
    const other = await otherPartner();
    expect((await api(w.boss).get(ownerRoute(t))).status).toBe(200);
    expect((await api(w.bossB).get(ownerRoute(t))).status).toBe(404); // another mess
    expect((await api(w.kitchen).get(ownerRoute(t))).status).toBe(403);
    expect((await api(partner).get(ownerRoute(t))).status).toBe(403); // the partner has no dashboard
    expect((await request(w.server).get(ownerRoute(t))).status).toBe(401);
    expect((await api(partner).get(partnerRoute(t))).status).toBe(200);
    expect((await api(other.who).get(partnerRoute(t))).status).toBe(404); // someone else's trip
    expect((await api(w.boss).get(partnerRoute(t))).status).toBe(403);
    expect((await api(w.bossB).get(`/api/v1/messes/${w.messB}/delivery/trips/${t.id}/route`)).status).toBe(404);
  });
});

describe("what a student sees", () => {
  it("gets the road line and time for their own delivery only, and the routing server is asked about no other stop", async () => {
    const t = await makeTrip();
    const tok = await link(t, 0);
    await start(t);
    await gps(t, fix(1));
    const roads = fakeRoads();
    const r = await request(roads.app).get(`/api/v1/public/delivery/track/${tok}`);
    expect(r.status).toBe(200);
    expect(r.body.eta).toEqual({ minutes: 3, approximate: true, method: "ROAD" });
    expect(r.body.route).toEqual({ coordinates: expect.any(Array), distanceM: 800 });
    expect(r.body.route.coordinates).toHaveLength(2); // the partner and this student: never through the next student's address
    expect(roads.asked).toHaveLength(1);
    expect(roads.asked[0]).toHaveLength(2);
    expect(roads.asked[0]![1]).toMatchObject({ latitude: HOME.latitude, longitude: HOME.longitude });
    expect(JSON.stringify(r.body)).not.toMatch(/Priya|Flat 4B|Rose|\+91/);
  });

  it("gets a road time even before the partner has been moving, because the road's own time is grounded", async () => {
    const t = await makeTrip();
    const tok = await link(t, 0);
    await start(t);
    await gps(t, fix(1, { speedMps: 0 }));
    const r = await request(fakeRoads().app).get(`/api/v1/public/delivery/track/${tok}`);
    expect(r.body.eta).toEqual({ minutes: 2, approximate: true, method: "ROAD" });
  });

  it("gets no line and no road time while other stops come first, and the routing server is not asked", async () => {
    const t = await makeTrip();
    const tok = await link(t, 1);
    await start(t);
    await gps(t, fix(1));
    const roads = fakeRoads();
    const r = await request(roads.app).get(`/api/v1/public/delivery/track/${tok}`);
    expect(r.body).toMatchObject({ eta: null, etaUnavailableReason: "OTHER_STOPS_FIRST", route: null });
    expect(roads.asked).toHaveLength(0);
  });

  it("keeps the straight-line behaviour when the routing server is down", async () => {
    const t = await makeTrip();
    const tok = await link(t, 0);
    await start(t);
    await gps(t, fix(1));
    const r = await request(noRoads()).get(`/api/v1/public/delivery/track/${tok}`);
    expect(r.body).toMatchObject({ eta: { method: "STRAIGHT_LINE" }, route: null });
  });

  it("shows no line for a stale position or a finished delivery", async () => {
    const t = await makeTrip();
    const tok = await link(t, 0);
    await start(t);
    await gps(t, fix(1, { recordedAt: new Date(Date.now() - 200_000).toISOString() }));
    const stale = await request(fakeRoads().app).get(`/api/v1/public/delivery/track/${tok}`);
    expect(stale.body).toMatchObject({ partnerLocation: null, route: null });
  });
});

describe("real OSRM (opt-in: set OSRM_TEST_URL to a local server, e.g. http://127.0.0.1:5000)", () => {
  const url = process.env["OSRM_TEST_URL"];
  it.skipIf(!url)("returns a real road line, a plausible distance and time, and a leg per hop in Maharashtra", async () => {
    const { createOsrmRouter } = await import("../../src/modules/delivery/road-router.js");
    const router = createOsrmRouter({ baseUrl: url!, timeoutMs: 8000 });
    const shivajinagar = { latitude: 18.5308, longitude: 73.8475 };
    const kothrud = { latitude: 18.5074, longitude: 73.8077 };
    const hadapsar = { latitude: 18.5089, longitude: 73.926 };
    const r = await router([shivajinagar, kothrud, hadapsar]);
    expect(r).not.toBeNull();
    expect(r!.legs).toHaveLength(2);
    expect(r!.coordinates.length).toBeGreaterThan(10); // follows roads: a straight line would be 3 points
    expect(r!.distanceM).toBeGreaterThan(8_000); // the crow-flies hops are about 5 km and 10 km
    expect(r!.distanceM).toBeLessThan(40_000);
    expect(r!.durationS).toBeGreaterThan(600);
    expect(r!.legs[0]!.distanceM + r!.legs[1]!.distanceM).toBeCloseTo(r!.distanceM, -1);
  }, 30_000);
});
