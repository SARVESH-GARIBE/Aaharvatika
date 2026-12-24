/**
 * Road distance from an OSRM-compatible routing server (https://project-osrm.org), used only to make the student's
 * arrival estimate more honest than "straight line times 1.3". It is OPTIONAL and OFF unless OSRM_BASE_URL is set.
 *
 * Why there is no built-in default server: the public OSRM demo server is limited to "reasonable, non-commercial use,
 * 1 request per second, no guarantees", and routing.openstreetmap.de (FOSSGIS) allows 1 request per second and no heavy
 * use. Neither is a basis for a SaaS. Point OSRM_BASE_URL at an OSRM you run (the engine is open source; the road
 * data is OpenStreetMap, ODbL) or at a hosted OSRM-compatible service you have the right to use.
 *
 * Only a distance leaves this server: two coordinates, no names, no ids. Any failure (timeout, error, no route,
 * a malformed answer) returns null and the caller keeps the straight-line estimate.
 */
export interface LatLng {
  latitude: number;
  longitude: number;
}
export type RoadDistance = (from: LatLng, to: LatLng) => Promise<number | null>;

/** Metres of the first route in an OSRM /route response, or null if it is not a usable answer. */
export function parseOsrmDistance(body: unknown): number | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as { code?: unknown; routes?: unknown };
  if (b.code !== "Ok" || !Array.isArray(b.routes) || b.routes.length === 0) return null;
  const d = (b.routes[0] as { distance?: unknown } | undefined)?.distance;
  return typeof d === "number" && Number.isFinite(d) && d >= 0 ? d : null;
}

export interface OsrmOptions {
  baseUrl: string;
  timeoutMs?: number;
  /** Cached answers are reused for this long: a whole class opening their pages must not become a hundred requests. */
  cacheMs?: number;
  fetchFn?: typeof fetch;
  now?: () => number;
}

/** Coordinates are rounded to 4 decimals (about 11 m) for the cache key only; the request uses the exact values. */
const key = (a: LatLng, b: LatLng) => [a.latitude, a.longitude, b.latitude, b.longitude].map((n) => n.toFixed(4)).join(",");

export function createOsrmClient(options: OsrmOptions): RoadDistance {
  const base = options.baseUrl.replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? 2_500;
  const cacheMs = options.cacheMs ?? 30_000;
  const doFetch = options.fetchFn ?? fetch;
  const now = options.now ?? Date.now;
  const cache = new Map<string, { at: number; value: Promise<number | null> }>();

  return async (from, to) => {
    const k = key(from, to);
    const hit = cache.get(k);
    // The same in-flight or recent question is answered once (a failed answer is not kept long: see below).
    if (hit && now() - hit.at < cacheMs) return hit.value;
    const value = (async (): Promise<number | null> => {
      const url = `${base}/route/v1/driving/${from.longitude},${from.latitude};${to.longitude},${to.latitude}?overview=false&alternatives=false&steps=false`;
      try {
        const res = await doFetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { Accept: "application/json", "User-Agent": "AaharVatika-backend/1.0" } });
        if (!res.ok) return null;
        return parseOsrmDistance(await res.json());
      } catch {
        return null;
      }
    })();
    cache.set(k, { at: now(), value });
    // A failure must not stick for the whole window: forget it so the next student's page retries.
    void value.then((v) => {
      if (v === null && cache.get(k)?.value === value) cache.delete(k);
    });
    if (cache.size > 500) for (const [old, entry] of cache) if (now() - entry.at >= cacheMs) cache.delete(old);
    return value;
  };
}
