import { DEFAULT_STYLE_URL, resolveMapSource } from "./map-config";
import type { TripRouteView } from "./route-api";
import { formatAgo, roundCoord, routeCaption, timesFromRoute } from "./routing";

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


const line: [number, number][] = [[73.8, 18.5], [73.81, 18.51]];
const view = (over: Partial<TripRouteView> = {}): TripRouteView => ({
  from: "POSITION",
  position: { latitude: 18.5, longitude: 73.8, ageSeconds: 3 },
  route: { coordinates: line, distanceM: 5000, durationS: 1100 },
  stops: [{ stopId: "a", sequence: 1, etaMinutes: 5, legDistanceM: 2000 }, { stopId: "b", sequence: 2, etaMinutes: 19, legDistanceM: 3000 }],
  truncated: false,
  ...over,
});

describe("road times (computed by the server, shown as they are)", () => {
  it("shows the next stop's time and the whole run's when the route starts at the partner's own position", () => {
    expect(timesFromRoute(view())).toEqual({ nextMin: 5, totalMin: 19 });
  });
  it("shows no time when the route starts at the first stop (no fresh position), or when there is no route", () => {
    expect(timesFromRoute(view({ from: "FIRST_STOP", position: null, stops: view().stops.map((x) => ({ ...x, etaMinutes: null })) }))).toEqual({ nextMin: null, totalMin: null });
    expect(timesFromRoute(view({ route: null }))).toEqual({ nextMin: null, totalMin: null });
    expect(timesFromRoute(null)).toEqual({ nextMin: null, totalMin: null });
  });
  it("leaves the total out when the route was cut short", () => expect(timesFromRoute(view({ truncated: true }))).toEqual({ nextMin: 5, totalMin: null }));
  it("rounds positions to about 110 m so a rider creeping along does not re-ask on every fix", () => expect(roundCoord(18.51749)).toBe(18.517));
  it("says plainly why there is no road route", () => {
    expect(routeCaption({ fetching: true, distanceM: null })).toMatch(/Finding/);
    expect(routeCaption({ fetching: false, distanceM: null })).toMatch(/unavailable right now/);
    expect(routeCaption({ fetching: false, distanceM: 5000 })).toBe("Road route about 5.0 km");
  });
  it("words the age of a position", () => {
    expect([0, 9, 10, 59, 60, 150, 3599, 3600, -5].map(formatAgo)).toEqual(["just now", "just now", "10 sec ago", "59 sec ago", "1 min ago", "3 min ago", "60 min ago", "over an hour ago", "just now"]);
  });
});
