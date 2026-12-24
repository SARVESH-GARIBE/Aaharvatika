import { DEFAULT_STYLE_URL, resolveMapSource, resolveOsrmUrl } from "./map-config";
import { fetchRoute, parseRoute, roundCoord, routeUrl } from "./routing";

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
  it("parses a route", () => expect(parseRoute(ok)).toEqual({ coordinates: [[73.8, 18.5], [73.81, 18.51]], distanceM: 1200.5, durationS: 240 }));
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
