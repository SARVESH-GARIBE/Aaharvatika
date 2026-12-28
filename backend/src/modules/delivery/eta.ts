import { DELIVERY, type EtaUnavailableReason } from "@aaharvatika/shared";

export interface EtaInput {
  /** The partner's newest accepted fix. */
  last: { latitude: number; longitude: number; at: Date } | null;
  destination: { latitude: number; longitude: number } | null;
  /** Recent fixes (any order), used only for speed. */
  recent: { speedMps: number | null; recordedAt: Date }[];
  /** True only when this is the partner's next undelivered stop (else the straight line says nothing about the route). */
  isNextStop: boolean;
  now: Date;
  /** Road distance (m) from a routing server, when one answered. Absent: straight line times the road factor. */
  roadDistanceMeters?: number | null;
  /** The full road answer (distance and free-flow time). When present it is the preferred basis, see estimateEta. */
  road?: { distanceM: number; durationS: number } | null;
}
export type EtaMethod = "ROAD" | "STRAIGHT_LINE";
export type EtaResult = { minutes: number; approximate: true; reason: null; method: EtaMethod } | { minutes: null; approximate: true; reason: EtaUnavailableReason };

const R = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;
export function distanceMeters(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The median of the partner's recent MOVING speeds (m/s), or null when they have not been moving. One burst does not move it. */
export function recentMovingSpeed(recent: { speedMps: number | null; recordedAt: Date }[], now: Date): number | null {
  const since = now.getTime() - DELIVERY.etaSpeedWindowSeconds * 1000;
  const speeds = recent
    .filter((p) => p.speedMps !== null && p.recordedAt.getTime() >= since && p.speedMps >= DELIVERY.etaMinSpeedMps)
    .map((p) => p.speedMps as number)
    .sort((a, b) => a - b);
  return speeds.length ? speeds[Math.floor(speeds.length / 2)]! : null;
}

/**
 * Approximate minutes to a stop, or why there is none. Never guesses: it needs a fresh fix, a destination with
 * coordinates and this being the next stop.
 *
 * ONE rule, used by every screen (the server computes it; the clients only show it):
 *  - with a road route: the LONGER of the road's free-flow time and the road distance at the partner's own recent
 *    moving speed. So it is never more hopeful than the road allows, and it follows a slow rider. With no recent speed
 *    (a partner who has not started moving) the road's own time is used;
 *  - without a road route: the straight line times a road factor at the partner's recent moving speed, and no estimate at
 *    all when there is no recent speed (nothing grounded to base it on).
 */
export function estimateEta(i: EtaInput): EtaResult {
  const no = (reason: EtaUnavailableReason): EtaResult => ({ minutes: null, approximate: true, reason });
  if (!i.last) return no("NO_LOCATION");
  if ((i.now.getTime() - i.last.at.getTime()) / 1000 > DELIVERY.freshLocationSeconds) return no("STALE_LOCATION");
  if (!i.destination) return no("NO_DESTINATION");
  if (!i.isNextStop) return no("OTHER_STOPS_FIRST");
  const speed = recentMovingSpeed(i.recent, i.now);
  let minutes: number;
  let method: EtaMethod;
  if (i.road) {
    const byRoad = Math.ceil(i.road.durationS / 60);
    const bySpeed = speed !== null ? Math.ceil(i.road.distanceM / speed / 60) : 0;
    minutes = Math.max(1, byRoad, bySpeed);
    method = "ROAD";
  } else {
    if (speed === null) return no("NO_RECENT_SPEED");
    const road = i.roadDistanceMeters ?? null;
    const meters = road !== null ? road : distanceMeters(i.last, i.destination) * DELIVERY.etaRoadFactor;
    minutes = Math.max(1, Math.ceil(meters / speed / 60));
    method = road !== null ? "ROAD" : "STRAIGHT_LINE";
  }
  if (minutes > DELIVERY.etaMaxMinutes) return no("TOO_FAR");
  return { minutes, approximate: true, reason: null, method };
}
