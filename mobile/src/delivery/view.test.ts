import type { PartnerStopView, PartnerTripView } from "@aaharvatika/shared";
import { hasPoint, nextStop, orderedStops, progress, sortTrips } from "./view";

const stop = (n: number, status: PartnerStopView["status"], lat: number | null = 18.5): PartnerStopView => ({ id: `s${n}`, studentName: `S${n}`, sequence: n, status, address: "a", latitude: lat, longitude: lat === null ? null : 73.8, instructions: null });
const trip = (stops: PartnerStopView[], status: PartnerTripView["status"] = "ACTIVE", serviceDate = "2027-01-15"): PartnerTripView => ({ id: "t", serviceDate, status, startedAt: null, endedAt: null, stops });

describe("trip view helpers", () => {
  it("orders by sequence and picks the first stop still to deliver as next", () => {
    const t = trip([stop(3, "ASSIGNED"), stop(1, "DELIVERED"), stop(2, "ASSIGNED")]);
    expect(orderedStops(t).map((s) => s.sequence)).toEqual([1, 2, 3]);
    expect(nextStop(t)?.sequence).toBe(2);
  });
  it("has no next stop when nothing is left", () => expect(nextStop(trip([stop(1, "CONFIRMED"), stop(2, "CANCELLED")]))).toBeNull());
  it("counts cancelled stops out", () => expect(progress(trip([stop(1, "DELIVERED"), stop(2, "CONFIRMED"), stop(3, "ASSIGNED"), stop(4, "CANCELLED")]))).toEqual({ done: 2, total: 3, left: 1 }));
  it("knows whether a stop can be drawn", () => {
    expect(hasPoint(stop(1, "ASSIGNED"))).toBe(true);
    expect(hasPoint(stop(1, "ASSIGNED", null))).toBe(false);
  });
  it("lists a running trip first, then planned, then finished", () => {
    const sorted = sortTrips([trip([], "COMPLETED"), trip([], "PLANNED"), trip([], "ACTIVE")]);
    expect(sorted.map((t) => t.status)).toEqual(["ACTIVE", "PLANNED", "COMPLETED"]);
  });
});
