import { describe, expect, it } from "vitest";
import { createLocalHub } from "../../src/modules/notifications/hub.js";
import { distanceMeters, estimateEta, type EtaInput } from "../../src/modules/delivery/eta.js";

const NOW = new Date("2027-01-15T10:00:00.000Z");
const ago = (s: number) => new Date(NOW.getTime() - s * 1000);
const DEST = { latitude: 18.5074, longitude: 73.8077 };
const NEAR = { latitude: 18.5174, longitude: 73.8077, at: ago(10) }; // about 1.1 km north
const MOVING = [{ speedMps: 5, recordedAt: ago(20) }, { speedMps: 5, recordedAt: ago(40) }];
const base = { last: NEAR, destination: DEST, recent: MOVING, isNextStop: true, now: NOW };

describe("approximate ETA", () => {
  it("measures real distances", () => {
    expect(Math.round(distanceMeters(NEAR, DEST))).toBeGreaterThan(1100);
    expect(Math.round(distanceMeters(NEAR, DEST))).toBeLessThan(1120);
  });

  it("gives whole minutes from distance × road factor ÷ recent speed, and always says approximate", () => {
    const r = estimateEta(base);
    expect(r).toEqual({ minutes: 5, approximate: true, reason: null, method: "STRAIGHT_LINE" }); // 1112 m × 1.3 ÷ 5 m/s ≈ 289 s
  });

  it("uses the median speed, so one burst does not move it", () => {
    const r = estimateEta({ ...base, recent: [...MOVING, { speedMps: 40, recordedAt: ago(5) }] });
    expect(r.minutes).toBe(5);
  });

  it.each<[string, Partial<EtaInput>, string]>([
    ["no fix yet", { last: null }, "NO_LOCATION"],
    ["a stale fix", { last: { ...NEAR, at: ago(121) } }, "STALE_LOCATION"],
    ["no destination coordinates", { destination: null }, "NO_DESTINATION"],
    ["other stops first", { isNextStop: false }, "OTHER_STOPS_FIRST"],
    ["no speed reported", { recent: [{ speedMps: null, recordedAt: ago(10) }] }, "NO_RECENT_SPEED"],
    ["only a stopped vehicle", { recent: [{ speedMps: 0, recordedAt: ago(10) }] }, "NO_RECENT_SPEED"],
    ["only old speeds", { recent: [{ speedMps: 6, recordedAt: ago(900) }] }, "NO_RECENT_SPEED"],
    ["too far away", { last: { latitude: 28.6, longitude: 77.2, at: ago(5) } }, "TOO_FAR"],
  ])("has no ETA with %s", (_n, patch, reason) => {
    expect(estimateEta({ ...base, ...patch })).toEqual({ minutes: null, approximate: true, reason });
  });

  it("keeps a fix exactly at the freshness limit, and drops one a second later", () => {
    expect(estimateEta({ ...base, last: { ...NEAR, at: ago(120) } }).minutes).not.toBeNull();
    expect(estimateEta({ ...base, last: { ...NEAR, at: ago(121) } }).minutes).toBeNull();
  });
});

describe("delivery event on the live hub", () => {
  it("fans a delivery payload out to that mess and audience only, with its kind", () => {
    const hub = createLocalHub();
    const got: [string | null, string | undefined][] = [];
    const other: unknown[] = [];
    hub.subscribe("mess-a", "MESSWALA", (id, kind) => got.push([id, kind]));
    hub.subscribe("mess-b", "MESSWALA", (id) => other.push(id));
    hub.subscribe("mess-a", "KITCHEN_STAFF", (id) => other.push(id));
    hub.deliver(JSON.stringify({ messId: "mess-a", audience: "MESSWALA", id: "trip-1", kind: "delivery" }));
    hub.deliver(JSON.stringify({ messId: "mess-a", audience: "MESSWALA", id: "x", kind: "unknown-kind" }));
    expect(got).toEqual([["trip-1", "delivery"], ["x", undefined]]);
    expect(other).toEqual([]);
  });
});

describe("road distance", () => {
  it("uses the road distance instead of straight line × factor, still ÷ the recent speed", () => {
    // 3000 m ÷ 5 m/s = 600 s = 10 min
    expect(estimateEta({ ...base, roadDistanceMeters: 3000 })).toEqual({ minutes: 10, approximate: true, reason: null, method: "ROAD" });
  });
  it("ignores a missing road distance", () => {
    expect(estimateEta({ ...base, roadDistanceMeters: null })).toMatchObject({ minutes: 5, method: "STRAIGHT_LINE" });
  });
  it("never invents an ETA the straight-line rules refuse", () => {
    expect(estimateEta({ ...base, last: null, roadDistanceMeters: 100 })).toEqual({ minutes: null, approximate: true, reason: "NO_LOCATION" });
    expect(estimateEta({ ...base, isNextStop: false, roadDistanceMeters: 100 })).toMatchObject({ minutes: null, reason: "OTHER_STOPS_FIRST" });
  });
  it("is too far when the road is very long", () => {
    expect(estimateEta({ ...base, roadDistanceMeters: 500_000 })).toMatchObject({ minutes: null, reason: "TOO_FAR" });
  });
});
