import { PERMISSIONS, type TripStopView, type TripView } from "@aaharvatika/shared";
import { lazy, Suspense, useState } from "react";
import { Link, useParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { ArrowLeftIcon } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useToast } from "../../components/ui/Toast";
import { backLinkClass } from "../../components/ui/styles";
import { can } from "../../features/auth/permissions";
import { ErrorNote, formatDay, Section } from "../../features/billing/ui";
import { useDelays, useDeliveryStream, useTrip, useTripActions, useTripRoute } from "../../features/delivery/delivery.queries";
import { DELAY_LABEL, mapsLink, STOP_STATUS, TRIP_STATUS } from "../../features/delivery/labels";
import { LinkDialog } from "../../features/delivery/LinkDialog";
import { RouteMap, type MapPoint } from "../../features/delivery/RouteMap";
import { getStudent } from "../../features/students/students.api";
import { ApiError } from "../../lib/api-client";
import { formatDateTime } from "../../lib/format";
import { useMess } from "../../routes/mess-context";
import { NotFound } from "../../routes/NotFound";
import { LiveChip } from "./DeliveryPage";

// The street-map library is only fetched when this page is opened.
const TripLiveMap = lazy(() => import("../../features/delivery/TripLiveMap"));

export function DeliveryTripPage() {
  const { membership } = useMess();
  const { tripId = "" } = useParams();
  if (!can(membership.role, PERMISSIONS.DELIVERY_MANAGE)) return <Alert tone="info" title="Delivery">Your role cannot manage deliveries.</Alert>;
  return <Trip messId={membership.messId} tripId={tripId} />;
}

type Dialog = { kind: "cancel" | "complete" | "reopen" } | { kind: "withdraw"; stop: TripStopView } | { kind: "receive"; stop: TripStopView } | null;

function Trip({ messId, tripId }: { messId: string; tripId: string }) {
  const stream = useDeliveryStream(messId);
  const q = useTrip(messId, tripId);
  const routeQ = useTripRoute(messId, tripId, q.data?.status === "ACTIVE" || q.data?.status === "PLANNED");
  const delays = useDelays(messId, tripId);
  const actions = useTripActions(messId);
  const toast = useToast();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [link, setLink] = useState<{ stop: TripStopView; path: string; expiresAt: string; phone?: string } | null>(null);
  const [linkBusy, setLinkBusy] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<unknown>(null);
  const back = `/m/${encodeURIComponent(messId)}/delivery`;

  if (q.isPending) return <ListSkeleton label="Loading trip…" rows={3} />;
  if (q.isError) {
    if (q.error instanceof ApiError && q.error.status === 404) return <NotFound message="This trip does not exist in this mess." />;
    return (
      <div className="space-y-3">
        <ErrorNote error={q.error} />
        <Button onClick={() => void q.refetch()}>Try again</Button>
      </div>
    );
  }
  const trip: TripView = q.data;
  const s = TRIP_STATUS[trip.status];
  const closeDialog = () => {
    setDialog(null);
    actions.act.reset();
    actions.revokeTracking.reset();
    actions.confirmStop.reset();
  };

  async function makeLink(stop: TripStopView) {
    setLinkBusy(stop.id);
    setLinkError(null);
    try {
      const issued = await actions.issueTracking.mutateAsync({ tripId, stopId: stop.id });
      // The phone is only used to prepare a WhatsApp message in the messwala's own app; it is not stored here.
      const phone = await getStudent(messId, stop.studentId).then((x) => x.phone, () => undefined);
      setLink({ stop, path: issued.path, expiresAt: issued.expiresAt, ...(phone ? { phone } : {}) });
    } catch (error) {
      setLinkError(error);
    } finally {
      setLinkBusy(null);
    }
  }

  const points: MapPoint[] = [];
  for (const st of trip.stops) {
    if (st.latitude !== null && st.longitude !== null) points.push({ id: st.id, label: `${st.sequence}. ${st.studentName.split(" ")[0] ?? ""}`, latitude: st.latitude, longitude: st.longitude, kind: st.status === "CONFIRMED" || st.status === "DELIVERED" ? "done" : "stop" });
  }
  if (trip.lastLocation) points.push({ id: "partner", label: trip.partnerName.split(" ")[0] ?? "Partner", latitude: trip.lastLocation.latitude, longitude: trip.lastLocation.longitude, kind: "partner", faded: trip.lastLocation.stale });
  // The same road times the student sees for the next stop (the server works them out once, for every screen).
  const etaOf = (stopId: string): number | null => routeQ.data?.from === "POSITION" ? (routeQ.data.stops.find((x) => x.stopId === stopId)?.etaMinutes ?? null) : null;
  const missing = trip.stops.filter((st) => st.latitude === null).length;
  const canCancel = trip.status === "PLANNED" || trip.status === "ACTIVE";

  return (
    <div className="space-y-5">
      <Link to={back} className={backLinkClass} aria-label="Back to Delivery" title="Back to Delivery">
        <ArrowLeftIcon className="size-4" />
      </Link>
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-semibold sm:text-2xl">{formatDay(trip.serviceDate)}</h1>
        <Badge tone={s.tone}>{s.label}</Badge>
        <span className="text-sm text-slate-600">{trip.partnerName}</span>
        <span className="ml-auto flex flex-wrap items-center gap-2">
          <LiveChip state={stream} />
          {canCancel ? <Button size="sm" onClick={() => setDialog({ kind: "complete" })}>End trip</Button> : null}
          {canCancel ? <Button size="sm" variant="danger" onClick={() => setDialog({ kind: "cancel" })}>Cancel trip</Button> : null}
          {trip.status === "COMPLETED" ? <Button size="sm" onClick={() => setDialog({ kind: "reopen" })}>Reopen</Button> : null}
        </span>
      </header>
      {trip.completionReason === "TIMEOUT" ? <Alert tone="warning">This trip was ended automatically because it ran too long. You can reopen it.</Alert> : null}

      <Section title="Where it is">
        <TripLocation trip={trip} />
        {points.length > 0 ? (
          <Suspense fallback={<RouteMap points={points} title="Delivery partner and stops" mapsHref={(p) => mapsLink(p.latitude, p.longitude)} />}>
            <TripLiveMap points={points} route={routeQ.data ?? null} mapsHref={(p) => mapsLink(p.latitude, p.longitude)} />
          </Suspense>
        ) : <p className="text-sm text-slate-600">No map yet: no stop has a map location, and the partner has not shared theirs.</p>}
        {missing > 0 ? <p className="mt-2 text-xs text-slate-600">{missing} {missing === 1 ? "stop has" : "stops have"} no map location, so no arrival time can be shown to them.</p> : null}
      </Section>

      <Section title={`Stops (${trip.stops.filter((x) => x.status === "CONFIRMED").length} of ${trip.stops.length} received)`}>
        <ErrorNote error={linkError} />
        <ol aria-label="Stops" className="divide-y divide-line">
          {trip.stops.map((st) => {
            const status = STOP_STATUS[st.status];
            const open = st.status === "ASSIGNED" || st.status === "DELIVERED";
            return (
              <li key={st.id} className="space-y-1.5 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="w-6 text-xs font-semibold text-slate-500">{st.sequence}</span>
                  <span className="font-semibold">{st.studentName}</span>
                  <Badge tone={status.tone}>{status.label}</Badge>
                  {st.status === "ASSIGNED" && etaOf(st.id) !== null ? <span className="text-xs font-medium text-charcoal">About {etaOf(st.id)} min by road (estimate)</span> : null}
                  {st.confirmedAt ? <span className="text-xs text-slate-600">{st.confirmedBy === "MESSWALA" ? "Marked received by you" : "Confirmed by the student"}, {formatDateTime(st.confirmedAt)}</span> : st.deliveredAt ? <span className="text-xs text-slate-600">Delivered {formatDateTime(st.deliveredAt)}</span> : null}
                </div>
                <p className="pl-9 text-slate-700">{st.address}</p>
                {st.instructions ? <p className="pl-9 text-xs text-slate-600">Note: {st.instructions}</p> : null}
                {open && trip.status !== "CANCELLED" ? (
                  <div className="flex flex-wrap gap-2 pl-9">
                    <Button size="xs" loading={linkBusy === st.id} onClick={() => void makeLink(st)}>
                      Tracking link
                    </Button>
                    <Button size="xs" variant="ghost" onClick={() => setDialog({ kind: "withdraw", stop: st })}>
                      Withdraw link
                    </Button>
                    {st.status === "DELIVERED" ? (
                      <Button size="xs" onClick={() => setDialog({ kind: "receive", stop: st })}>
                        Mark received
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
      </Section>

      <Section title="Delays reported">
        {delays.isPending ? (
          <ListSkeleton label="Loading delays…" rows={1} />
        ) : delays.isError ? (
          <ErrorNote error={delays.error} />
        ) : delays.data.items.length === 0 ? (
          <p className="text-sm text-slate-600">No delays reported on this trip.</p>
        ) : (
          <ul aria-label="Delays" className="divide-y divide-line text-sm">
            {delays.data.items.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
                <Badge tone="warning">{DELAY_LABEL[d.reason]}</Badge>
                {d.note ? <span className="text-slate-700">{d.note}</span> : null}
                <span className="text-xs text-slate-600">{formatDateTime(d.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {link ? (
        <LinkDialog
          title="Tracking link"
          path={link.path}
          expiresAt={link.expiresAt}
          intro="Send this link so they can follow their delivery:"
          studentName={link.stop.studentName}
          phone={link.phone}
          message={`Hi ${link.stop.studentName.split(" ")[0] ?? ""}, follow your meal delivery here:`}
          onClose={() => setLink(null)}
        />
      ) : null}

      {dialog && (dialog.kind === "cancel" || dialog.kind === "complete" || dialog.kind === "reopen") ? (
        <ConfirmDialog
          title={dialog.kind === "cancel" ? "Cancel this trip?" : dialog.kind === "complete" ? "End this trip now?" : "Reopen this trip?"}
          confirmLabel={dialog.kind === "cancel" ? "Cancel trip" : dialog.kind === "complete" ? "End trip" : "Reopen trip"}
          tone={dialog.kind === "cancel" ? "danger" : "primary"}
          pending={actions.act.isPending}
          error={actions.act.error}
          onCancel={closeDialog}
          onConfirm={() => actions.act.mutate({ tripId, action: dialog.kind }, { onSuccess: () => (closeDialog(), toast.show("success", "Trip updated.")) })}
        >
          <p>{dialog.kind === "cancel" ? "No further deliveries will be made on this trip, and students' tracking links will say it was cancelled." : dialog.kind === "complete" ? "Stops not yet delivered stay open. The partner stops sharing their location." : "The trip goes back on the road. This works for a short time after it ended."}</p>
        </ConfirmDialog>
      ) : null}
      {dialog?.kind === "withdraw" ? (
        <ConfirmDialog
          title={`Withdraw ${dialog.stop.studentName}'s tracking link?`}
          confirmLabel="Withdraw link"
          tone="danger"
          pending={actions.revokeTracking.isPending}
          error={actions.revokeTracking.error}
          onCancel={closeDialog}
          onConfirm={() => actions.revokeTracking.mutate({ tripId, stopId: dialog.stop.id }, { onSuccess: () => (closeDialog(), toast.show("success", "Link withdrawn. It no longer works.")) })}
        >
          <p>The link stops working at once. You can make a new one.</p>
        </ConfirmDialog>
      ) : null}
      {dialog?.kind === "receive" ? (
        <ConfirmDialog
          title={`Mark ${dialog.stop.studentName} as received?`}
          confirmLabel="Mark received"
          pending={actions.confirmStop.isPending}
          error={actions.confirmStop.error}
          onCancel={closeDialog}
          onConfirm={() => actions.confirmStop.mutate({ tripId, stopId: dialog.stop.id }, { onSuccess: () => (closeDialog(), toast.show("success", "Marked as received.")) })}
        >
          <p>Use this only if the student told you they got their food. It is recorded as confirmed by you, not by the student.</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

function TripLocation({ trip }: { trip: TripView }) {
  if (trip.status === "PLANNED") return <p className="mb-3 text-sm text-slate-600">The partner has not started this trip. Their location is shared only while it is on the road.</p>;
  if (trip.status !== "ACTIVE") return trip.lastLocation ? <p className="mb-3 text-sm text-slate-600">Last known position: {formatDateTime(trip.lastLocation.at)}.</p> : null;
  if (!trip.lastLocation) return <p className="mb-3 text-sm text-slate-600">On the road, waiting for the partner&apos;s first location.</p>;
  const l = trip.lastLocation;
  return l.stale ? (
    <Alert tone="warning" className="mb-3">
      Not live: the partner&apos;s phone last reported {formatDateTime(l.at)}. The position below is where they were then.
    </Alert>
  ) : (
    <p className="mb-3 text-sm text-slate-700">Live: updated {l.ageSeconds < 10 ? "just now" : `${l.ageSeconds} seconds ago`}.</p>
  );
}
