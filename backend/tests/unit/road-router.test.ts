import { describe, expect, it } from "vitest";
import { estimateEta } from "../../src/modules/delivery/eta.js";
import { createOsrmRouter, MAX_ROUTE_POINTS, parseOsrmRoute } from "../../src/modules/delivery/road-router.js";

const A = { latitude: 18.5174, longitude: 73.8077 };
const B = { latitude: 18.5074, longitude: 73.8077 };
const C = { latitude: 18.4974, longitude: 73.8177 };
const answer = (extra: object = {}) => ({ code: "Ok", routes: [{ distance: 2400, duration: 300, geometry: { type: "LineString", coordinates: [[73.8077, 18.5174], [73.8077, 18.5074], [73.8177, 18.4974]] }, legs: [{ distance: 1100, duration: 140 }, { distance: 1300, duration: 160 }], ...extra }] });
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

describe("OSRM route parser", () => {
  it("reads the line, distance, time and legs", () => {
    expect(parseOsrmRoute(answer())).toEqual({ coordinates: [[73.8077, 18.5174], [73.8077, 18.5074], [73.8177, 18.4974]], distanceM: 2400, durationS: 300, legs: [{ distanceM: 1100, durationS: 140 }, { distanceM: 1300, durationS: 160 }] });
  });
  it("keeps the route but drops legs it cannot read", () => {
    expect(parseOsrmRoute(answer({ legs: [{ distance: "x", duration: 1 }] }))?.legs).toEqual([]);
  });
  it.each([null, "x", {}, { code: "NoRoute", routes: [] }, { code: "Ok", routes: [] }, answer({ geometry: { type: "Point", coordinates: [1, 2] } }), answer({ geometry: { type: "LineString", coordinates: [[1, 2]] } }), answer({ geometry: { type: "LineString", coordinates: [[1, "a"], [2, 3]] } }), answer({ distance: -1 }), answer({ duration: NaN })])(
    "rejects %j",
    (b) => expect(parseOsrmRoute(b)).toBeNull(),
  );
});

describe("OSRM router", () => {
  it("sends only lng,lat pairs, asks for the road line, and returns it", async () => {
    const urls: string[] = [];
    const route = createOsrmRouter({ baseUrl: "http://osrm.test/", fetchFn: (async (u: string) => (urls.push(u), ok(answer()))) as never });
    const r = await route([A, B, C]);
    expect(r?.distanceM).toBe(2400);
    expect(urls[0]).toBe("http://osrm.test/route/v1/driving/73.8077,18.5174;73.8077,18.5074;73.8177,18.4974?overview=simplified&geometries=geojson&steps=false&alternatives=false");
  });
  it("needs at least two points and never asks more than the limit", async () => {
    const urls: string[] = [];
    const route = createOsrmRouter({ baseUrl: "http://osrm.test", fetchFn: (async (u: string) => (urls.push(u), ok(answer()))) as never });
    expect(await route([A])).toBeNull();
    expect(urls).toHaveLength(0);
    await route(Array.from({ length: 40 }, (_, i) => ({ latitude: 18 + i / 1000, longitude: 73.8 })));
    expect(urls[0]!.split("/driving/")[1]!.split("?")[0]!.split(";")).toHaveLength(MAX_ROUTE_POINTS);
  });
  it("caches an identical question briefly, re-asks later, and does not cache a failure", async () => {
    let t = 0;
    let n = 0;
    let fail = true;
    const route = createOsrmRouter({ baseUrl: "http://osrm.test", now: () => t, cacheMs: 1000, fetchFn: (async () => (++n, fail ? new Response("", { status: 503 }) : ok(answer()))) as never });
    expect(await route([A, B])).toBeNull();
    expect(await route([A, B])).toBeNull();
    expect(n).toBe(2); // the failure was not kept
    fail = false;
    expect(await route([A, B])).not.toBeNull();
    expect(await route([A, B])).not.toBeNull();
    expect(n).toBe(3);
    t = 2000;
    await route([A, B]);
    expect(n).toBe(4);
  });
  it("answers null (so callers fall back) for a network error, a timeout and nonsense", async () => {
    for (const f of [async () => { throw new TypeError("down"); }, async () => { throw new DOMException("t", "TimeoutError"); }, async () => ok({ hello: 1 }), async () => new Response("<html>", { status: 200 })]) {
      expect(await createOsrmRouter({ baseUrl: "http://osrm.test", fetchFn: f as never })([A, B])).toBeNull();
    }
  });
});

describe("one ETA rule with a road route", () => {
  const NOW = new Date("2027-01-15T10:00:00.000Z");
  const ago = (s: number) => new Date(NOW.getTime() - s * 1000);
  const input = { last: { ...A, at: ago(10) }, destination: B, isNextStop: true, now: NOW };
  const moving = (mps: number) => [{ speedMps: mps, recordedAt: ago(20) }];
  it("is never more hopeful than the road's own time", () => {
    // 3000 m at 20 m/s is 150 s, but the road alone takes 300 s
    expect(estimateEta({ ...input, recent: moving(20), road: { distanceM: 3000, durationS: 300 } })).toMatchObject({ minutes: 5, method: "ROAD" });
  });
  it("follows a slow rider when that is slower than the road", () => {
    // 3000 m at 2 m/s is 1500 s = 25 min; the road alone is 5 min
    expect(estimateEta({ ...input, recent: moving(2), road: { distanceM: 3000, durationS: 300 } })).toMatchObject({ minutes: 25, method: "ROAD" });
  });
  it("uses the road's own time when the partner has not been moving, which the straight-line fallback refuses to guess", () => {
    expect(estimateEta({ ...input, recent: [], road: { distanceM: 3000, durationS: 300 } })).toMatchObject({ minutes: 5, method: "ROAD" });
    expect(estimateEta({ ...input, recent: [] })).toMatchObject({ minutes: null, reason: "NO_RECENT_SPEED" });
  });
  it("still refuses without a fresh fix, a destination, or being next, road or not", () => {
    const road = { distanceM: 3000, durationS: 300 };
    expect(estimateEta({ ...input, recent: [], road, last: null })).toMatchObject({ reason: "NO_LOCATION" });
    expect(estimateEta({ ...input, recent: [], road, last: { ...A, at: ago(300) } })).toMatchObject({ reason: "STALE_LOCATION" });
    expect(estimateEta({ ...input, recent: [], road, destination: null })).toMatchObject({ reason: "NO_DESTINATION" });
    expect(estimateEta({ ...input, recent: [], road, isNextStop: false })).toMatchObject({ reason: "OTHER_STOPS_FIRST" });
  });
  it("says TOO_FAR beyond three hours", () => {
    expect(estimateEta({ ...input, recent: moving(10), road: { distanceM: 300_000, durationS: 20_000 } })).toMatchObject({ reason: "TOO_FAR" });
  });
});
