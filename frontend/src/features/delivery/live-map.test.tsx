import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeMarker, mapLog, resetMapFake } from "../../test/maplibre-fake";
import { LiveMap } from "./LiveMap";
import { DEFAULT_STYLE_URL, resolveMapSource } from "./map-style";
import type { MapPoint } from "./RouteMap";

vi.mock("maplibre-gl", () => import("../../test/maplibre-fake").then((m) => m.maplibreFake));
vi.mock("maplibre-gl/dist/maplibre-gl.css", () => ({}));

const P = (id: string, kind: MapPoint["kind"], lat: number, lng: number, label = id): MapPoint => ({ id, label, kind, latitude: lat, longitude: lng });
const partner = P("partner", "partner", 18.52, 73.85, "Sunil");
const stop1 = P("s1", "stop", 18.53, 73.86, "1. Ravi");
const flush = () => act(async () => { await Promise.resolve(); });

beforeEach(() => resetMapFake());
afterEach(() => vi.useRealTimers());

describe("the street map source", () => {
  it("defaults to OpenFreeMap, can be turned off, takes only https, and falls back otherwise", () => {
    expect(resolveMapSource(undefined)).toEqual({ kind: "style", url: DEFAULT_STYLE_URL, custom: false });
    expect(resolveMapSource("  ")).toEqual({ kind: "style", url: DEFAULT_STYLE_URL, custom: false });
    expect(resolveMapSource("OFF")).toEqual({ kind: "off" });
    expect(resolveMapSource("https://tiles.example.org/style.json")).toEqual({ kind: "style", url: "https://tiles.example.org/style.json", custom: true });
    expect(resolveMapSource("http://tiles.example.org/style.json")).toEqual({ kind: "style", url: DEFAULT_STYLE_URL, custom: false });
    expect(resolveMapSource("javascript:alert(1)")).toEqual({ kind: "style", url: DEFAULT_STYLE_URL, custom: false });
  });
});

describe("the live map", () => {
  it("draws the road, the partner and the stops, and says the road is an estimate", async () => {
    render(<LiveMap points={[partner, stop1]} line={[[73.85, 18.52], [73.855, 18.525], [73.86, 18.53]]} guide={[]} title="Delivery partner and stops" />);
    await flush();
    const m = mapLog.maps[0]!;
    expect(m.opts["style"]).toBe(DEFAULT_STYLE_URL);
    expect((m.sources.get("route")!.data as { geometry: { coordinates: unknown[] } }).geometry.coordinates).toHaveLength(3);
    expect(m.paint["line-dasharray"]).toEqual([1, 0]);
    expect(FakeMarker.all).toHaveLength(2);
    expect(screen.getByText(/Road route \(estimate, no traffic\)/)).toBeTruthy();
    expect(screen.getByText(/OpenStreetMap contributors/)).toBeTruthy();
  });

  it("without a road, draws a dashed straight guide and says so", async () => {
    render(<LiveMap points={[partner, stop1]} line={null} guide={[[73.85, 18.52], [73.86, 18.53]]} title="Map" />);
    await flush();
    const m = mapLog.maps[0]!;
    expect(m.paint["line-dasharray"]).toEqual([2, 2]);
    expect((m.sources.get("route")!.data as { geometry: { coordinates: unknown[] } }).geometry.coordinates).toHaveLength(2);
    expect(screen.getByText(/Straight-line guide: the road route is not available/)).toBeTruthy();
  });

  it("moves the partner in place on a refresh, and does not snatch the view", async () => {
    const { rerender } = render(<LiveMap points={[partner, stop1]} line={null} guide={[]} title="Map" />);
    await flush();
    const m = mapLog.maps[0]!;
    expect(m.fits).toBe(1);
    rerender(<LiveMap points={[{ ...partner, latitude: 18.521, longitude: 73.851 }, stop1]} line={null} guide={[]} title="Map" />);
    await flush();
    expect(FakeMarker.all).toHaveLength(2);
    expect(FakeMarker.all.find((k) => k.opts.element.getAttribute("aria-label") === "Sunil")!.lngLat).toEqual([73.851, 18.521]);
    expect(m.fits).toBe(1);
    // A different set of points does refit.
    rerender(<LiveMap points={[partner, stop1, P("s2", "stop", 18.54, 73.87, "2. Priya")]} line={null} guide={[]} title="Map" />);
    await flush();
    expect(m.fits).toBe(2);
  });

  it("removes a marker whose point went away, and the map itself on unmount", async () => {
    const { rerender, unmount } = render(<LiveMap points={[partner, stop1]} line={null} guide={[]} title="Map" />);
    await flush();
    rerender(<LiveMap points={[partner]} line={null} guide={[]} title="Map" />);
    await flush();
    expect(FakeMarker.all.filter((k) => k.removed)).toHaveLength(1);
    unmount();
    expect(mapLog.maps[0]!.removed).toBe(true);
  });

  it("shows the simple map instead when the street map cannot start", async () => {
    mapLog.mode = "throws";
    render(<LiveMap points={[partner, stop1]} line={null} guide={[]} title="Delivery partner and stops" />);
    await flush();
    expect(screen.getByRole("img", { name: "Delivery partner and stops" })).toBeTruthy();
    expect(screen.getByText(/street map could not be loaded/)).toBeTruthy();
  });

  it("shows the simple map when the street map never finishes loading", async () => {
    vi.useFakeTimers();
    mapLog.mode = "never-loads";
    render(<LiveMap points={[partner, stop1]} line={null} guide={[]} title="Delivery partner and stops" />);
    expect(screen.queryByText(/street map could not be loaded/)).toBeNull();
    await act(async () => { vi.advanceTimersByTime(13_000); });
    expect(screen.getByText(/street map could not be loaded/)).toBeTruthy();
    expect(screen.getByRole("img", { name: "Delivery partner and stops" })).toBeTruthy();
  });
});
