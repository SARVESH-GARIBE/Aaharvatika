import { Camera, Map, Marker } from "@maplibre/maplibre-react-native";
import { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { TripSummary } from "@aaharvatika/shared";
import { ATTRIBUTION_TEXT, mapSource } from "../delivery/map-config";
import { colors, radius, space, type as t } from "../ui/theme";

const PADDING = { top: 48, right: 48, bottom: 48, left: 48 };

/**
 * Every delivery partner who is out now, on one street map. The map re-frames itself as they move. A position that
 * stopped updating is greyed and labelled "last seen": it is never shown as live.
 */
export function LiveMap({ trips }: { trips: TripSummary[] }) {
  const source = mapSource();
  const active = trips.filter((x) => x.status === "ACTIVE");
  const located = active.flatMap((x) => (x.lastLocation ? [{ id: x.id, name: x.partnerName, ...x.lastLocation }] : []));
  // Changes only when somebody actually moves, so a refresh with the same positions does not undo the user's panning.
  const key = located.map((p) => `${p.longitude},${p.latitude}`).join(";");
  const bounds = useMemo((): [number, number, number, number] | null => {
    if (located.length === 0) return null;
    const lngs = located.map((p) => p.longitude);
    const lats = located.map((p) => p.latitude);
    const pad = 0.004; // about 400 m each way, so a single partner is not shown at rooftop zoom
    return [Math.min(...lngs) - pad, Math.min(...lats) - pad, Math.max(...lngs) + pad, Math.max(...lats) + pad];
  }, [key]);

  if (active.length === 0) return null;
  if (!bounds) return <Text style={s.none}>No delivery partner has shared a location yet.</Text>;
  if (source.kind === "off") return null;

  return (
    <View style={s.wrap} accessibilityLabel="Live delivery map">
      <View style={{ height: 280 }}>
        <Map style={StyleSheet.absoluteFill} mapStyle={source.url} attribution logo={false} compass={false}>
          <Camera bounds={bounds} padding={PADDING} duration={600} />
          {located.map((p) => (
            <Marker key={p.id} id={`partner-${p.id}`} lngLat={[p.longitude, p.latitude]}>
              <View style={[s.marker, p.stale && s.stale]} accessibilityLabel={p.stale ? `${p.name}, last seen position` : `${p.name}, live position`}>
                <Text style={s.markerText}>{p.name}</Text>
              </View>
            </Marker>
          ))}
        </Map>
      </View>
      <Text style={s.attribution} accessibilityLabel={`Map data ${ATTRIBUTION_TEXT}`}>{ATTRIBUTION_TEXT}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { borderRadius: radius.card, overflow: "hidden", backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  marker: { paddingHorizontal: space.sm, paddingVertical: 4, borderRadius: 14, backgroundColor: colors.brand600, borderWidth: 2, borderColor: colors.surface },
  stale: { backgroundColor: colors.muted, opacity: 0.7 },
  markerText: { color: colors.onBrand, fontWeight: "700", fontSize: 13 },
  attribution: { ...t.micro, fontWeight: "400", color: colors.muted, paddingHorizontal: space.md, paddingVertical: space.sm },
  none: { color: colors.muted },
});
