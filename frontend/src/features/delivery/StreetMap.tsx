import type { Map as MapLibreMap, Marker } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { RouteMap, type MapPoint } from "./RouteMap";

/**
 * The owner's delivery map with real streets (MapLibre, OpenFreeMap tiles by default, no key needed). The tile provider
 * sees which area is being viewed, never the names or addresses: markers are drawn in the browser. For the owner's
 * signed-in pages only; the public tracking page keeps the sketch.
 *
 *   VITE_MAP_STYLE_URL  unset -> OpenFreeMap "liberty"; "off" -> the sketch; otherwise an https MapLibre style URL.
 *
 * Where the browser cannot draw it (no WebGL) or the streets cannot be loaded, the sketch is shown instead.
 */
const DEFAULT_STYLE = "https://tiles.openfreemap.org/styles/liberty";
const COLOR: Record<MapPoint["kind"], string> = { partner: "#c74732", stop: "#252525", done: "#27845b", you: "#a73a28" };

interface Props {
  points: MapPoint[];
  title: string;
  mapsHref?: (p: MapPoint) => string;
}

export function StreetMap(props: Props) {
  const style = import.meta.env.VITE_MAP_STYLE_URL?.trim() || DEFAULT_STYLE;
  const [failed, setFailed] = useState(false);
  if (style === "off" || failed || typeof WebGL2RenderingContext === "undefined") return <RouteMap {...props} />;
  return <Streets {...props} style={style} onFail={() => setFailed(true)} />;
}

function Streets({ points, title, mapsHref, style, onFail }: Props & { style: string; onFail: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [lib, setLib] = useState<typeof import("maplibre-gl") | null>(null);
  const [map, setMap] = useState<MapLibreMap | null>(null);
  const failRef = useRef(onFail);
  failRef.current = onFail;

  // Loaded only when a map is shown: it is large, and most screens have none.
  useEffect(() => {
    let cancelled = false;
    let made: MapLibreMap | null = null;
    void Promise.all([import("maplibre-gl"), import("maplibre-gl/dist/maplibre-gl.css")]).then(
      ([module]) => {
        if (cancelled || !box.current) return;
        const gl = (module as unknown as { default?: typeof module }).default ?? module;
        try {
          made = new gl.Map({ container: box.current, style, center: [78.96, 20.59], zoom: 4, attributionControl: { compact: false } });
        } catch {
          return failRef.current();
        }
        made.addControl(new gl.NavigationControl({ showCompass: false }));
        let loaded = false;
        made.once("load", () => (loaded = true));
        // A single missing tile is not a failure; a style that never loads is.
        made.on("error", () => (loaded || made?.isStyleLoaded() ? undefined : failRef.current()));
        setLib(gl);
        setMap(made);
      },
      () => failRef.current(),
    );
    return () => {
      cancelled = true;
      made?.remove();
      setMap(null);
    };
  }, [style]);

  useEffect(() => {
    if (!map || !lib) return;
    const markers: Marker[] = points.map((p) => {
      const el = document.createElement(mapsHref ? "a" : "div");
      if (el instanceof HTMLAnchorElement) {
        el.href = mapsHref!(p);
        el.target = "_blank";
        el.rel = "noreferrer noopener";
      }
      el.textContent = p.label;
      el.style.cssText = `background:${COLOR[p.kind]};color:#fff;font:600 12px/1.2 system-ui,sans-serif;padding:5px 9px;border-radius:999px;border:2px solid #fff;box-shadow:0 1px 4px rgb(0 0 0/.35);white-space:nowrap;opacity:${p.faded ? 0.6 : 1};z-index:${p.kind === "partner" ? 2 : 1}`;
      return new lib.Marker({ element: el }).setLngLat([p.longitude, p.latitude]).addTo(map);
    });
    return () => markers.forEach((m) => m.remove());
  }, [map, lib, points, mapsHref]);

  // Re-frame only when something actually moved, so a refresh does not undo the person's panning or zooming.
  const positions = points.map((p) => `${p.longitude},${p.latitude}`).join(";");
  useEffect(() => {
    if (!map || !lib || points.length === 0) return;
    const bounds = new lib.LngLatBounds();
    for (const p of points) bounds.extend([p.longitude, p.latitude]);
    map.fitBounds(bounds, { padding: 60, maxZoom: 16, duration: 600 });
  }, [map, lib, positions]);

  return (
    <figure className="space-y-2">
      <div ref={box} role="region" aria-label={title} className="h-96 w-full overflow-hidden rounded-xl border border-line" />
      <figcaption className="text-xs text-slate-600">Tap a marker to open it in your maps app.</figcaption>
    </figure>
  );
}
