import { DEFAULT_STYLE_URL, resolveMapSource, resolveOsrmUrl } from "./map-config";
import { fetchRoute, formatAgo, parseRoute, roundCoord, routeCaption, routeTimes, routeUrl } from "./routing";

describe("map source", () => {
  it("defaults to OpenFreeMap, which needs no key", () => expect(resolveMapSource(undefined)).toEqual({ kind: "style", url: DEFAULT_STYLE_URL, custom: false }));
  it("is OSM-based and not the public OSM tile server or a Google/Mapbox service", () => {
    expect(DEFAULT_STYLE_URL).toMatch(/^https:\/\/tiles\.openfreemap\.org\//);
    expect(DEFAULT_STYLE_URL).not.toMatch(/openstreetmap|google|mapbox/i);
  });
  it("takes a configured https style", () => expect(resolveMapSource(" https://tiles.example.org/style.json ")).toEqual({ kind: "style", url: "https://tiles.example.org/style.json", custom: true }));
  it("can be switched off", () => expect(resolveMapSource("OFF")).toEqual({ kind: "off" }));
  it("refuses a plain-http style and falls back to the default", () => expect(resolveMapSource("http://x.test/style.json")).toMatchObject({ url: DEFAULT_STYLE_URL, custom: false }));
});

describe("routing config", () => {
  it("is off unless set", () => {
    expect(resolveOsrmUrl(undefined)).toBeNull();
    expect(resolveOsrmUrl("  ")).toBeNull();
    expect(resolveOsrmUrl("nonsense")).toBeNull();
  });
  it("trims trailing slashes", () => expect(resolveOsrmUrl("https://osrm.example.org//")).toBe("https://osrm.example.org"));
});

const ok = { code: "Ok", routes: [{ distance: 1200.5, duration: 240, geometry: { type: "LineString", coordinates: [[73.8, 18.5], [73.81, 18.51]] } }] };
describe("OSRM route", () => {
  it("parses a route", () => expect(parseRoute(ok)).toEqual({ coordinates: [[73.8, 18.5], [73.81, 18.51]], distanceM: 1200.5, durationS: 240, legs: [] }));
  it.each([null, {}, { code: "NoRoute" }, { code: "Ok", routes: [] }, { code: "Ok", routes: [{ distance: 1, duration: 1, geometry: { type: "Point", coordinates: [] } }] }, { code: "Ok", routes: [{ distance: 1, duration: 1, geometry: { type: "LineString", coordinates: [[1, 2], ["x", 3]] } }] }])("rejects %j", (b) => expect(parseRoute(b)).toBeNull());
  it("asks lng,lat pairs in order", () => expect(routeUrl("https://o.test/", [[73.8, 18.5], [73.9, 18.6]])).toBe("https://o.test/route/v1/driving/73.8,18.5;73.9,18.6?overview=full&geometries=geojson&steps=false"));
  it("is unavailable (null) when unset, with fewer than two points, on errors and on garbage", async () => {
    const pts: [number, number][] = [[1, 2], [3, 4]];
    expect(await fetchRoute(null, pts)).toBeNull();
    expect(await fetchRoute("https://o.test", [[1, 2]])).toBeNull();
    expect(await fetchRoute("https://o.test", pts, (async () => new Response("no", { status: 500 })) as never)).toBeNull();
    expect(await fetchRoute("https://o.test", pts, (async () => { throw new Error("offline"); }) as never)).toBeNull();
    expect(await fetchRoute("https://o.test", pts, (async () => new Response("<html>")) as never)).toBeNull();
    expect(await fetchRoute("https://o.test", pts, (async () => new Response(JSON.stringify(ok))) as never)).toMatchObject({ distanceM: 1200.5 });
  });
  it("rounds to about 110 m", () => expect(roundCoord(18.51749)).toBe(18.517));
});

describe("road times", () => {
  const withLegs = { code: "Ok", routes: [{ distance: 5000, duration: 1100, legs: [{ distance: 2000, duration: 290 }, { distance: 3000, duration: 810 }], geometry: { type: "LineString", coordinates: [[73.8, 18.5], [73.81, 18.51], [73.82, 18.52]] } }] };
  it("reads each leg's distance and time", () => expect(parseRoute(withLegs)?.legs).toEqual([{ distanceM: 2000, durationS: 290 }, { distanceM: 3000, durationS: 810 }]));
  it("drops legs it cannot trust rather than showing a wrong time", () => {
    const bad = { ...withLegs, routes: [{ ...withLegs.routes[0], legs: [{ distance: 1, duration: "soon" }] }] };
    expect(parseRoute(bad)?.legs).toEqual([]);
  });
  it("gives times only when the route starts at the partner's own fresh position", () => {
    const r = parseRoute(withLegs);
    expect(routeTimes(r, true, false)).toEqual({ nextMin: 5, totalMin: 19 });
    // Without a position the route starts at the first stop: its duration leaves out the drive there, so it is no "total".
    expect(routeTimes(r, false, false)).toEqual({ nextMin: null, totalMin: null });
  });
  it("leaves the total out when the route was cut short, and everything out when there is no route", () => {
    expect(routeTimes(parseRoute(withLegs), true, true)).toEqual({ nextMin: 5, totalMin: null });
    expect(routeTimes(null, true, false)).toEqual({ nextMin: null, totalMin: null });
  });
  it("never shows less than a minute", () => expect(routeTimes({ coordinates: [], distanceM: 5, durationS: 3, legs: [{ distanceM: 5, durationS: 3 }] }, true, false)).toEqual({ nextMin: 1, totalMin: 1 }));
  it("says plainly why there is no road route", () => {
    expect(routeCaption({ configured: false, fetching: false, route: null })).toMatch(/not set up/);
    expect(routeCaption({ configured: true, fetching: true, route: null })).toMatch(/Finding/);
    expect(routeCaption({ configured: true, fetching: false, route: null })).toMatch(/unavailable right now/);
    expect(routeCaption({ configured: true, fetching: false, route: parseRoute(withLegs) })).toBe("Road route about 5.0 km");
  });
  it("words the age of a position", () => {
    expect([0, 9, 10, 59, 60, 150, 3599, 3600, -5].map(formatAgo)).toEqual(["just now", "just now", "10 sec ago", "59 sec ago", "1 min ago", "3 min ago", "60 min ago", "over an hour ago", "just now"]);
  });
});
