export type LngLatTuple = [number, number];
export interface RoadRoute {
  /** The road geometry to draw, [lng, lat] pairs. */
  coordinates: LngLatTuple[];
  distanceM: number;
  durationS: number;
}

/** Parses an OSRM /route response (geometries=geojson). Anything else is "no route". */
export function parseRoute(body: unknown): RoadRoute | null {
  const b = body as { code?: unknown; routes?: { distance?: unknown; duration?: unknown; geometry?: { type?: unknown; coordinates?: unknown } }[] } | null;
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
  return { coordinates: line, distanceM: r.distance, durationS: r.duration };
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
