import { useRouter } from "expo-router";
import { useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useLogout, useMe } from "../auth/auth.hooks";
import { partnerMemberships } from "../auth/gate";
import { describeError } from "../lib/errors";
import { formatDay } from "../lib/format";
import { Avatar, Button, EmptyState, ErrorState, ListRow, MessChips, Pill, SectionTitle, Splash, StaleBanner } from "../ui/components";
import { colors, space } from "../ui/theme";
import { useMyTrips } from "./queries";
import { plural, progress, sortTrips, TRIP_STATUS } from "./view";

/** The partner's trips for the mess they deliver for. A partner of several messes picks one with the chips. */
export function TripsScreen() {
  const router = useRouter();
  const me = useMe().data;
  const logout = useLogout();
  const messes = me ? partnerMemberships(me) : [];
  const [picked, setPicked] = useState<string | null>(null);
  const active = messes.find((m) => m.messId === picked) ?? messes[0];
  if (!me || !active) return <Splash />;
  return <TripList key={active.messId} messId={active.messId} messName={active.messName} name={me.user.name ?? "Partner"} chips={<MessChips messes={messes} activeId={active.messId} onPick={setPicked} label="Choose a mess" />} onSignOut={() => logout.mutate()} signingOut={logout.isPending} onOpen={(tripId) => router.push({ pathname: "/trip/[tripId]", params: { tripId, messId: active.messId } })} />;
}

function TripList({ messId, messName, name, chips, onOpen, onSignOut, signingOut }: { messId: string; messName: string; name: string; chips: React.ReactNode; onOpen: (tripId: string) => void; onSignOut: () => void; signingOut: boolean }) {
  const router = useRouter();
  const q = useMyTrips(messId);
  const trips = sortTrips(q.data?.items ?? []);
  return (
    <ScrollView style={s.screen} contentContainerStyle={s.content} refreshControl={<RefreshControl refreshing={q.isRefetching && !q.isPending} onRefresh={() => void q.refetch()} tintColor={colors.brand600} />}>
      <View style={s.hero}>
        <Avatar name={name} size={52} />
        <View style={{ flex: 1 }}>
          <Text style={s.heading}>{name}</Text>
          <Text style={s.muted}>{`Delivery partner · ${messName}`}</Text>
        </View>
      </View>
      {chips}
      <SectionTitle>Your trips</SectionTitle>
      {q.isPending ? <Text style={s.muted}>Loading your trips…</Text> : null}
      {q.isError && q.data ? <StaleBanner onRetry={() => void q.refetch()} busy={q.isRefetching} /> : null}
      {q.isError && !q.data ? <ErrorState title="Could not load your trips" message={describeError(q.error).message} requestId={describeError(q.error).requestId ?? null} onRetry={() => void q.refetch()} /> : null}
      {q.data && trips.length === 0 ? <EmptyState title="No trips yet" text="When the mess assigns you a delivery trip it appears here." art="emptyPlate" /> : null}
      {trips.map((t) => {
        const st = TRIP_STATUS[t.status];
        const p = progress(t);
        return (
          <ListRow
            key={t.id}
            title={formatDay(t.serviceDate)}
            subtitle={`${plural(t.stops.length, "stop")} · ${p.done} delivered`}
            trailing={<Pill text={st.text} tone={st.tone} />}
            accessibilityLabel={`Trip on ${formatDay(t.serviceDate)}, ${st.text}, ${plural(t.stops.length, "stop")}`}
            onPress={() => onOpen(t.id)}
          />
        );
      })}
      <View style={{ height: space.lg }} />
      <Button label="Past deliveries" variant="secondary" onPress={() => router.push("/trip-history" as never)} />
      <Button label="Notifications" variant="secondary" onPress={() => router.push("/trip-alerts" as never)} />
      <Button label="Sign out" variant="secondary" onPress={onSignOut} busy={signingOut} />
    </ScrollView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  content: { padding: space.lg, gap: space.md },
  hero: { flexDirection: "row", alignItems: "center", gap: space.md },
  heading: { fontSize: 18, fontWeight: "700", color: colors.charcoal },
  muted: { fontSize: 14, color: colors.muted },
});
