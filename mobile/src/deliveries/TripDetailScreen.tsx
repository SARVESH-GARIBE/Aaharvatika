import { Alert, RefreshControl, ScrollView, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import type { PartnerTripView, TripView } from "@aaharvatika/shared";
import { describeError } from "../lib/errors";
import { formatBusinessDate } from "../lib/time";
import { useActiveMess } from "../mess/ActiveMess";
import { TripMap } from "../delivery/TripMap";
import { DELAY_LABEL, STOP_STATUS, TRIP_STATUS } from "../delivery/view";
import { Body, Button, Card, ErrorState, Pill, Splash } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useCancelTrip, useCompleteTrip, useConfirmStop, useDelays, useReopenTrip, useTripDetail } from "./deliveries.queries";

/** The messwala's trip as the map's partner view: the same stops and the partner's last position. */
export const asPartnerTrip = (t: TripView): PartnerTripView => ({
  id: t.id,
  serviceDate: t.serviceDate,
  status: t.status,
  startedAt: t.startedAt,
  endedAt: t.endedAt,
  stops: t.stops.map((s) => ({ id: s.id, studentName: s.studentName, sequence: s.sequence, status: s.status, address: s.address, latitude: s.latitude, longitude: s.longitude, instructions: s.instructions })),
});

export default function TripDetailScreen() {
  const { active } = useActiveMess();
  const { tripId } = useLocalSearchParams<{ tripId: string }>();
  const trip = useTripDetail(active.messId, tripId ?? "");
  const confirm = useConfirmStop(active.messId, tripId ?? "");
  const cancel = useCancelTrip(active.messId, tripId ?? "");
  const complete = useCompleteTrip(active.messId, tripId ?? "");
  const reopen = useReopenTrip(active.messId, tripId ?? "");
  const delays = useDelays(active.messId, tripId ?? "");
  if (trip.isPending) return <Splash />;
  if (trip.isError && !trip.data) return <ErrorState title="Could not load this trip" message={describeError(trip.error).message} requestId={describeError(trip.error).requestId} onRetry={() => void trip.refetch()} />;
  const t = trip.data!;
  const last = t.lastLocation;
  const open = t.status === "PLANNED" || t.status === "ACTIVE";
  const mapTrip = asPartnerTrip(t);

  function askComplete() {
    Alert.alert("End this trip now?", "Use this if the run is over. Stops not yet delivered stay undelivered.", [{ text: "Keep running", style: "cancel" }, { text: "End trip", style: "destructive", onPress: () => complete.mutate() }]);
  }
  function askCancel() {
    Alert.alert("Cancel this trip?", "The partner will no longer see it. Stops already delivered stay recorded.", [
      { text: "Keep trip", style: "cancel" },
      { text: "Cancel trip", style: "destructive", onPress: () => cancel.mutate() },
    ]);
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={trip.isRefetching} onRefresh={() => void trip.refetch()} colors={[colors.brand600]} />}>
      <Card>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <Text style={{ fontSize: 20, fontWeight: "800", color: colors.charcoal }}>{t.partnerName}</Text>
          <Pill text={TRIP_STATUS[t.status].text} tone={TRIP_STATUS[t.status].tone} />
        </View>
        <Text style={{ color: colors.muted }}>{formatBusinessDate(t.serviceDate)}</Text>
        {last ? <Text style={{ color: last.stale ? colors.warning700 : colors.success600, fontWeight: "600" }}>{last.stale ? `Last seen ${Math.max(1, Math.round(last.ageSeconds / 60))} min ago (not live)` : "Live position"}</Text> : <Text style={{ color: colors.muted }}>No position received yet.</Text>}
      </Card>
      <TripMap trip={mapTrip} position={last ? { latitude: last.latitude, longitude: last.longitude } : null} positionFresh={last ? !last.stale : false} viewer={{ messId: active.messId, as: "owner" }} positionLabel={`${t.partnerName}'s position`} follow />
      {confirm.isError || cancel.isError || complete.isError || reopen.isError ? <Body tone="error">{describeError(confirm.error ?? cancel.error ?? complete.error ?? reopen.error).message}</Body> : null}
      {[...t.stops].sort((a, b) => a.sequence - b.sequence).map((s) => (
        <Card key={s.id} label={`Stop ${s.sequence} ${s.studentName}`}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <Text style={{ fontWeight: "700", color: colors.charcoal }}>{`${s.sequence}. ${s.studentName}`}</Text>
            <Pill text={STOP_STATUS[s.status].text} tone={STOP_STATUS[s.status].tone} />
          </View>
          <Text style={{ color: colors.muted }}>{s.address}</Text>
          {s.status === "DELIVERED" ? <Button label="Confirm received" variant="secondary" onPress={() => confirm.mutate(s.id)} busy={confirm.isPending && confirm.variables === s.id} /> : null}
        </Card>
      ))}
      {delays.data && delays.data.items.length > 0 ? (
        <Card title="Delays reported">
          {delays.data.items.map((x) => (
            <Text key={x.id} style={{ color: colors.charcoal }}>{`${DELAY_LABEL[x.reason]}${x.note ? ` — ${x.note}` : ""}`}</Text>
          ))}
        </Card>
      ) : null}
      {t.status === "ACTIVE" ? <Button label="End trip now" variant="secondary" onPress={askComplete} busy={complete.isPending} /> : null}
      {t.status === "COMPLETED" && t.completionReason !== "ALL_CONFIRMED" ? <Button label="Reopen trip" variant="secondary" onPress={() => reopen.mutate()} busy={reopen.isPending} /> : null}
      {open ? <Button label="Cancel trip" variant="danger" onPress={askCancel} busy={cancel.isPending} /> : null}
    </ScrollView>
  );
}
