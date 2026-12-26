import { useQuery } from "@tanstack/react-query";
import { Camera, GeoJSONSource, Layer, Map, Marker } from "@maplibre/maplibre-react-native";
import type { Feature, LineString } from "geojson";
import { StyleSheet, Text, View } from "react-native";
import { ATTRIBUTION_TEXT, mapSource, osrmUrl } from "../delivery/map-config";
import { fetchRoute, roundCoord, routeCaption } from "../delivery/routing";
import { colors, radius, space, type as t } from "../ui/theme";

interface Point {
  latitude: number;
  longitude: number;
}

/** The delivery partner (while their fix is fresh) and the student's own address on an OpenStreetMap-based map. */
export function StudentMap({ partner, destination, height = 260 }: { partner: Point | null; destination: Point | null; height?: number }) {
  const source = mapSource();
  const base = osrmUrl();
  const both = partner !== null && destination !== null;
  const road = useQuery({
    queryKey: ["student", "route", partner ? [roundCoord(partner.latitude), roundCoord(partner.longitude)] : null, destination ? [roundCoord(destination.latitude), roundCoord(destination.longitude)] : null],
    queryFn: () => fetchRoute(base, [[partner!.longitude, partner!.latitude], [destination!.longitude, destination!.latitude]]),
    enabled: base !== null && both,
    staleTime: 30_000,
    retry: false,
  });
  const roadLine = road.data?.coordinates ?? null;
  const pts = [partner, destination].filter((p): p is Point => p !== null);
  if (source.kind === "off" || pts.length === 0) return null;
  const lngs = pts.map((p) => p.longitude);
  const lats = pts.map((p) => p.latitude);
  const pad = 0.002;
  const bounds: [number, number, number, number] = [Math.min(...lngs) - pad, Math.min(...lats) - pad, Math.max(...lngs) + pad, Math.max(...lats) + pad];
  return (
    <View style={s.wrap} accessibilityLabel="Delivery map">
      <View style={{ height }}>
        <Map style={StyleSheet.absoluteFill} mapStyle={source.url} attribution logo={false} compass={false} testID="student-map">
          <Camera initialViewState={{ bounds, padding: { top: 32, right: 32, bottom: 32, left: 32 } }} />
          {roadLine ? (
            <GeoJSONSource id="route" data={{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: roadLine } } satisfies Feature<LineString>}>
              <Layer id="route-line" type="line" paint={{ "line-color": colors.brand600, "line-width": 4, "line-opacity": 0.85 }} layout={{ "line-cap": "round", "line-join": "round" }} />
            </GeoJSONSource>
          ) : null}
          {destination ? (
            <Marker id="home" lngLat={[destination.longitude, destination.latitude]}>
              <View style={s.home} accessibilityLabel="Your address" />
            </Marker>
          ) : null}
          {partner ? (
            <Marker id="partner" lngLat={[partner.longitude, partner.latitude]}>
              <View style={s.partner} accessibilityLabel="Delivery partner" />
            </Marker>
          ) : null}
        </Map>
      </View>
      {both ? <Text style={s.attribution}>{routeCaption({ configured: base !== null, fetching: road.isFetching, route: road.data ?? null })}</Text> : null}
      <Text style={s.attribution} accessibilityLabel={`Map data ${ATTRIBUTION_TEXT}`}>{ATTRIBUTION_TEXT}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { borderRadius: radius.card, overflow: "hidden", backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  attribution: { ...t.micro, fontWeight: "400", color: colors.muted, padding: space.sm },
  home: { width: 22, height: 22, borderRadius: 11, backgroundColor: colors.brand600, borderWidth: 3, borderColor: colors.surface },
  partner: { width: 22, height: 22, borderRadius: 11, backgroundColor: "#2f5aa8", borderWidth: 3, borderColor: colors.surface },
});
