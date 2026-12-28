import type { TripRouteView } from "./route-api";

export type { LngLatTuple } from "./route-api";

/** The times the screens show, taken from the server's answer (the one ETA rule lives on the server). */
export function timesFromRoute(view: TripRouteView | null): { nextMin: number | null; totalMin: number | null } {
  if (!view || view.from !== "POSITION" || !view.route || view.stops.length === 0) return { nextMin: null, totalMin: null };
  return { nextMin: view.stops[0]?.etaMinutes ?? null, totalMin: view.truncated ? null : (view.stops[view.stops.length - 1]?.etaMinutes ?? null) };
}

/** Rounds so a partner creeping along does not re-ask the server on every fix (about 110 m cells). */
export const roundCoord = (n: number): number => Math.round(n * 1000) / 1000;

/** The one-line caption under the map, and what it honestly knows. */
export function routeCaption(i: { fetching: boolean; distanceM: number | null }): string {
  if (i.distanceM !== null) return `Road route about ${(i.distanceM / 1000).toFixed(1)} km`;
  if (i.fetching) return "Finding the road route…";
  return "Road route unavailable right now. Showing a straight-line guide, with no time estimate.";
}

/** "just now", "40 sec ago", "5 min ago", "over an hour ago" from an age in seconds. */
export function formatAgo(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 10) return "just now";
  if (s < 60) return `${s} sec ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return "over an hour ago";
}
