import type { LatLng } from "./osrm.js";

/**
 * Road routes from an OSRM-compatible server that WE run (see docs/GPS_ROUTING_LOCAL.md). This is the one place routes
 * come from: the Messwala dashboard, the delivery partner's phone and the student's page all get their line, distance
 * and time from the backend, so they cannot disagree and no phone needs to reach (or be given the address of) the
 * routing server. Only coordinates leave this server: no names, no ids. Any failure returns null and callers fall back.
 */
export type LngLat = [number, number];
export interface RoadLeg {
  distanceM: number;
  durationS: number;
}
export interface RoadRoute {
  /** The road to draw, [longitude, latitude] pairs (simplified by OSRM: enough for a map, small enough for a phone). */
  coordinates: LngLat[];
  distanceM: number;
  /** Free-flow driving time. OSRM knows nothing about traffic, so this is a lower bound, never a promise. */
  durationS: number;
  /** One per hop between consecutive points; empty when the server did not say. */
  legs: RoadLeg[];
}
export type RoadRouter = (points: readonly LatLng[]) => Promise<RoadRoute | null>;

/** OSRM allows long lists, but a trip has at most 40 stops; this keeps the request short anyway. */
export const MAX_ROUTE_POINTS = 25;

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

/** Parses an OSRM /route answer (geometries=geojson). Anything else is "no route". */
export function parseOsrmRoute(body: unknown): RoadRoute | null {
  const b = body as { code?: unknown; routes?: { distance?: unknown; duration?: unknown; legs?: unknown; geometry?: { type?: unknown; coordinates?: unknown } }[] } | null;
  if (!b || b.code !== "Ok" || !Array.isArray(b.routes) || b.routes.length === 0) return null;
  const r = b.routes[0]!;
  const coords = r.geometry?.coordinates;
  if (r.geometry?.type !== "LineString" || !Array.isArray(coords) || coords.length < 2) return null;
  const line: LngLat[] = [];
  for (const c of coords) {
    if (!Array.isArray(c) || !finite(c[0]) || !finite(c[1])) return null;
    line.push([c[0], c[1]]);
  }
  if (!finite(r.distance) || !finite(r.duration) || r.distance < 0 || r.duration < 0) return null;
  const legs: RoadLeg[] = [];
  if (Array.isArray(r.legs)) {
    for (const l of r.legs as { distance?: unknown; duration?: unknown }[]) {
      if (!finite(l?.distance) || !finite(l?.duration)) return { coordinates: line, distanceM: r.distance, durationS: r.duration, legs: [] };
      legs.push({ distanceM: l.distance, durationS: l.duration });
    }
  }
  return { coordinates: line, distanceM: r.distance, durationS: r.duration, legs };
}

export interface RouterOptions {
  baseUrl: string;
  timeoutMs?: number;
  /** An identical question is answered once per this long, so a class of students opening their pages is one request. */
  cacheMs?: number;
  fetchFn?: typeof fetch;
  now?: () => number;
}

const key = (points: readonly LatLng[]) => points.map((p) => `${p.latitude.toFixed(4)},${p.longitude.toFixed(4)}`).join(";");

export function createOsrmRouter(options: RouterOptions): RoadRouter {
  const base = options.baseUrl.replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? 2_500;
  const cacheMs = options.cacheMs ?? 20_000;
  const doFetch = options.fetchFn ?? fetch;
  const now = options.now ?? Date.now;
  const cache = new Map<string, { at: number; value: Promise<RoadRoute | null> }>();

  return async (all) => {
    const points = all.slice(0, MAX_ROUTE_POINTS);
    if (points.length < 2) return null;
    const k = key(points);
    const hit = cache.get(k);
    if (hit && now() - hit.at < cacheMs) return hit.value;
    const value = (async (): Promise<RoadRoute | null> => {
      const path = points.map((p) => `${p.longitude},${p.latitude}`).join(";");
      try {
        const res = await doFetch(`${base}/route/v1/driving/${path}?overview=simplified&geometries=geojson&steps=false&alternatives=false`, {
          signal: AbortSignal.timeout(timeoutMs),
          headers: { Accept: "application/json", "User-Agent": "AaharVatika-backend/1.0" },
        });
        if (!res.ok) return null;
        return parseOsrmRoute(await res.json());
      } catch {
        return null;
      }
    })();
    cache.set(k, { at: now(), value });
    // A failure must not stick: forget it so the next request retries.
    void value.then((v) => {
      if (v === null && cache.get(k)?.value === value) cache.delete(k);
    });
    if (cache.size > 500) for (const [old, entry] of cache) if (now() - entry.at >= cacheMs) cache.delete(old);
    return value;
  };
}
