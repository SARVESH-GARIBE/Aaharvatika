import { useMemo } from "react";

export interface MapPoint {
  id: string;
  label: string;
  latitude: number;
  longitude: number;
  kind: "partner" | "stop" | "done" | "you";
  /** Greyed out: not live (a last-seen position). */
  faded?: boolean;
}

const SIZE = { w: 640, h: 360, pad: 44 };
const R = 6_371_000;
const KIND: Record<MapPoint["kind"], { fill: string; ring: string }> = {
  partner: { fill: "#c74732", ring: "#ffffff" },
  stop: { fill: "#252525", ring: "#ffffff" },
  done: { fill: "#27845b", ring: "#ffffff" },
  you: { fill: "#a73a28", ring: "#ffffff" },
};

/** "320 m" / "1.4 km". */
export function formatDistance(meters: number): string {
  return meters < 1000 ? `${Math.max(10, Math.round(meters / 10) * 10)} m` : `${(meters / 1000).toFixed(meters < 10_000 ? 1 : 0)} km`;
}

/**
 * A schematic map: the points placed to scale (east-west and north-south in true proportion), with no street tiles.
 * It deliberately loads nothing from outside (no map provider sees where students live) and works offline.
 * Each point links to a full map in the person's own maps app.
 */
export function RouteMap({ points, title, mapsHref, line }: { points: MapPoint[]; title: string; mapsHref?: (p: MapPoint) => string; /** The road to draw, [longitude, latitude] pairs. Drawn to the same scale as the points; nothing is fetched. */ line?: [number, number][] | null }) {
  const layout = useMemo(() => {
    if (points.length === 0) return null;
    const lat0 = points.reduce((s, p) => s + p.latitude, 0) / points.length;
    const lng0 = points.reduce((s, p) => s + p.longitude, 0) / points.length;
    const project = (p: MapPoint) => ({ x: ((p.longitude - lng0) * Math.PI) / 180 * R * Math.cos((lat0 * Math.PI) / 180), y: ((p.latitude - lat0) * Math.PI) / 180 * R });
    const xy = points.map(project);
    const spanX = Math.max(...xy.map((p) => p.x)) - Math.min(...xy.map((p) => p.x));
    const spanY = Math.max(...xy.map((p) => p.y)) - Math.min(...xy.map((p) => p.y));
    // At least 200 m across, so one point (or two very close ones) does not fill the frame.
    const span = Math.max(spanX, spanY, 200);
    const scale = Math.min((SIZE.w - 2 * SIZE.pad) / span, (SIZE.h - 2 * SIZE.pad) / span);
    const cx = (Math.max(...xy.map((p) => p.x)) + Math.min(...xy.map((p) => p.x))) / 2;
    const cy = (Math.max(...xy.map((p) => p.y)) + Math.min(...xy.map((p) => p.y))) / 2;
    const placed = points.map((p, i) => ({ point: p, x: SIZE.w / 2 + (xy[i]!.x - cx) * scale, y: SIZE.h / 2 - (xy[i]!.y - cy) * scale }));
    // A round scale bar of about a fifth of the width.
    const target = (SIZE.w / 5) / scale;
    const steps = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 20_000, 50_000];
    const bar = [...steps].reverse().find((s) => s <= target) ?? 10;
    // The road, at the same scale. Thinned to a few hundred points: it is a picture, not a measurement.
    const every = line && line.length > 400 ? Math.ceil(line.length / 400) : 1;
    const road = (line ?? []).filter((_, i) => i % every === 0 || i === (line?.length ?? 0) - 1).map(([lng, lat]) => {
      const q = project({ id: "", label: "", kind: "stop", latitude: lat, longitude: lng });
      return `${(SIZE.w / 2 + (q.x - cx) * scale).toFixed(1)},${(SIZE.h / 2 - (q.y - cy) * scale).toFixed(1)}`;
    });
    return { placed, barMeters: bar, barPx: bar * scale, road: road.length >= 2 ? road.join(" ") : null };
  }, [points, line]);

  if (!layout) return null;
  return (
    <figure className="space-y-2">
      <svg role="img" aria-label={title} viewBox={`0 0 ${SIZE.w} ${SIZE.h}`} className="w-full rounded-xl border border-line bg-brand-50/40">
        <defs>
          <pattern id="route-grid" width="40" height="40" patternUnits="userSpaceOnUse">
            <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#ebe6e0" strokeWidth="1" />
          </pattern>
        </defs>
        <rect width={SIZE.w} height={SIZE.h} fill="url(#route-grid)" />
        {layout.road ? <polyline points={layout.road} fill="none" stroke="#c74732" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" opacity="0.85" aria-label="Road route" /> : null}
        {layout.placed.map(({ point, x, y }) => {
          const style = KIND[point.kind];
          const body = (
            <g opacity={point.faded ? 0.55 : 1}>
              {point.kind === "partner" ? <circle cx={x} cy={y} r={18} fill={style.fill} opacity={0.18} /> : null}
              <circle cx={x} cy={y} r={point.kind === "partner" ? 9 : 7} fill={style.fill} stroke={style.ring} strokeWidth={2} />
              <text x={x} y={y - 14} textAnchor="middle" fontSize="13" fontWeight="600" fill="#252525" stroke="#ffffff" strokeWidth="3" paintOrder="stroke">
                {point.label}
              </text>
            </g>
          );
          return mapsHref ? (
            <a key={point.id} href={mapsHref(point)} target="_blank" rel="noreferrer noopener">
              <title>{`${point.label}: open in Maps`}</title>
              {body}
            </a>
          ) : (
            <g key={point.id}>{body}</g>
          );
        })}
        <g transform={`translate(${SIZE.pad / 2}, ${SIZE.h - 16})`} fontSize="11" fill="#5b5b5b">
          <line x1="0" y1="0" x2={layout.barPx} y2="0" stroke="#252525" strokeWidth="2" />
          <text x={layout.barPx + 6} y="4">
            {formatDistance(layout.barMeters)}
          </text>
        </g>
        <text x={SIZE.w - 14} y="22" textAnchor="end" fontSize="12" fontWeight="600" fill="#5b5b5b">
          N ↑
        </text>
      </svg>
      <figcaption className="text-xs text-slate-600">{layout.road ? "Not a street map: the road route and positions are drawn to scale. Tap a point to open it in your maps app." : "Not a street map: positions are drawn to scale. Tap a point to open it in your maps app."}</figcaption>
    </figure>
  );
}
