import { useQuery } from "@tanstack/react-query";
import { Camera, GeoJSONSource, Layer, Map, Marker } from "@maplibre/maplibre-react-native";
import { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Feature, LineString } from "geojson";
import type { PartnerTripView } from "@aaharvatika/shared";
import { colors, radius, space, type as t } from "../ui/theme";
import { ATTRIBUTION_TEXT, mapSource, osrmUrl } from "./map-config";
import { fetchRoute, roundCoord, type LngLatTuple } from "./routing";
import { hasPoint, isPending, orderedStops } from "./view";

export interface Position {
  latitude: number;
  longitude: number;
}

const PADDING = { top: 32, right: 32, bottom: 32, left: 32 };

/**
 * The trip on a real street map: the partner's own position, the stops that still need a delivery (numbered, in
 * order) and the route between them. The route follows roads when a routing server is configured; otherwise it is a
 * dashed straight guide and the caption says so. The map is a help, never the only way to see the stops: the list
 * under it carries the same information.
 */
export function TripMap({ trip, position, height = 260, positionLabel = "Your position", follow = false }: { trip: PartnerTripView; position: Position | null; height?: number; positionLabel?: string; follow?: boolean }) {
  const source = mapSource();
  const stops = useMemo(() => orderedStops(trip).filter((s) => isPending(s) && hasPoint(s)), [trip]);
  const points: LngLatTuple[] = useMemo(() => {
    const line: LngLatTuple[] = [];
    if (position) line.push([position.longitude, position.latitude]);
    for (const s of stops) if (hasPoint(s)) line.push([s.longitude, s.latitude]);
    return line;
  }, [position, stops]);

  const base = osrmUrl();
  const key = ["partner", "route", position ? [roundCoord(position.latitude), roundCoord(position.longitude)] : null, stops.map((s) => s.id)] as const;
  const road = useQuery({ queryKey: key, queryFn: () => fetchRoute(base, points), enabled: base !== null && points.length >= 2, staleTime: 60_000, retry: false });

  if (source.kind === "off") return null;
  if (points.length === 0) return null;

  const roadLine = road.data?.coordinates ?? null;
  const line: Feature<LineString> = { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: roadLine ?? points } };
  const lngs = points.map((p) => p[0]);
  const lats = points.map((p) => p[1]);
  const pad = 0.002;
  const bounds: [number, number, number, number] = [Math.min(...lngs) - pad, Math.min(...lats) - pad, Math.max(...lngs) + pad, Math.max(...lats) + pad];

  let caption = "Straight-line guide. Roads are not shown on this route.";
  if (roadLine && road.data) caption = `Road route about ${(road.data.distanceM / 1000).toFixed(1)} km`;
  else if (base && road.isFetching) caption = "Finding the road route…";
  else if (base) caption = "Road route unavailable. Showing a straight-line guide.";

  return (
    <View style={s.wrap} accessibilityLabel="Delivery map">
      <View style={{ height }}>
        <Map style={StyleSheet.absoluteFill} mapStyle={source.url} attribution logo={false} compass={false} testID="trip-map">
          {/* "follow" re-frames the map as the position moves (someone watching); otherwise it is framed once, so the partner can pan freely. */}
          {follow ? <Camera bounds={bounds} padding={PADDING} duration={600} /> : <Camera initialViewState={{ bounds, padding: PADDING }} />}
          {/* A line needs two points: with one stop and no position yet there is nothing to join. */}
          {points.length >= 2 ? (
            <GeoJSONSource id="route" data={line}>
              <Layer id="route-line" type="line" paint={{ "line-color": colors.brand600, "line-width": 4, "line-opacity": 0.85, ...(roadLine ? {} : { "line-dasharray": [2, 2] }) }} layout={{ "line-cap": "round", "line-join": "round" }} />
            </GeoJSONSource>
          ) : null}
          {stops.map((st) =>
            hasPoint(st) ? (
              <Marker key={st.id} id={`stop-${st.id}`} lngLat={[st.longitude, st.latitude]}>
                <View style={s.stop} accessibilityLabel={`Stop ${st.sequence}: ${st.studentName}`}>
                  <Text style={s.stopText}>{st.sequence}</Text>
                </View>
              </Marker>
            ) : null,
          )}
          {position ? (
            <Marker id="me" lngLat={[position.longitude, position.latitude]}>
              <View style={s.me} accessibilityLabel={positionLabel} />
            </Marker>
          ) : null}
        </Map>
      </View>
      <Text style={s.caption}>{caption}</Text>
      {/* MapLibre also has its own (i) button; this line keeps the credit visible without a tap. */}
      <Text style={s.attribution} accessibilityLabel={`Map data ${ATTRIBUTION_TEXT}`}>{ATTRIBUTION_TEXT}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { borderRadius: radius.card, overflow: "hidden", backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  caption: { ...t.caption, color: colors.muted, paddingHorizontal: space.md, paddingTop: space.sm },
  attribution: { ...t.micro, fontWeight: "400", color: colors.muted, paddingHorizontal: space.md, paddingBottom: space.sm },
  stop: { minWidth: 28, height: 28, borderRadius: 14, backgroundColor: colors.brand600, borderWidth: 2, borderColor: colors.surface, alignItems: "center", justifyContent: "center" },
  stopText: { color: colors.onBrand, fontWeight: "700", fontSize: 13 },
  me: { width: 20, height: 20, borderRadius: 10, backgroundColor: "#2f5aa8", borderWidth: 3, borderColor: colors.surface },
});
