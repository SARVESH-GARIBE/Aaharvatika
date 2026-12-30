import { Camera, GeoJSONSource, Layer, Map, Marker } from "@maplibre/maplibre-react-native";
import { StyleSheet, Text, View } from "react-native";
import type { Feature, LineString } from "geojson";
import type { PartnerTripView } from "@aaharvatika/shared";
import { colors, radius, space, type as t } from "../ui/theme";
import { ATTRIBUTION_TEXT, mapSource } from "./map-config";
import { routeCaption } from "./routing";
import { type Position, type RouteViewer, useTripRoute } from "./useTripRoute";
import { hasPoint } from "./view";

export type { Position };

const PADDING = { top: 32, right: 32, bottom: 32, left: 32 };

/**
 * The trip on a real street map: the partner's own position, the stops that still need a delivery (numbered, in
 * order) and the route between them. The route follows roads when a routing server is configured; otherwise it is a
 * dashed straight guide and the caption says so. The map is a help, never the only way to see the stops: the list
 * under it carries the same information.
 */
export function TripMap({ trip, position, positionFresh = true, height = 260, viewer, positionLabel = "Your position", follow = false }: { trip: PartnerTripView; position: Position | null; positionFresh?: boolean; height?: number; viewer: RouteViewer; positionLabel?: string; follow?: boolean }) {
  const source = mapSource();
  const { stops, points, route, fetching, times } = useTripRoute(trip, position, positionFresh, viewer);

  if (source.kind === "off") return null;
  if (points.length === 0) return null;

  const roadLine = route?.coordinates ?? null;
  const line: Feature<LineString> = { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: roadLine ?? points } };
  const lngs = points.map((p) => p[0]);
  const lats = points.map((p) => p[1]);
  const pad = 0.002;
  const bounds: [number, number, number, number] = [Math.min(...lngs) - pad, Math.min(...lats) - pad, Math.max(...lngs) + pad, Math.max(...lats) + pad];

  const caption = routeCaption({ fetching, distanceM: route ? route.distanceM : null });
  const eta = times.totalMin !== null ? `About ${times.totalMin} min for all stops by road (estimate, no traffic)` : null;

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
      {eta ? <Text style={s.caption}>{eta}</Text> : null}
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
