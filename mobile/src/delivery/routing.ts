export type LngLatTuple = [number, number];
export interface RoadLeg {
  distanceM: number;
  durationS: number;
}
export interface RoadRoute {
  /** The road geometry to draw, [lng, lat] pairs. */
  coordinates: LngLatTuple[];
  distanceM: number;
  durationS: number;
  /** One per hop between consecutive points (empty when the server did not say). */
  legs: RoadLeg[];
}

/** Parses an OSRM /route response (geometries=geojson). Anything else is "no route". */
export function parseRoute(body: unknown): RoadRoute | null {
  const b = body as { code?: unknown; routes?: { distance?: unknown; duration?: unknown; legs?: unknown; geometry?: { type?: unknown; coordinates?: unknown } }[] } | null;
  if (!b || b.code !== "Ok" || !Array.isArray(b.routes) || b.routes.length === 0) return null;
  const r = b.routes[0]!;
  const coords = r.geometry?.coordinates;
  if (r.geometry?.type !== "LineString" || !Array.isArray(coords) || coords.length < 2) return null;
  const line: LngLatTuple[] = [];
  for (const c of coords) {
    if (!Array.isArray(c) || typeof c[0] !== "number" || typeof c[1] !== "number" || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) return null;
    line.push([c[0], c[1]]);
  }
  if (typeof r.distance !== "number" || typeof r.duration !== "number" || !Number.isFinite(r.distance) || !Number.isFinite(r.duration)) return null;
  const legs: RoadLeg[] = [];
  if (Array.isArray(r.legs)) {
    for (const l of r.legs as { distance?: unknown; duration?: unknown }[]) {
      if (typeof l?.distance !== "number" || typeof l?.duration !== "number" || !Number.isFinite(l.distance) || !Number.isFinite(l.duration)) return { coordinates: line, distanceM: r.distance, durationS: r.duration, legs: [] };
      legs.push({ distanceM: l.distance, durationS: l.duration });
    }
  }
  return { coordinates: line, distanceM: r.distance, durationS: r.duration, legs };
}

/** OSRM allows long coordinate lists, but a partner's trip has at most 40 stops; this keeps the URL short anyway. */
export const MAX_WAYPOINTS = 25;

export const routeUrl = (base: string, points: readonly LngLatTuple[]): string =>
  `${base.replace(/\/+$/, "")}/route/v1/driving/${points.slice(0, MAX_WAYPOINTS).map(([lng, lat]) => `${lng},${lat}`).join(";")}?overview=full&geometries=geojson&steps=false`;

/** null = the route is unavailable (not configured, offline, an error, or no road between the points). The map then draws a straight guide. */
export async function fetchRoute(base: string | null, points: readonly LngLatTuple[], fetchFn: typeof fetch = fetch, timeoutMs = 6_000): Promise<RoadRoute | null> {
  if (!base || points.length < 2) return null;
  try {
    const res = await fetchFn(routeUrl(base, points), { signal: AbortSignal.timeout(timeoutMs), headers: { Accept: "application/json" } });
    if (!res.ok) return null;
    return parseRoute(await res.json());
  } catch {
    return null;
  }
}

/** Rounds so a partner creeping along does not re-ask the routing server on every fix (about 110 m cells). */
export const roundCoord = (n: number): number => Math.round(n * 1000) / 1000;

const minutes = (seconds: number): number => Math.max(1, Math.ceil(seconds / 60));

/**
 * Road-based times from one route. `hasPosition` means the route starts at the partner's own FRESH position: only then
 * is the first leg "to the next stop" and the total "for the whole run". Without a position the route starts at the first
 * stop, so its duration leaves out the drive to that stop and is not shown as a time at all. Times come from OSRM's car
 * profile: they do not know about traffic, so the wording always says "estimate".
 * `truncated`: the route had more points than were asked for, so the total would be wrong and is left out.
 */
export function routeTimes(route: RoadRoute | null, hasPosition: boolean, truncated: boolean): { nextMin: number | null; totalMin: number | null } {
  if (!route || !hasPosition) return { nextMin: null, totalMin: null };
  const first = route.legs[0];
  return { nextMin: first ? minutes(first.durationS) : null, totalMin: truncated ? null : minutes(route.durationS) };
}

/** The one-line caption under the map, and what it honestly knows. */
export function routeCaption(i: { configured: boolean; fetching: boolean; route: RoadRoute | null }): string {
  if (i.route) return `Road route about ${(i.route.distanceM / 1000).toFixed(1)} km`;
  if (!i.configured) return "Straight-line guide. Road routes are not set up, so no road time is shown.";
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
