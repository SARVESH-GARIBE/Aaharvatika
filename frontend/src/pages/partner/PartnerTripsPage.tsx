import { DELAY_REASONS, type DelayReason, type PartnerStopView, type PartnerTripView } from "@aaharvatika/shared";
import { useState } from "react";
import { Navigate } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useLogout, useMe } from "../../features/auth/auth.hooks";
import { DELAY_LABEL, mapsLink, STOP_STATUS, TRIP_STATUS } from "../../features/delivery/labels";
import { useLocationSharing, useMyTrips, useTripActions, type Sharing } from "../../features/delivery/partner";
import type { MapPoint } from "../../features/delivery/RouteMap";
import { StreetMap } from "../../features/delivery/StreetMap";
import { describeError } from "../../lib/errors";

const card = "space-y-3 rounded-xl border border-line bg-white p-4";
const ORDER = { ACTIVE: 0, PLANNED: 1, COMPLETED: 2, CANCELLED: 3 } as const;

/** The delivery partner's website: their trips, each stop, and their position shared while a trip is on the road. */
export function PartnerTripsPage() {
  const memberships = useMe().data?.memberships.filter((m) => m.role === "DELIVERY_PARTNER") ?? [];
  const logout = useLogout();
  const [picked, setPicked] = useState<string | null>(null);
  const mess = memberships.find((m) => m.messId === picked) ?? memberships[0];
  if (!mess) return <Navigate to="/" replace />;
  return (
    <main className="mx-auto max-w-lg space-y-4 p-4">
      <PageHeader eyebrow={mess.messName} title="Your deliveries" actions={<Button onClick={() => logout.mutate()} loading={logout.isPending}>Sign out</Button>} />
      {memberships.length > 1 ? (
        <div className="flex flex-wrap gap-2">
          {memberships.map((m) => (
            <Button key={m.messId} variant={m.messId === mess.messId ? "primary" : "secondary"} onClick={() => setPicked(m.messId)}>
              {m.messName}
            </Button>
          ))}
        </div>
      ) : null}
      <Trips key={mess.messId} messId={mess.messId} />
    </main>
  );
}

function Trips({ messId }: { messId: string }) {
  const q = useMyTrips(messId);
  const [picked, setPicked] = useState<string | null>(null);
  if (q.isPending) return <ListSkeleton label="Loading your trips…" rows={3} />;
  if (!q.data) {
    return (
      <div className="space-y-2">
        <Alert tone="error">{describeError(q.error).message}</Alert>
        <Button onClick={() => void q.refetch()}>Try again</Button>
      </div>
    );
  }
  const trips = [...q.data.items].sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.serviceDate.localeCompare(a.serviceDate));
  // The trip on the road opens by itself, so a reloaded page carries on sharing.
  const open = trips.find((t) => t.id === picked) ?? trips.find((t) => t.status === "ACTIVE");
  if (trips.length === 0) return <EmptyState title="No trips yet">When the mess assigns you a delivery trip it appears here.</EmptyState>;
  return (
    <>
      <ul aria-label="Your trips" className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-white">
        {trips.map((t) => (
          <li key={t.id}>
            <button type="button" aria-current={t.id === open?.id} onClick={() => setPicked(t.id)} className={`flex w-full items-center justify-between gap-2 px-4 py-3 text-left ${t.id === open?.id ? "bg-brand-50" : ""}`}>
              <span>{`${t.serviceDate} · ${t.stops.length} ${t.stops.length === 1 ? "stop" : "stops"}`}</span>
              <Badge tone={TRIP_STATUS[t.status].tone}>{TRIP_STATUS[t.status].label}</Badge>
            </button>
          </li>
        ))}
      </ul>
      {open ? <Trip key={open.id} messId={messId} trip={open} /> : null}
    </>
  );
}

function Trip({ messId, trip }: { messId: string; trip: PartnerTripView }) {
  const { start, end, deliver, delay } = useTripActions(messId, trip.id);
  const active = trip.status === "ACTIVE";
  const sharing = useLocationSharing(messId, trip.id, trip.startedAt, active);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const stops = [...trip.stops].sort((a, b) => a.sequence - b.sequence);
  const left = stops.filter((s) => s.status === "ASSIGNED");

  const points: MapPoint[] = [];
  for (const s of stops) {
    if (s.latitude !== null && s.longitude !== null) points.push({ id: s.id, label: `${s.sequence}. ${s.studentName.split(" ")[0] ?? ""}`, latitude: s.latitude, longitude: s.longitude, kind: s.status === "ASSIGNED" ? "stop" : "done" });
  }
  if (sharing.state === "on") points.push({ id: "you", label: "You", latitude: sharing.latitude, longitude: sharing.longitude, kind: "you" });
  const failure = start.error ?? end.error ?? deliver.error;

  return (
    <section aria-label="Trip" className="space-y-3">
      {active ? <SharingStatus sharing={sharing} /> : null}
      {failure ? <Alert tone="error">{describeError(failure).message}</Alert> : null}
      {points.length > 0 && (active || trip.status === "PLANNED") ? <StreetMap points={points} title="Your stops" mapsHref={(p) => mapsLink(p.latitude, p.longitude)} /> : null}
      {trip.status === "PLANNED" ? (
        <Button variant="primary" className="w-full justify-center" loading={start.isPending} onClick={() => start.mutate()}>
          Start trip
        </Button>
      ) : null}
      {stops.map((s) => (
        <Stop key={s.id} stop={s} canDeliver={active && s.status === "ASSIGNED"} busy={deliver.isPending && deliver.variables === s.id} onDeliver={() => deliver.mutate(s.id)} />
      ))}
      {active ? (
        <>
          <DelayForm send={delay} />
          {confirmEnd ? (
            <div className={card}>
              <p className="text-sm">{left.length > 0 ? `${left.length} not marked delivered yet. ` : ""}Students will stop seeing your location.</p>
              <div className="flex gap-2">
                <Button variant="primary" loading={end.isPending} onClick={() => end.mutate()}>
                  Yes, end trip
                </Button>
                <Button onClick={() => setConfirmEnd(false)}>Keep going</Button>
              </div>
            </div>
          ) : (
            <Button className="w-full justify-center" onClick={() => setConfirmEnd(true)}>
              End trip
            </Button>
          )}
        </>
      ) : null}
    </section>
  );
}

function SharingStatus({ sharing }: { sharing: Sharing }) {
  if (sharing.state === "denied") return <Alert tone="warning" title="Location is blocked">Allow location for this site in your browser settings, then reload the page.</Alert>;
  if (sharing.state === "unavailable") return <Alert tone="warning">This browser cannot share a location. Use the phone app.</Alert>;
  if (sharing.state === "on") {
    return (
      <Alert tone="success" title="Sharing your location">
        {sharing.sentAt ? "Your mess can see where you are." : "Sending your first position…"} Keep this page open with the screen on: a browser stops sharing when you lock the phone or switch apps.
      </Alert>
    );
  }
  return <Alert tone="info">Finding your location…</Alert>;
}

function Stop({ stop, canDeliver, busy, onDeliver }: { stop: PartnerStopView; canDeliver: boolean; busy: boolean; onDeliver: () => void }) {
  return (
    <div className={card}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">{`${stop.sequence}. ${stop.studentName}`}</h2>
        <Badge tone={STOP_STATUS[stop.status].tone}>{STOP_STATUS[stop.status].label}</Badge>
      </div>
      <p className="text-sm">{stop.address}</p>
      {stop.instructions ? <p className="text-sm text-slate-600">{`Note: ${stop.instructions}`}</p> : null}
      <div className="flex flex-wrap items-center gap-3">
        {stop.latitude !== null && stop.longitude !== null ? (
          <a className="text-sm underline" href={mapsLink(stop.latitude, stop.longitude)} target="_blank" rel="noreferrer">
            Directions
          </a>
        ) : null}
        {canDeliver ? (
          <Button variant="primary" loading={busy} onClick={onDeliver} aria-label={`Mark ${stop.studentName} delivered`}>
            Mark delivered
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function DelayForm({ send }: { send: ReturnType<typeof useTripActions>["delay"] }) {
  const [reason, setReason] = useState<DelayReason | "">("");
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (reason) send.mutate({ reason, note: null, stopId: null }, { onSuccess: () => setReason("") });
      }}
    >
      <select aria-label="Reason for delay" className="min-h-10 flex-1 rounded-md border border-line bg-white px-3 text-sm" value={reason} onChange={(e) => setReason(e.target.value as DelayReason | "")}>
        <option value="">Running late?</option>
        {DELAY_REASONS.map((r) => (
          <option key={r} value={r}>
            {DELAY_LABEL[r]}
          </option>
        ))}
      </select>
      <Button type="submit" disabled={!reason} loading={send.isPending}>
        Tell the mess
      </Button>
      {send.isSuccess && !reason ? <p className="w-full text-sm text-slate-600">The mess has been told.</p> : null}
      {send.isError ? <p className="w-full text-sm text-red-800">{describeError(send.error).message}</p> : null}
    </form>
  );
}
