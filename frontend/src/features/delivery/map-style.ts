/**
 * Where the street map comes from. NOTHING here needs an API key or a paid service. Same choice as the Android app:
 * OpenFreeMap (https://openfreemap.org), a free OpenStreetMap-based vector tile service. It states it is provided "as is"
 * with no SLA, so a business that must not depend on that sets VITE_MAP_STYLE_URL to its own MapLibre style.
 *
 *   VITE_MAP_STYLE_URL  unset -> OpenFreeMap "liberty"; "off" -> no street map (the schematic map is used instead);
 *                       otherwise an https MapLibre style JSON URL.
 * The public tile.openstreetmap.org server is NOT used: its policy does not suit a production SaaS.
 */
export const DEFAULT_STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";
export const ATTRIBUTION_TEXT = "© OpenStreetMap contributors · OpenFreeMap · OpenMapTiles";

export type MapSource = { kind: "style"; url: string; custom: boolean } | { kind: "off" };

export function resolveMapSource(env: string | undefined): MapSource {
  const v = env?.trim();
  if (!v) return { kind: "style", url: DEFAULT_STYLE_URL, custom: false };
  if (v.toLowerCase() === "off") return { kind: "off" };
  // A style fetched over plain http could be altered on the way: refuse it and use the safe default.
  if (!/^https:\/\/[^\s]+$/i.test(v)) return { kind: "style", url: DEFAULT_STYLE_URL, custom: false };
  return { kind: "style", url: v, custom: true };
}

export const mapSource = (): MapSource => resolveMapSource(import.meta.env["VITE_MAP_STYLE_URL"] as string | undefined);
