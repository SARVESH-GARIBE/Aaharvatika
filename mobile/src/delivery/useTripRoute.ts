import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { PartnerTripView } from "@aaharvatika/shared";
import { getMyTripRoute, getTripRoute, type LngLatTuple } from "./route-api";
import { roundCoord, timesFromRoute } from "./routing";
import { hasPoint, isPending, orderedStops } from "./view";

export interface Position {
  latitude: number;
  longitude: number;
}

/** Who is asking: the partner on their own trip (their phone's position is passed along), or the mess owner. */
export type RouteViewer = { messId: string; as: "partner" | "owner" };

/**
 * The road route from the partner's position through the stops still to deliver (in order), from the backend. One hook
 * for the map and the "next stop" card: they share the same query key, so there is a single request however many places
 * show it. A failure is not an error here: `route` is simply null and the callers draw a straight guide and say so.
 * `positionFresh` false (an old fix): the phone's position is not sent, so the server uses only its own fresh one, if any,
 * and gives no time otherwise.
 */
export function useTripRoute(trip: PartnerTripView, position: Position | null, positionFresh: boolean, viewer: RouteViewer) {
  const stops = useMemo(() => orderedStops(trip).filter((s) => isPending(s) && hasPoint(s)), [trip]);
  const points: LngLatTuple[] = useMemo(() => {
    const line: LngLatTuple[] = [];
    if (position) line.push([position.longitude, position.latitude]);
    for (const s of stops) if (hasPoint(s)) line.push([s.longitude, s.latitude]);
    return line;
  }, [position, stops]);
  const phone = viewer.as === "partner" && position && positionFresh ? position : null;
  const key = ["route", viewer.as, viewer.messId, trip.id, phone ? [roundCoord(phone.latitude), roundCoord(phone.longitude)] : null, stops.map((s) => s.id)] as const;
  const q = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => (viewer.as === "partner" ? getMyTripRoute(viewer.messId, trip.id, phone, signal) : getTripRoute(viewer.messId, trip.id, signal)),
    enabled: trip.id !== "" && stops.length >= 1 && (trip.status === "ACTIVE" || trip.status === "PLANNED"),
    staleTime: 20_000,
    refetchInterval: trip.status === "ACTIVE" ? 30_000 : false,
    retry: false,
  });
  const view = q.data ?? null;
  const road = view?.route ?? null;
  return { stops, points, route: road, view, fetching: q.isFetching, times: timesFromRoute(view) };
}
