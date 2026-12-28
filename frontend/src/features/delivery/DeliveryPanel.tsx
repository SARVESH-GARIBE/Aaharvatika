import type { PublicTrackingView } from "@aaharvatika/shared";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { cardClass } from "../../components/ui/styles";
import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { formatDateTime } from "../../lib/format";
import { ETA_REASON, mapsLink, PUBLIC_STATUS } from "./labels";
import { RouteMap, type MapPoint } from "./RouteMap";

/** What the student sees of one delivery: the same whether they came by a tracking link or by signing in. */
export type DeliveryPanelView = Omit<PublicTrackingView, "expiresAt">;

const REFUSED: Record<string, string> = {
  DELIVERY_STATE: "Your delivery has not been marked as delivered yet. Please try again once it arrives.",
};

export interface ConfirmControl {
  pending: boolean;
  error: unknown;
  isError: boolean;
  onConfirm: () => void;
}

/**
 * Status, the time and place while it is on the way, and "Yes, received" once delivered. The server decides what is
 * in the view (no phone numbers, no other students, a fresh partner position only while on the way); this only shows it.
 * Everything about time is an estimate and says so; when the server could not give an honest one, it says why.
 */
export function DeliveryPanel({ view, confirm }: { view: DeliveryPanelView; confirm: ConfirmControl }) {
  const s = PUBLIC_STATUS[view.status];
  return (
    <>
      <Alert tone={s.tone} title={s.title}>
        {s.body}
      </Alert>
      {view.status === "ON_THE_WAY" ? <OnTheWay view={view} /> : null}
      {view.status === "NOT_STARTED" && view.destination === null ? <Alert tone="info">Tip: ask your mess for an address link so the delivery partner can find you faster.</Alert> : null}
      {view.canConfirm ? (
        <section className={`${cardClass} space-y-3 p-5`} aria-label="Confirm receipt">
          <p className="text-sm text-slate-700">Did you receive your food?</p>
          {confirm.isError ? <Alert tone="error">{confirm.error instanceof ApiError && REFUSED[confirm.error.code] ? REFUSED[confirm.error.code] : describeError(confirm.error).message}</Alert> : null}
          <Button variant="primary" className="w-full justify-center" loading={confirm.pending} onClick={confirm.onConfirm}>
            Yes, received
          </Button>
          <p className="text-xs text-slate-600">Confirming tells your mess the delivery is complete. It cannot be undone.</p>
        </section>
      ) : null}
      {view.status === "CONFIRMED" && view.confirmedAt ? <p className="text-sm text-slate-600">Confirmed on {formatDateTime(view.confirmedAt)}.</p> : null}
    </>
  );
}

function OnTheWay({ view }: { view: DeliveryPanelView }) {
  const points: MapPoint[] = [];
  if (view.destination) points.push({ id: "you", label: "You", kind: "you", ...view.destination });
  if (view.partnerLocation) points.push({ id: "partner", label: "Delivery", kind: "partner", latitude: view.partnerLocation.latitude, longitude: view.partnerLocation.longitude });
  return (
    <section className={`${cardClass} space-y-4 p-5`} aria-label="On the way">
      {view.eta ? (
        <div>
          <p className="text-3xl font-semibold text-charcoal">About {view.eta.minutes} min</p>
          <p className="text-xs text-slate-600">{view.eta.method === "ROAD" ? "An estimate by road, using the partner's own speed. It can change with traffic." : "An estimate from the partner's speed and distance. It can change with traffic."}</p>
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
      {points.length >= 2 ? <RouteMap points={points} title="You and the delivery partner" line={view.route?.coordinates ?? null} mapsHref={(p) => mapsLink(p.latitude, p.longitude)} /> : null}
    </section>
  );
}
