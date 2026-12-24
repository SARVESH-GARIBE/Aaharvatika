/**
 * Where the street map comes from. NOTHING here needs an API key or a paid service.
 *
 * Default: OpenFreeMap (https://openfreemap.org), a free OpenStreetMap-based vector tile service that states it needs
 * no key or registration and has no limit on map views. It also states it is provided "as is", with no SLA and no
 * promise to continue. For a business that must not depend on that, host your own tiles (or any MapLibre-style
 * provider you are licensed to use) and set EXPO_PUBLIC_MAP_STYLE_URL to its style URL. The public
 * tile.openstreetmap.org server is NOT used: its policy gives no guarantee, allows blocking heavy use without notice
 * and does not suit a production SaaS.
 *
 *   EXPO_PUBLIC_MAP_STYLE_URL  unset -> OpenFreeMap "liberty"; "off" -> no street map (the stop list still works);
 *                              otherwise an https MapLibre style JSON URL.
 */
export const DEFAULT_STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";

/** Shown on the map next to MapLibre's own (i) button: map data and tiles must always credit their source. */
export const ATTRIBUTION_TEXT = "© OpenStreetMap contributors · OpenFreeMap · OpenMapTiles";

export type MapSource = { kind: "style"; url: string; custom: boolean } | { kind: "off" };

/** Pure so it can be tested; the app passes process.env.EXPO_PUBLIC_MAP_STYLE_URL (Expo inlines that exact expression). */
export function resolveMapSource(env: string | undefined): MapSource {
  const v = env?.trim();
  if (!v) return { kind: "style", url: DEFAULT_STYLE_URL, custom: false };
  if (v.toLowerCase() === "off") return { kind: "off" };
  // A style fetched over plain http could be altered on the way: refuse it and use the safe default.
  if (!/^https:\/\/[^\s]+$/i.test(v)) return { kind: "style", url: DEFAULT_STYLE_URL, custom: false };
  return { kind: "style", url: v, custom: true };
}

export const mapSource = (): MapSource => resolveMapSource(process.env.EXPO_PUBLIC_MAP_STYLE_URL);

/**
 * Road routing (OSRM-compatible). Off unless EXPO_PUBLIC_OSRM_URL is set, because the public OSRM demo servers
 * forbid commercial / heavy use. Run your own OSRM (open source, uses OpenStreetMap road data) and set its https URL.
 * Note: the route request contains the partner's position and the stops' coordinates, so use a server you control.
 */
export function resolveOsrmUrl(env: string | undefined): string | null {
  const v = env?.trim().replace(/\/+$/, "");
  if (!v) return null;
  return /^https?:\/\/[^\s]+$/i.test(v) ? v : null;
}
export const osrmUrl = (): string | null => resolveOsrmUrl(process.env.EXPO_PUBLIC_OSRM_URL);
