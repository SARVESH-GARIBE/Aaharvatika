import "maplibre-gl/dist/maplibre-gl.css";
import maplibregl, { type GeoJSONSource, type Map as MlMap, type Marker as MlMarker } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { ATTRIBUTION_TEXT, mapSource } from "./map-style";
import { RouteMap, type MapPoint } from "./RouteMap";

type LngLat = [number, number];

const COLOR: Record<MapPoint["kind"], string> = { partner: "#2f5aa8", stop: "#c74732", done: "#27845b", you: "#a73a28" };
/** If the map has not loaded in this long (no network, a blocked style, no WebGL), the schematic map is shown instead. */
const LOAD_TIMEOUT_MS = 12_000;

function markerElement(p: MapPoint): HTMLElement {
  const el = document.createElement("div");
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", p.label);
  el.title = p.label;
  el.style.cssText = `width:${p.kind === "partner" ? 22 : 26}px;height:${p.kind === "partner" ? 22 : 26}px;border-radius:9999px;background:${COLOR[p.kind]};border:3px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4);color:#fff;font:700 12px/20px system-ui,sans-serif;text-align:center;opacity:${p.faded ? 0.55 : 1}`;
  if (p.kind === "stop" || p.kind === "done") el.textContent = p.label.split(".")[0] ?? "";
  return el;
}

/**
 * The live delivery map for the Messwala dashboard: real streets (MapLibre GL, OpenStreetMap data), the delivery
 * partner, the stops, and the road route the backend computed. `line` is the road; without it a dashed straight guide
 * joins `guide` (in order) and the page says so. If the street map cannot start (no WebGL, blocked, offline) the
 * schematic map is shown instead, never a blank box. Positions move in place on each refresh; the view is only refit
 * when the set of points changes, so a refresh never snatches the map from under someone who is looking around.
 */
export function LiveMap({ points, line, guide, title, mapsHref }: { points: MapPoint[]; line: LngLat[] | null; guide: LngLat[]; title: string; mapsHref?: (p: MapPoint) => string }) {
  const source = mapSource();
  const styleUrl = source.kind === "style" ? source.url : null;
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const markers = useRef(new Map<string, MlMarker>());
  const fitted = useRef("");
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!styleUrl || !box.current) return;
    let m: MlMap;
    try {
      m = new maplibregl.Map({ container: box.current, style: styleUrl, center: [73.85, 18.52], zoom: 11, attributionControl: { compact: true } });
    } catch {
      setFailed(true);
      return;
    }
    map.current = m;
    const watchdog = setTimeout(() => setFailed(true), LOAD_TIMEOUT_MS);
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    m.on("load", () => {
      clearTimeout(watchdog);
      m.addSource("route", { type: "geojson", data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [] } } });
      m.addLayer({ id: "route-line", type: "line", source: "route", paint: { "line-color": "#c74732", "line-width": 4, "line-opacity": 0.85 }, layout: { "line-cap": "round", "line-join": "round" } });
      setReady(true);
    });
    return () => {
      clearTimeout(watchdog);
      for (const mk of markers.current.values()) mk.remove();
      markers.current.clear();
      fitted.current = "";
      m.remove();
      map.current = null;
      setReady(false);
    };
  }, [styleUrl]);

  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    // The line: the road when there is one, else a dashed straight guide.
    const coordinates = line ?? guide;
    (m.getSource("route") as GeoJSONSource | undefined)?.setData({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates } });
    m.setPaintProperty("route-line", "line-dasharray", line ? [1, 0] : [2, 2]);
    // Markers move in place; ones that went away are removed.
    const keep = new Set(points.map((p) => p.id));
    for (const [id, mk] of markers.current) {
      if (!keep.has(id)) {
        mk.remove();
        markers.current.delete(id);
      }
    }
    for (const p of points) {
      const existing = markers.current.get(p.id);
      if (existing) existing.setLngLat([p.longitude, p.latitude]);
      else markers.current.set(p.id, new maplibregl.Marker({ element: markerElement(p) }).setLngLat([p.longitude, p.latitude]).addTo(m));
    }
    const signature = points.map((p) => p.id).sort().join("|");
    if (signature !== fitted.current && points.length > 0) {
      fitted.current = signature;
      const bounds = new maplibregl.LngLatBounds();
      for (const p of points) bounds.extend([p.longitude, p.latitude]);
      if (points.length === 1) m.jumpTo({ center: [points[0]!.longitude, points[0]!.latitude], zoom: 15 });
      else m.fitBounds(bounds, { padding: 56, maxZoom: 16, duration: 0 });
    }
  }, [ready, points, line, guide]);

  if (!styleUrl || failed) {
    return (
      <div className="space-y-2">
        <RouteMap points={points} title={title} {...(mapsHref ? { mapsHref } : {})} />
        {failed ? <p className="text-xs text-slate-600">The street map could not be loaded, so a simple map is shown. The positions are the same.</p> : null}
      </div>
    );
  }
  return (
    <figure className="space-y-1">
      <div ref={box} role="region" aria-label={title} data-testid="live-map" className="h-80 w-full overflow-hidden rounded-xl border border-line" />
      <figcaption className="text-xs text-slate-600">
        {line ? "Road route (estimate, no traffic)." : "Straight-line guide: the road route is not available right now."} {ATTRIBUTION_TEXT}
      </figcaption>
    </figure>
  );
}
