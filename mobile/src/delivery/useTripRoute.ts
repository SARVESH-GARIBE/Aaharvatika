import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { PartnerTripView } from "@aaharvatika/shared";
import { osrmUrl } from "./map-config";
import { fetchRoute, MAX_WAYPOINTS, roundCoord, routeTimes, type LngLatTuple } from "./routing";
import { hasPoint, isPending, orderedStops } from "./view";

export interface Position {
  latitude: number;
  longitude: number;
}

/**
 * The road route from the partner's position through the stops still to deliver (in order). One hook for the map and
 * the "next stop" card: they share the same query key, so there is a single request however many places show it.
 * `positionFresh` false (an old fix): the route is still drawn, but no time is given from a position that old.
 * A routing failure is not an error here: `route` is simply null and the callers say so.
 */
export function useTripRoute(trip: PartnerTripView, position: Position | null, positionFresh = true) {
  const stops = useMemo(() => orderedStops(trip).filter((s) => isPending(s) && hasPoint(s)), [trip]);
  const points: LngLatTuple[] = useMemo(() => {
    const line: LngLatTuple[] = [];
    if (position) line.push([position.longitude, position.latitude]);
    for (const s of stops) if (hasPoint(s)) line.push([s.longitude, s.latitude]);
    return line;
  }, [position, stops]);
  const base = osrmUrl();
  const key = ["partner", "route", position ? [roundCoord(position.latitude), roundCoord(position.longitude)] : null, stops.map((s) => s.id)] as const;
  const q = useQuery({ queryKey: key, queryFn: () => fetchRoute(base, points), enabled: base !== null && points.length >= 2, staleTime: 60_000, retry: false });
  const route = q.data ?? null;
  const truncated = points.length > MAX_WAYPOINTS;
  return { stops, points, configured: base !== null, route, fetching: q.isFetching, times: routeTimes(route, position !== null && positionFresh, truncated) };
}
