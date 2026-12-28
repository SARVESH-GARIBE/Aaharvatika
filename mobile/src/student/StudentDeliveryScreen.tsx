import { useIsFocused } from "expo-router";
import { RefreshControl, ScrollView, Text } from "react-native";
import { describeError } from "../lib/errors";
import { formatAgo } from "../delivery/routing";
import { formatBusinessDate } from "../lib/time";
import { Body, Button, Card, EmptyState, ErrorState, Pill, Splash, StaleBanner } from "../ui/components";
import { colors, space } from "../ui/theme";
import { StudentMap } from "./StudentMap";
import { useStudentMess } from "./StudentMess";
import { useConfirmReceived, useDelivery } from "./student.queries";
import { DELIVERY_STATUS, ETA_REASON } from "./view";

/** The student's own delivery: its status, how far away it is while on the way, and "Yes, received" once it is delivered. */
export default function StudentDeliveryScreen() {
  const { mess } = useStudentMess();
  const focused = useIsFocused();
  const q = useDelivery(mess.messId, focused);
  const confirm = useConfirmReceived(mess.messId);
  if (q.isPending) return <Splash />;
  if (q.isError && !q.data) return <ErrorState title="Could not load your delivery" message={describeError(q.error).message} requestId={describeError(q.error).requestId} onRetry={() => void q.refetch()} />;
  const d = q.data!.delivery;
  const st = d ? DELIVERY_STATUS[d.status] : null;
  const err = confirm.error ? describeError(confirm.error) : null;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} colors={[colors.brand600]} />}>
      {q.isError ? <StaleBanner onRetry={() => void q.refetch()} busy={q.isRefetching} /> : null}
      {!d ? <EmptyState art="emptyPlate" text="No delivery is planned for you right now." /> : null}
      {d && st ? (
        <>
          <Card label="Delivery status">
            <Pill text={st.text} tone={st.tone} />
            <Text style={{ color: colors.charcoal }}>{st.help}</Text>
            <Text style={{ color: colors.muted }}>{formatBusinessDate(d.serviceDate)}</Text>
            {d.status === "ON_THE_WAY" && d.stopsAhead !== null && d.stopsAhead > 0 ? <Text style={{ color: colors.muted }}>{`${d.stopsAhead} ${d.stopsAhead === 1 ? "delivery" : "deliveries"} before yours`}</Text> : null}
            {d.status === "ON_THE_WAY" && d.eta ? <Text style={{ fontSize: 20, fontWeight: "700", color: colors.charcoal }}>{`About ${d.eta.minutes} min ${d.eta.method === "ROAD" ? "by road " : ""}(estimate)`}</Text> : null}
            {d.status === "ON_THE_WAY" && !d.eta && d.etaUnavailableReason && ETA_REASON[d.etaUnavailableReason] ? <Text style={{ color: colors.muted }}>{ETA_REASON[d.etaUnavailableReason]}</Text> : null}
            {d.status === "ON_THE_WAY" && d.partnerLocation ? <Text style={{ color: colors.muted }}>{`Location updated ${formatAgo(d.partnerLocation.ageSeconds)}`}</Text> : null}
            {d.status === "ON_THE_WAY" && !d.partnerLocation ? <Text style={{ color: colors.muted }}>The partner's live position is not available right now.</Text> : null}
          </Card>
          {d.status === "ON_THE_WAY" || d.status === "NOT_STARTED" ? <StudentMap partner={d.partnerLocation} destination={d.destination} route={d.route ?? null} /> : null}
          {d.canConfirm ? <Button label="Yes, I received it" onPress={() => confirm.mutate(d.stopId)} busy={confirm.isPending} /> : null}
          {err ? <Body tone="error">{err.message}</Body> : null}
        </>
      ) : null}
    </ScrollView>
  );
}
