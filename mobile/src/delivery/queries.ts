import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReportDelayRequest } from "@aaharvatika/shared";
import { endTrip, getMyTrip, listMyTrips, listMyTripHistory, markDelivered, reportDelay, startTrip } from "./api";

export const tripsKey = (messId: string) => ["partner", messId, "trips"] as const;
export const tripKey = (messId: string, tripId: string) => ["partner", messId, "trip", tripId] as const;

/** The list is cheap and the dispatcher may add a trip while the partner waits, so it refreshes on its own. */
export const TRIPS_REFRESH_MS = 60_000;
export const TRIP_REFRESH_MS = 30_000;

export const useMyTrips = (messId: string) => useQuery({ queryKey: tripsKey(messId), queryFn: ({ signal }) => listMyTrips(messId, signal), refetchInterval: TRIPS_REFRESH_MS });
export const useTripHistory = (messId: string) => useQuery({ queryKey: [...tripsKey(messId), "history"], queryFn: ({ signal }) => listMyTripHistory(messId, signal) });
export const useMyTrip = (messId: string, tripId: string) => useQuery({ queryKey: tripKey(messId, tripId), queryFn: ({ signal }) => getMyTrip(messId, tripId, signal), refetchInterval: TRIP_REFRESH_MS });

/** After any change the trip and the list are re-read: the server owns the state (a stop can be confirmed by the student meanwhile). */
function useTripMutation<V>(messId: string, tripId: string, fn: (v: V) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: tripKey(messId, tripId) }), qc.invalidateQueries({ queryKey: tripsKey(messId) })]);
    },
  });
}

export const useStartTrip = (messId: string, tripId: string) => useTripMutation<void>(messId, tripId, () => startTrip(messId, tripId));
export const useEndTrip = (messId: string, tripId: string) => useTripMutation<void>(messId, tripId, () => endTrip(messId, tripId));
export const useMarkDelivered = (messId: string, tripId: string) => useTripMutation<string>(messId, tripId, (stopId) => markDelivered(messId, tripId, stopId));
export const useReportDelay = (messId: string, tripId: string) => useTripMutation<ReportDelayRequest>(messId, tripId, (b) => reportDelay(messId, tripId, b));
