import type { PublicTrackingView } from "@aaharvatika/shared";
import { useParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { cardClass } from "../../components/ui/styles";
import { useConfirmReceipt, useTracking } from "../../features/delivery/delivery.queries";
import { ETA_REASON, mapsLink, PUBLIC_STATUS } from "../../features/delivery/labels";
import { RouteMap, type MapPoint } from "../../features/delivery/RouteMap";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { formatDateTime } from "../../lib/format";
import { LinkProblem, StudentShell } from "./delivery-shared";

const REFUSED: Record<string, string> = {
  DELIVERY_STATE: "Your delivery has not been marked as delivered yet. Please try again once it arrives.",
};

/**
 * The student's tracking page, opened from the link the mess shares. No account. The server decides what this link may
 * show: the student's own first name, the delivery's status, and the partner's position only while it is on the way
 * and fresh. Everything about the time is an estimate and says so; when the server could not give an honest one, the
 * page says why instead of guessing.
 */
export function TrackPage() {
  const { token = "" } = useParams();
  const q = useTracking(token);
  const confirm = useConfirmReceipt(token);
  const view = q.data;

  return (
    <StudentShell eyebrow={view?.messName ?? "Aaharvatika"} title={view ? `Hi ${view.studentFirstName}` : "Your delivery"}>
      {q.isPending ? (
        <ListSkeleton label="Loading your delivery…" rows={2} />
      ) : q.isError && !view ? (
        <LinkProblem error={q.error} retry={() => void q.refetch()} />
      ) : view ? (
        <>
          {q.isError ? <Alert tone="warning">Could not refresh just now. This is the last information we have, from {formatDateTime(new Date(q.dataUpdatedAt).toISOString())}.</Alert> : null}
          <Status view={view} />
          {view.status === "ON_THE_WAY" ? <OnTheWay view={view} /> : null}
          {view.status === "NOT_STARTED" && view.destination === null ? <Alert tone="info">Tip: ask your mess for an address link so the delivery partner can find you faster.</Alert> : null}
          {view.canConfirm ? (
            <section className={`${cardClass} space-y-3 p-5`} aria-label="Confirm receipt">
              <p className="text-sm text-slate-700">Did you receive your food?</p>
              {confirm.isError ? <Alert tone="error">{confirm.error instanceof ApiError && REFUSED[confirm.error.code] ? REFUSED[confirm.error.code] : describeError(confirm.error).message}</Alert> : null}
              <Button variant="primary" className="w-full justify-center" loading={confirm.isPending} onClick={() => confirm.mutate()}>
                Yes, received
              </Button>
              <p className="text-xs text-slate-600">Confirming tells your mess the delivery is complete. It cannot be undone.</p>
            </section>
          ) : null}
          {view.status === "CONFIRMED" && view.confirmedAt ? <p className="text-sm text-slate-600">Confirmed on {formatDateTime(view.confirmedAt)}.</p> : null}
          <p className="text-xs text-slate-500">This private link works until {formatDateTime(view.expiresAt)}. Do not share it.</p>
        </>
      ) : null}
    </StudentShell>
  );
}

function Status({ view }: { view: PublicTrackingView }) {
  const s = PUBLIC_STATUS[view.status];
  return (
    <Alert tone={s.tone} title={s.title}>
      {s.body}
    </Alert>
  );
}

function OnTheWay({ view }: { view: PublicTrackingView }) {
  const points: MapPoint[] = [];
  if (view.destination) points.push({ id: "you", label: "You", kind: "you", ...view.destination });
  if (view.partnerLocation) points.push({ id: "partner", label: "Delivery", kind: "partner", latitude: view.partnerLocation.latitude, longitude: view.partnerLocation.longitude });
  return (
    <section className={`${cardClass} space-y-4 p-5`} aria-label="On the way">
      {view.eta ? (
        <div>
          <p className="text-3xl font-semibold text-charcoal">About {view.eta.minutes} min</p>
          <p className="text-xs text-slate-600">An estimate from the partner&apos;s speed and distance. It can change with traffic.</p>
        </div>
      ) : (
        <p className="text-sm text-slate-700">{(view.etaUnavailableReason && ETA_REASON[view.etaUnavailableReason]) || "No arrival time yet."}</p>
      )}
      {view.stopsAhead !== null && view.stopsAhead > 0 ? (
        <p className="text-sm text-slate-700">
          {view.stopsAhead} {view.stopsAhead === 1 ? "delivery" : "deliveries"} before yours.
        </p>
      ) : view.stopsAhead === 0 ? (
        <p className="text-sm font-medium text-charcoal">You are next.</p>
      ) : null}
      {view.partnerLocation ? (
        <p className="text-xs text-slate-600">{view.partnerLocation.ageSeconds < 10 ? "Location updated just now." : `Location updated ${view.partnerLocation.ageSeconds} seconds ago.`}</p>
      ) : (
        <p className="text-xs text-slate-600">The partner&apos;s live location is not available right now.</p>
      )}
      {points.length >= 2 ? <RouteMap points={points} title="You and the delivery partner" mapsHref={(p) => mapsLink(p.latitude, p.longitude)} /> : null}
    </section>
  );
}
