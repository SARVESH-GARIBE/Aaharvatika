import { PERMISSIONS, type TripSummary } from "@aaharvatika/shared";
import { useQueries } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import type { MapPoint } from "../../features/delivery/RouteMap";
import { StreetMap } from "../../features/delivery/StreetMap";
import { can } from "../../features/auth/permissions";
import { ErrorNote, formatDay, Section } from "../../features/billing/ui";
import * as deliveryApi from "../../features/delivery/delivery.api";
import { deliveryKeys, usePartners, useDeliveryStream, useTrips, type StreamState } from "../../features/delivery/delivery.queries";
import { DELAY_LABEL, mapsLink, TRIP_STATUS } from "../../features/delivery/labels";
import { TripPlanner } from "../../features/delivery/TripPlanner";
import { InviteKitchenStaffDialog } from "../../features/staff-invitations/StaffInvitations";
import { formatDateTime } from "../../lib/format";
import { useMess } from "../../routes/mess-context";

const STREAM_NOTE: Record<StreamState, { tone: "success" | "warning" | "neutral"; text: string }> = {
  connecting: { tone: "neutral", text: "Connecting…" },
  live: { tone: "success", text: "Live" },
  reconnecting: { tone: "warning", text: "Reconnecting…" },
  unavailable: { tone: "neutral", text: "Refreshes on a timer" },
};

/** The live-updates chip. When live updates are off, the screen reads again every 30 seconds instead. */
export function LiveChip({ state }: { state: StreamState }) {
  const s = STREAM_NOTE[state];
  return (
    <Badge tone={s.tone} className="self-center">
      <span aria-hidden="true" className={`size-1.5 rounded-full ${state === "live" ? "bg-success-600" : state === "reconnecting" ? "bg-warning-500" : "bg-slate-400"}`} />
      {s.text}
    </Badge>
  );
}

export function DeliveryPage() {
  const { membership } = useMess();
  if (!can(membership.role, PERMISSIONS.DELIVERY_MANAGE)) return <Alert tone="info" title="Delivery">Your role cannot manage deliveries.</Alert>;
  return <Delivery messId={membership.messId} />;
}

function Delivery({ messId }: { messId: string }) {
  const navigate = useNavigate();
  const stream = useDeliveryStream(messId);
  const trips = useTrips(messId);
  const partners = usePartners(messId);
  const [dialog, setDialog] = useState<"plan" | "invite" | null>(null);
  const base = `/m/${encodeURIComponent(messId)}/delivery`;
  const items = trips.data?.items ?? [];
  const live = items.filter((t) => t.status === "ACTIVE");
  const rest = items.filter((t) => t.status !== "ACTIVE");

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Mess"
        title="Delivery"
        description="Plan runs, send students their links and follow each delivery."
        actions={
          <>
            <LiveChip state={stream} />
            <Button variant="primary" onClick={() => setDialog("plan")}>
              Plan a trip
            </Button>
            <Button onClick={() => setDialog("invite")}>Invite delivery partner</Button>
          </>
        }
      />
      {stream === "unavailable" ? <Alert tone="info">Live updates are not available here, so this page re-reads every 30 seconds.</Alert> : null}

      {trips.isPending ? (
        <ListSkeleton label="Loading trips…" rows={3} />
      ) : trips.isError ? (
        <div className="space-y-3">
          <ErrorNote error={trips.error} />
          <Button onClick={() => void trips.refetch()}>Try again</Button>
        </div>
      ) : items.length === 0 ? (
        <EmptyState title="No delivery trips yet" action={<Button variant="primary" onClick={() => setDialog("plan")}>Plan your first trip</Button>}>
          A trip is one run for one delivery partner. You need a partner and students who chose home delivery.
        </EmptyState>
      ) : (
        <>
          {live.length > 0 ? (
            <Section title="On the road now">
              <LiveMap messId={messId} trips={live} />
              <TripList trips={live} base={base} />
            </Section>
          ) : null}
          <Section title={live.length > 0 ? "Other trips" : "Trips"}>{rest.length > 0 ? <TripList trips={rest} base={base} /> : <p className="text-sm text-slate-600">Nothing else yet.</p>}</Section>
          <DelayInbox messId={messId} trips={items.filter((t) => t.status !== "CANCELLED").slice(0, 8)} base={base} />
        </>
      )}

      <Section title="Delivery partners">
        {partners.isPending ? (
          <ListSkeleton label="Loading partners…" rows={1} />
        ) : partners.isError ? (
          <ErrorNote error={partners.error} />
        ) : (partners.data?.items ?? []).length === 0 ? (
          <p className="text-sm text-slate-600">No partners yet. Invite one: they open the link, sign in, and see their trips in the Aaharvatika app or on this website.</p>
        ) : (
          <ul aria-label="Delivery partners" className="divide-y divide-line text-sm">
            {partners.data!.items.map((p) => (
              <li key={p.memberId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
                <span className="font-semibold">{p.name ?? "Delivery partner"}</span>
                {p.email ? <span className="text-slate-600">{p.email}</span> : null}
                {p.active ? null : <Badge tone="neutral">Disabled</Badge>}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-slate-600">Pending invitations are listed on the Staff page, where you can cancel them.</p>
      </Section>

      {dialog === "plan" ? <TripPlanner messId={messId} onClose={() => setDialog(null)} onCreated={(id) => void navigate(`${base}/${encodeURIComponent(id)}`)} /> : null}
      {dialog === "invite" ? <InviteKitchenStaffDialog messId={messId} role="DELIVERY_PARTNER" onClose={() => setDialog(null)} /> : null}
    </div>
  );
}

/** Every delivery partner who is out now, with all their stops, on one map. A position that stopped updating is marked. */
function LiveMap({ messId, trips }: { messId: string; trips: TripSummary[] }) {
  // The list carries no stops, so each running trip is read too (live updates refresh these along with the list).
  const details = useQueries({ queries: trips.map((t) => ({ queryKey: deliveryKeys.trip(messId, t.id), queryFn: ({ signal }: { signal: AbortSignal }) => deliveryApi.getTrip(messId, t.id, signal) })) });
  const points: MapPoint[] = [];
  details.forEach((d) => {
    for (const st of d.data?.stops ?? []) {
      if (st.latitude === null || st.longitude === null || st.status === "CANCELLED") continue;
      const done = st.status === "CONFIRMED" || st.status === "DELIVERED";
      points.push({ id: st.id, label: `${st.sequence}. ${st.studentName}`, latitude: st.latitude, longitude: st.longitude, kind: done ? "done" : "stop" });
    }
  });
  for (const t of trips) {
    if (!t.lastLocation) continue;
    const { latitude, longitude, stale } = t.lastLocation;
    points.push({ id: t.id, label: stale ? `${t.partnerName} (last seen)` : t.partnerName, latitude, longitude, kind: "partner", faded: stale });
  }
  const waiting = trips.filter((t) => !t.lastLocation);
  return (
    <div className="mb-3 space-y-2">
      {waiting.length > 0 ? <p className="text-sm text-slate-600">No location yet from {waiting.map((t) => t.partnerName).join(", ")}.</p> : null}
      {points.length > 0 ? <StreetMap points={points} title="Delivery partners on the road" mapsHref={openInMaps} /> : null}
    </div>
  );
}
const openInMaps = (p: MapPoint) => mapsLink(p.latitude, p.longitude);

function TripList({ trips, base }: { trips: TripSummary[]; base: string }) {
  return (
    <ul aria-label="Trips" className="divide-y divide-line">
      {trips.map((t) => {
        const s = TRIP_STATUS[t.status];
        return (
          <li key={t.id}>
            <Link to={`${base}/${encodeURIComponent(t.id)}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-1 py-3 text-sm hover:bg-canvas">
              <span className="font-semibold text-charcoal">{formatDay(t.serviceDate, "short")}</span>
              <span className="text-slate-600">{t.partnerName}</span>
              <Badge tone={s.tone}>{s.label}</Badge>
              <span className="text-xs text-slate-600">
                {t.confirmedCount} of {t.stopCount} received
              </span>
              {t.status === "ACTIVE" ? (
                <span className="ml-auto text-xs text-slate-600">{t.lastLocation ? (t.lastLocation.stale ? `Last seen ${formatDateTime(t.lastLocation.at)}` : "Location live") : "No location yet"}</span>
              ) : null}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** Delays the partners reported, newest first, across the latest trips. */
function DelayInbox({ messId, trips, base }: { messId: string; trips: TripSummary[]; base: string }) {
  const results = useQueries({ queries: trips.map((t) => ({ queryKey: deliveryKeys.delays(messId, t.id), queryFn: ({ signal }: { signal: AbortSignal }) => deliveryApi.listDelays(messId, t.id, signal) })) });
  const loading = results.some((r) => r.isPending);
  const failed = results.some((r) => r.isError);
  const all = results.flatMap((r) => r.data?.items ?? []).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 10);
  return (
    <Section title="Delays reported">
      {loading && all.length === 0 ? (
        <ListSkeleton label="Loading delays…" rows={1} />
      ) : (
        <>
          {failed ? <p className="mb-2 text-xs text-red-700">Some delays could not be loaded.</p> : null}
          {all.length === 0 ? (
            <p className="text-sm text-slate-600">No delays reported.</p>
          ) : (
            <ul aria-label="Delays" className="divide-y divide-line text-sm">
              {all.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
                  <Badge tone="warning">{DELAY_LABEL[d.reason]}</Badge>
                  {d.note ? <span className="text-slate-700">{d.note}</span> : null}
                  <span className="text-xs text-slate-600">
                    {d.reportedBy}, {formatDateTime(d.createdAt)}
                  </span>
                  <Link to={`${base}/${encodeURIComponent(d.tripId)}`} className="ml-auto text-xs font-medium text-brand-700 hover:underline">
                    Open trip
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Section>
  );
}
