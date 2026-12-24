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
}
export type EtaResult = { minutes: number; approximate: true; reason: null } | { minutes: null; approximate: true; reason: EtaUnavailableReason };

const R = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;
export function distanceMeters(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Approximate minutes to a stop, or why there is none. Never guesses: it needs a fresh fix, a destination with
 * coordinates, this being the next stop, and a recent moving speed. Distance is straight-line times a road factor.
 */
export function estimateEta(i: EtaInput): EtaResult {
  const no = (reason: EtaUnavailableReason): EtaResult => ({ minutes: null, approximate: true, reason });
  if (!i.last) return no("NO_LOCATION");
  if ((i.now.getTime() - i.last.at.getTime()) / 1000 > DELIVERY.freshLocationSeconds) return no("STALE_LOCATION");
  if (!i.destination) return no("NO_DESTINATION");
  if (!i.isNextStop) return no("OTHER_STOPS_FIRST");
  const since = i.now.getTime() - DELIVERY.etaSpeedWindowSeconds * 1000;
  const speeds = i.recent
    .filter((p) => p.speedMps !== null && p.recordedAt.getTime() >= since && p.speedMps >= DELIVERY.etaMinSpeedMps)
    .map((p) => p.speedMps as number)
    .sort((a, b) => a - b);
  if (speeds.length === 0) return no("NO_RECENT_SPEED");
  const speed = speeds[Math.floor(speeds.length / 2)]!; // median: one burst does not move it
  const meters = distanceMeters(i.last, i.destination) * DELIVERY.etaRoadFactor;
  const minutes = Math.max(1, Math.ceil(meters / speed / 60));
  if (minutes > DELIVERY.etaMaxMinutes) return no("TOO_FAR");
  return { minutes, approximate: true, reason: null };
}
