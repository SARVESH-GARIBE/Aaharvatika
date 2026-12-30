import { useState } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { describeError } from "../lib/errors";
import { formatBusinessDate } from "../lib/time";
import { useActiveMess } from "../mess/ActiveMess";
import { TRIP_STATUS } from "../delivery/view";
import { useMessToday } from "../today/today.queries";
import { CreateTripSheet } from "./CreateTripSheet";
import { InvitePartnerSheet } from "./InvitePartnerSheet";
import { LiveMap } from "./LiveMap";
import { Button, EmptyState, ErrorState, ListRow, MessChips, Pill } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useTrips } from "./deliveries.queries";

/** Every delivery trip of the mess: who is out now, how far along, and when the last position was seen. */
export default function DeliveriesScreen() {
  const { active, messes, setActiveId } = useActiveMess();
  const router = useRouter();
  const trips = useTrips(active.messId);
  const today = useMessToday(active.messId).data?.businessDate ?? null;
  const [creating, setCreating] = useState(false);
  const [inviting, setInviting] = useState(false);
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.sm, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={trips.isRefetching} onRefresh={() => void trips.refetch()} colors={[colors.brand600]} />}>
      <MessChips messes={messes} activeId={active.messId} onPick={setActiveId} />
      {today ? <Button label="New delivery trip" onPress={() => setCreating(true)} /> : null}
      <Button label="Invite delivery partner" variant="secondary" onPress={() => setInviting(true)} />
      {inviting ? <InvitePartnerSheet key={active.messId} messId={active.messId} onClose={() => setInviting(false)} /> : null}
      {creating && today ? <CreateTripSheet messId={active.messId} today={today} onClose={() => setCreating(false)} /> : null}
      {trips.isPending ? <ActivityIndicator style={{ marginTop: 32 }} color={colors.brand600} /> : null}
      {trips.isError && !trips.data ? <ErrorState title="Could not load deliveries" message={describeError(trips.error).message} requestId={describeError(trips.error).requestId} onRetry={() => void trips.refetch()} /> : null}
      {trips.data && trips.data.items.length === 0 ? <EmptyState art="emptyPlate" text="No delivery trips yet. Create one with “New delivery trip”." /> : null}
      {trips.data ? <LiveMap trips={trips.data.items} /> : null}
      {trips.data?.items.map((t) => (
        <ListRow
          key={t.id}
          title={`${t.partnerName} · ${formatBusinessDate(t.serviceDate)}`}
          subtitle={`${t.confirmedCount} of ${t.stopCount} received${t.lastLocation ? (t.lastLocation.stale ? " · last seen a while ago" : " · live") : ""}`}
          accessibilityLabel={`Open trip of ${t.partnerName}`}
          trailing={<View><Pill text={TRIP_STATUS[t.status].text} tone={TRIP_STATUS[t.status].tone} /></View>}
          onPress={() => router.push({ pathname: "/deliveries/[tripId]", params: { tripId: t.id, messId: active.messId } })}
        />
      ))}
      <Text style={{ color: colors.muted, fontSize: 12 }}>Positions come from the partner's phone and are shown only while the trip is running.</Text>
    </ScrollView>
  );
}
