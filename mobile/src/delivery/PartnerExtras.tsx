import { useRouter } from "expo-router";
import { RefreshControl, ScrollView } from "react-native";
import { useMe } from "../auth/auth.hooks";
import { partnerMemberships } from "../auth/gate";
import { describeError } from "../lib/errors";
import { formatDay } from "../lib/format";
import { NotificationsScreen } from "../notifications/NotificationsScreen";
import { Body, EmptyState, ErrorState, ListRow, Pill, Splash, StaleBanner } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useTripHistory } from "./queries";
import { plural, progress, TRIP_STATUS } from "./view";

const useMessId = () => {
  const me = useMe().data;
  return me ? (partnerMemberships(me)[0]?.messId ?? null) : null;
};

/** Notifications for the delivery partner: new and cancelled trips. In-app only; partners get no WhatsApp. */
export function PartnerAlertsScreen() {
  const messId = useMessId();
  if (!messId) return <Splash />;
  return <NotificationsScreen scope={{ kind: "partner", messId }} />;
}

/** Finished and cancelled trips from the last 90 days, newest first. */
export function TripHistoryScreen() {
  const messId = useMessId();
  if (!messId) return <Splash />;
  return <History messId={messId} />;
}

function History({ messId }: { messId: string }) {
  const router = useRouter();
  const q = useTripHistory(messId);
  const items = q.data?.items ?? [];
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.canvas }} contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={q.isRefetching && !q.isPending} onRefresh={() => void q.refetch()} />}>
      {q.isPending ? <Body>Loading…</Body> : null}
      {q.isError && !q.data ? <ErrorState title="Could not load past deliveries" message={describeError(q.error).message} requestId={describeError(q.error).requestId ?? null} onRetry={() => void q.refetch()} /> : null}
      {q.isError && q.data ? <StaleBanner onRetry={() => void q.refetch()} busy={q.isRefetching} /> : null}
      {q.data && items.length === 0 ? <EmptyState title="No past deliveries" text="Finished and cancelled trips from the last 90 days appear here." art="emptyPlate" /> : null}
      {items.map((t) => {
        const st = TRIP_STATUS[t.status];
        return (
          <ListRow
            key={t.id}
            title={formatDay(t.serviceDate)}
            subtitle={`${plural(t.stops.length, "stop")} · ${progress(t).done} delivered`}
            trailing={<Pill text={st.text} tone={st.tone} />}
            accessibilityLabel={`Trip on ${formatDay(t.serviceDate)}, ${st.text}`}
            onPress={() => router.push(`/trip/${t.id}` as never)}
          />
        );
      })}
    </ScrollView>
  );
}
