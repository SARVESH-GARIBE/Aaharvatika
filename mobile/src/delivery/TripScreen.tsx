import { DELAY_REASONS, type DelayReason, type PartnerStopView, type PartnerTripView } from "@aaharvatika/shared";
import { useCallback, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useMe } from "../auth/auth.hooks";
import { describeError } from "../lib/errors";
import { formatDay } from "../lib/format";
import { Body, Button, Card, Chip, ErrorState, Field, Pill, SectionTitle, Sheet, Splash, StaleBanner } from "../ui/components";
import { colors, radius, space, type as t } from "../ui/theme";
import { useEndTrip, useMarkDelivered, useMyTrip, useReportDelay, useStartTrip } from "./queries";
import { acknowledgeDisclosure, hasSeenDisclosure, needsDisclosure } from "./disclosure";
import { BatteryGuide } from "./BatteryGuide";
import { LocationDisclosure } from "./LocationDisclosure";
import { describeMode, getPermissionState, isStaleFix, openPhoneSettings, requestTrackingPermissions } from "./tracking";
import { formatAgo } from "./routing";
import { TripMap } from "./TripMap";
import { useTracking } from "./useTracking";
import { useTripRoute } from "./useTripRoute";
import { DELAY_LABEL, isPending, nextStop, orderedStops, plural, progress, STOP_STATUS, TRIP_STATUS } from "./view";

const EMPTY_TRIP: PartnerTripView = { id: "", serviceDate: "", status: "PLANNED", startedAt: null, endedAt: null, stops: [] };

/** One trip: where to go, what to do at each stop, and whether the phone is sharing its position. */
export function TripScreen({ messId, tripId }: { messId: string; tripId: string }) {
  const q = useMyTrip(messId, tripId);
  const trip = q.data;
  const me = useMe().data;
  const tracking = useTracking(messId, tripId, trip?.status, me?.user.id ?? null);
  const start = useStartTrip(messId, tripId);
  const end = useEndTrip(messId, tripId);
  const deliver = useMarkDelivered(messId, tripId);
  const [delaySheet, setDelaySheet] = useState(false);
  const [endSheet, setEndSheet] = useState(false);
  const [batterySheet, setBatterySheet] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // What to do once the partner has read the location explanation and agreed (null: the explanation is not showing).
  const [afterDisclosure, setAfterDisclosure] = useState<(() => Promise<void>) | null>(null);
  const userId = me?.user.id ?? null;
  /** Runs `action` at once if the partner has already seen the explanation (or already allowed location), else shows it first. */
  const withDisclosure = useCallback(
    async (action: () => Promise<void>) => {
      const seen = userId ? await hasSeenDisclosure(userId) : false;
      if (needsDisclosure(seen, await getPermissionState())) setAfterDisclosure(() => action);
      else await action();
    },
    [userId],
  );
  const messName = me?.memberships.find((m) => m.messId === messId)?.messName ?? null;
  const fresh = tracking.status.lastFixAt !== null && !isStaleFix(tracking.status.lastFixAt, Date.now());
  const route = useTripRoute(trip ?? EMPTY_TRIP, tracking.status.position, fresh, { messId, as: "partner" });

  if (q.isPending) return <Splash />;
  if (!trip) return <ErrorState title="Could not load this trip" message={describeError(q.error).message} requestId={describeError(q.error).requestId ?? null} onRetry={() => void q.refetch()} />;

  const st = TRIP_STATUS[trip.status];
  const p = progress(trip);
  const next = nextStop(trip);
  const stops = orderedStops(trip);
  const mode = describeMode(tracking.status.mode);
  const stale = trip.status === "ACTIVE" && tracking.status.mode !== "off" && isStaleFix(tracking.status.lastFixAt, Date.now());

  const fail = (e: unknown) => setActionError(describeError(e).message);

  const startTrip = async () => {
    setActionError(null);
    try {
      // Ask for location first: a trip that cannot be seen is better started knowingly than silently.
      await requestTrackingPermissions();
      await start.mutateAsync();
      await tracking.turnOn(true);
    } catch (e) {
      fail(e);
    }
  };
  const onStart = () => void withDisclosure(startTrip);
  const shareNow = () => void withDisclosure(async () => {
    await requestTrackingPermissions();
    await tracking.turnOn(true);
  });
  const agree = async () => {
    const action = afterDisclosure;
    setAfterDisclosure(null);
    if (userId) await acknowledgeDisclosure(userId);
    if (action) await action();
  };
  const onEnd = async () => {
    setActionError(null);
    try {
      await tracking.syncNow();
      await end.mutateAsync();
      await tracking.turnOff();
      setEndSheet(false);
    } catch (e) {
      setEndSheet(false);
      fail(e);
    }
  };
  const onDeliver = (stop: PartnerStopView) => {
    setActionError(null);
    deliver.mutate(stop.id, { onError: fail });
  };

  return (
    <>
      {afterDisclosure ? <LocationDisclosure onContinue={() => void agree()} onCancel={() => setAfterDisclosure(null)} /> : null}
      <ScrollView style={s.screen} contentContainerStyle={s.content} refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => void q.refetch()} tintColor={colors.brand600} />}>
        {q.isError ? <StaleBanner onRetry={() => void q.refetch()} busy={q.isRefetching} /> : null}
        <View style={s.row}>
          <Text style={s.heading}>{formatDay(trip.serviceDate)}</Text>
          <Pill text={st.text} tone={st.tone} />
        </View>
        <Text style={s.muted}>{`${p.done} of ${plural(p.total, "stop")} delivered`}</Text>

        {messName && trip.status !== "COMPLETED" && trip.status !== "CANCELLED" ? (
          <Card title="Pick up from" label="Pickup point">
            <Text style={s.name}>{messName}</Text>
            <Text style={s.muted}>Collect the meals here, then deliver the stops below in order.</Text>
          </Card>
        ) : null}

        <TrackingCard
          lastFixAt={tracking.status.lastFixAt}
          trackingText={mode.text}
          tone={mode.tone}
          mode={tracking.status.mode}
          pending={tracking.status.pending}
          online={tracking.online}
          stale={stale}
          tripActive={trip.status === "ACTIVE"}
          onTurnOn={shareNow}
          onStop={() => void tracking.stopSharing()}
          onSync={() => void tracking.syncNow()}
          onBattery={() => setBatterySheet(true)}
        />

        {trip.status === "ACTIVE" || trip.status === "PLANNED" ? <TripMap trip={trip} position={tracking.status.position} positionFresh={fresh} viewer={{ messId, as: "partner" }} /> : null}

        {actionError ? <Body tone="error">{actionError}</Body> : null}

        {trip.status === "PLANNED" ? <Button label="Start trip" onPress={() => void onStart()} busy={start.isPending} /> : null}

        {trip.status === "ACTIVE" && next ? (
          <Card title={`Next: stop ${next.sequence}`}>
            <Text style={s.name}>{next.studentName}</Text>
            <Text style={s.address}>{next.address}</Text>
            {next.instructions ? <Text style={s.note}>{`Note: ${next.instructions}`}</Text> : null}
            {route.times.nextMin !== null ? <Text style={s.note}>{`About ${route.times.nextMin} min away by road (estimate, no traffic)`}</Text> : null}
            <Button label="Mark delivered" onPress={() => onDeliver(next)} busy={deliver.isPending && deliver.variables === next.id} />
          </Card>
        ) : null}

        <SectionTitle>{`Stops (${stops.length})`}</SectionTitle>
        {stops.map((stop) => {
          const ss = STOP_STATUS[stop.status];
          return (
            <View key={stop.id} style={s.stop} accessibilityLabel={`Stop ${stop.sequence}, ${stop.studentName}, ${ss.text}`}>
              <View style={s.row}>
                <Text style={s.stopTitle}>{`${stop.sequence}. ${stop.studentName}`}</Text>
                <Pill text={ss.text} tone={ss.tone} />
              </View>
              <Text style={s.address}>{stop.address}</Text>
              {stop.instructions ? <Text style={s.note}>{`Note: ${stop.instructions}`}</Text> : null}
              {trip.status === "ACTIVE" && isPending(stop) && stop.id !== next?.id ? (
                <Button label={`Mark ${stop.studentName} delivered`} variant="secondary" onPress={() => onDeliver(stop)} busy={deliver.isPending && deliver.variables === stop.id} />
              ) : null}
            </View>
          );
        })}

        {trip.status === "ACTIVE" ? (
          <View style={{ gap: space.md }}>
            <Button label="Report a delay" variant="secondary" onPress={() => setDelaySheet(true)} />
            <Button label="End trip" variant="danger" onPress={() => setEndSheet(true)} />
          </View>
        ) : null}
        {trip.status === "COMPLETED" ? <Body tone="muted">This trip is finished. Thank you.</Body> : null}
      </ScrollView>

      {batterySheet ? (
        <Sheet title="Keep location sharing on" onClose={() => setBatterySheet(false)}>
          <Body tone="muted">Some phones stop apps to save battery, even while a delivery is running. These settings are changed in your phone, not in Aaharvatika.</Body>
          <BatteryGuide />
          <Button label="Open phone settings" variant="secondary" onPress={() => void openPhoneSettings()} />
          <Button label="Close" onPress={() => setBatterySheet(false)} />
        </Sheet>
      ) : null}
      {delaySheet ? <DelaySheet messId={messId} tripId={tripId} stops={stops.filter(isPending)} onClose={() => setDelaySheet(false)} /> : null}
      {endSheet ? (
        <Sheet title="End this trip?" onClose={() => setEndSheet(false)}>
          <Body>{p.left > 0 ? `${plural(p.left, "stop")} not marked delivered yet. Students will stop seeing your location.` : "All stops are delivered. Students will stop seeing your location."}</Body>
          <Button label="End trip" variant="danger" onPress={() => void onEnd()} busy={end.isPending} />
          <Button label="Keep going" variant="secondary" onPress={() => setEndSheet(false)} />
        </Sheet>
      ) : null}
    </>
  );
}

function TrackingCard(props: { lastFixAt: number | null; trackingText: string; tone: "success" | "warning" | "danger" | "neutral"; mode: string; pending: number; online: boolean; stale: boolean; tripActive: boolean; onTurnOn: () => void; onStop: () => void; onSync: () => void; onBattery: () => void }) {
  const denied = props.mode === "denied" || props.mode === "services-off";
  return (
    <Card title="Location sharing" label="Location sharing status">
      <Pill text={props.trackingText} tone={props.tone} />
      {props.tripActive && props.mode !== "off" ? <Text style={s.muted}>{props.lastFixAt ? `Last position taken ${formatAgo((Date.now() - props.lastFixAt) / 1000)}` : "Waiting for the first GPS position…"}</Text> : null}
      {!props.online ? <Text style={s.warn}>No internet. Your position is saved on this phone and sent when you are back online.</Text> : null}
      {props.pending > 0 ? <Text style={s.muted}>{`${plural(props.pending, "position")} waiting to be sent`}</Text> : null}
      {props.stale ? <Text style={s.warn}>No new GPS position for a while. Check that location is on and you have a clear sky view.</Text> : null}
      {props.mode === "foreground-only" ? <Text style={s.muted}>Keep this screen open. To share with the screen off, set Location to “Allow all the time” in phone settings.</Text> : null}
      {denied ? <Button label="Open phone settings" variant="secondary" onPress={() => void openPhoneSettings()} /> : null}
      {props.mode === "session-expired" ? <Text style={s.warn}>Your sign-in ended. The positions saved on this phone are kept and will be sent after you sign in again with the same account. Positions are not sent for anyone else.</Text> : null}
      {props.mode === "unauthorized" ? <Text style={s.warn}>The server did not accept your location for this trip, so sharing stopped and nothing is kept on the phone. If this is a mistake, ask your mess, then try again.</Text> : null}
      {props.tripActive && props.mode === "off" ? <Button label="Share my location" onPress={props.onTurnOn} /> : null}
      {props.tripActive && props.mode === "unauthorized" ? <Button label="Try sharing again" variant="secondary" onPress={props.onTurnOn} /> : null}
      {props.tripActive && ["background", "foreground-only", "session-expired", "services-off", "denied"].includes(props.mode) ? <Button label="Stop sharing" variant="secondary" onPress={props.onStop} /> : null}
      {props.tripActive && props.mode !== "unauthorized" ? <Button label="Phone keeps stopping sharing?" variant="secondary" onPress={props.onBattery} /> : null}
      {props.pending > 0 && props.online ? <Button label="Send now" variant="secondary" onPress={props.onSync} /> : null}
    </Card>
  );
}

function DelaySheet({ messId, tripId, stops, onClose }: { messId: string; tripId: string; stops: PartnerStopView[]; onClose: () => void }) {
  const report = useReportDelay(messId, tripId);
  const [reason, setReason] = useState<DelayReason | null>(null);
  const [stopId, setStopId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  return (
    <Sheet title="Report a delay" onClose={onClose}>
      <Body tone="muted">The mess is told right away. Students are not messaged by this.</Body>
      <View style={s.chips}>
        {DELAY_REASONS.map((r) => (
          <Chip key={r} label={DELAY_LABEL[r]} on={reason === r} onPress={() => setReason(r)} />
        ))}
      </View>
      {stops.length > 0 ? (
        <>
          <Text style={s.label}>Which stop? (optional)</Text>
          <View style={s.chips}>
            {stops.map((st) => (
              <Chip key={st.id} label={`${st.sequence}. ${st.studentName}`} on={stopId === st.id} onPress={() => setStopId(stopId === st.id ? null : st.id)} />
            ))}
          </View>
        </>
      ) : null}
      <Field label="Note (optional)" value={note} onChangeText={setNote} maxLength={300} multiline />
      {report.isError ? <Body tone="error">{describeError(report.error).message}</Body> : null}
      <Button label="Send report" disabled={!reason} busy={report.isPending} onPress={() => reason && report.mutate({ reason, note: note.trim() || null, stopId }, { onSuccess: onClose })} />
    </Sheet>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  content: { padding: space.lg, gap: space.md, paddingBottom: space.xl * 2 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.sm },
  heading: { ...t.title, color: colors.charcoal },
  muted: { ...t.body, color: colors.muted },
  warn: { ...t.caption, color: colors.warning700 },
  name: { ...t.heading, color: colors.charcoal },
  address: { ...t.body, color: colors.charcoal },
  note: { ...t.caption, color: colors.muted },
  label: { ...t.label, color: colors.charcoal },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  stop: { backgroundColor: colors.surface, borderRadius: radius.card, borderWidth: 1, borderColor: colors.line, padding: space.lg, gap: space.sm },
  stopTitle: { ...t.heading, color: colors.charcoal, flex: 1 },
});
