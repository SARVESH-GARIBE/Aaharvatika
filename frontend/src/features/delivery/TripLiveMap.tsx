import { LiveMap } from "./LiveMap";
import type { MapPoint } from "./RouteMap";
import type { TripRouteView } from "@aaharvatika/shared";

/**
 * The dashboard's map section. Lazy-loaded (see DeliveryTripPage) so the map library is only fetched on this page.
 * The road line comes from the backend's route; before it arrives (or without it) a straight guide is drawn.
 */
export default function TripLiveMap({ points, route, mapsHref }: { points: MapPoint[]; route: TripRouteView | null; mapsHref: (p: MapPoint) => string }) {
  const partner = points.find((p) => p.kind === "partner");
  const stops = points.filter((p) => p.kind === "stop");
  const guide = [...(partner ? [partner] : []), ...stops].map((p) => [p.longitude, p.latitude] as [number, number]);
  return <LiveMap points={points} line={route?.route?.coordinates ?? null} guide={guide} title="Delivery partner and stops" mapsHref={mapsHref} />;
}
