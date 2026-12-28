
/** A MapLibre stand-in for jsdom (which has no WebGL). `mode` picks how the "map" behaves, so both paths are testable. */
export const mapLog = { maps: [] as FakeMap[], mode: "ok" as "ok" | "throws" | "never-loads" };

export class FakeMap {
  handlers: Record<string, () => void> = {};
  sources = new Map<string, { data: unknown }>();
  paint: Record<string, unknown> = {};
  fits = 0;
  jumps = 0;
  removed = false;
  constructor(public opts: Record<string, unknown>) {
    if (mapLog.mode === "throws") throw new Error("WebGL is not supported");
    mapLog.maps.push(this);
  }
  on(ev: string, fn: () => void) {
    this.handlers[ev] = fn;
    if (ev === "load" && mapLog.mode === "ok") queueMicrotask(fn);
  }
  addControl() {}
  addSource(id: string, s: { data: unknown }) { this.sources.set(id, { data: s.data }); }
  addLayer() {}
  getSource(id: string) { const s = this.sources.get(id); return s ? { setData: (d: unknown) => { s.data = d; } } : undefined; }
  setPaintProperty(_l: string, k: string, v: unknown) { this.paint[k] = v; }
  fitBounds() { this.fits++; }
  jumpTo() { this.jumps++; }
  remove() { this.removed = true; }
}
export class FakeMarker {
  static all: FakeMarker[] = [];
  lngLat: [number, number] = [0, 0];
  removed = false;
  constructor(public opts: { element: HTMLElement }) { FakeMarker.all.push(this); }
  setLngLat(l: [number, number]) { this.lngLat = l; return this; }
  addTo() { return this; }
  remove() { this.removed = true; }
}
class FakeBounds { extend() { return this; } }
class FakeNav {}

export const maplibreFake = { default: { Map: FakeMap, Marker: FakeMarker, LngLatBounds: FakeBounds, NavigationControl: FakeNav } };
export const resetMapFake = () => { mapLog.maps = []; mapLog.mode = "ok"; FakeMarker.all = []; };
