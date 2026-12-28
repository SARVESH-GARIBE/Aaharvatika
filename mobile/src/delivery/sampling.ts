import type { RawFix } from "./location-queue";

/**
 * How often the phone asks the GPS for a position.
 *
 *  - "moving": every 10 s, as before. The delivery partner is driving, so the live map and the arrival time need it.
 *  - "stationary": every 30 s. The partner is waiting (a gate, a handover, traffic): the position does not change, so asking
 *    often only costs battery. It is NOT slower than the server's "still live" limit (120 s), so students keep seeing a live
 *    partner, with room for two missed fixes.
 *
 * Neither profile uses a distance filter. The old 15 m filter meant a partner who stood still sent NOTHING, so after two
 * minutes the students were told the position was not live. A steady heartbeat fixes that, and the slower one saves battery.
 */
export type SamplingProfile = "moving" | "stationary";

export const PROFILE_OPTIONS: Record<SamplingProfile, { timeInterval: number; distanceInterval: number }> = {
  moving: { timeInterval: 10_000, distanceInterval: 0 },
  stationary: { timeInterval: 30_000, distanceInterval: 0 },
};

/** Where the partner last "settled", and the profile chosen and the one the system was last told about. */
export interface SamplingState {
  profile: SamplingProfile;
  /** The profile last passed to the location service. Differs from `profile` until the change has been applied. */
  applied: SamplingProfile;
  anchor: { latitude: number; longitude: number; at: number } | null;
}

export const initialSampling = (): SamplingState => ({ profile: "moving", applied: "moving", anchor: null });

/** Still for this long, close to the anchor, before the slower profile is chosen. */
export const SETTLE_MS = 45_000;
/** Movement beyond this (or the fix's own accuracy, if worse) counts as moving. GPS jitter alone must not. */
export const MOVE_METERS = 30;
/** At or above this speed (m/s, about 5 km/h) the partner is moving whatever the distance says. */
export const MOVE_SPEED_MPS = 1.5;

export function metersBetween(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Updates the sampling choice from the newest fix. Pure.
 * Moving fast or far from where they settled: "moving" at once (a late switch would blur the route). Quiet for SETTLE_MS: "stationary".
 */
export function nextSampling(state: SamplingState, fixes: readonly RawFix[]): SamplingState {
  const usable = fixes.filter((f) => Number.isFinite(f.timestamp) && Number.isFinite(f.latitude) && Number.isFinite(f.longitude));
  const f = usable.sort((a, b) => b.timestamp - a.timestamp)[0];
  if (!f) return state;
  const speed = typeof f.speed === "number" && f.speed >= 0 ? f.speed : null;
  const slack = Math.max(MOVE_METERS, typeof f.accuracy === "number" && Number.isFinite(f.accuracy) ? f.accuracy : 0);
  const anchor = state.anchor;
  const moved = !anchor || metersBetween(anchor, f) > slack || (speed !== null && speed >= MOVE_SPEED_MPS);
  if (moved) return { ...state, profile: "moving", anchor: { latitude: f.latitude, longitude: f.longitude, at: f.timestamp } };
  return { ...state, profile: f.timestamp - anchor.at >= SETTLE_MS ? "stationary" : state.profile };
}
