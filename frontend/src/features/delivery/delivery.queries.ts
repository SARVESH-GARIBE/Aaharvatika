import type { DeliveryAddressInput, TripView } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ApiError } from "../../lib/api-client";
import * as api from "./delivery.api";

export const deliveryKeys = {
  all: (messId: string) => ["mess", messId, "delivery"] as const,
  trips: (messId: string) => ["mess", messId, "delivery", "trips"] as const,
  trip: (messId: string, tripId: string) => ["mess", messId, "delivery", "trip", tripId] as const,
  route: (messId: string, tripId: string) => ["mess", messId, "delivery", "route", tripId] as const,
  delays: (messId: string, tripId: string) => ["mess", messId, "delivery", "delays", tripId] as const,
  partners: (messId: string) => ["mess", messId, "delivery", "partners"] as const,
  address: (messId: string, studentId: string) => ["mess", messId, "delivery", "address", studentId] as const,
};

export const useTrips = (messId: string, filter: { status?: string; date?: string } = {}) =>
  useQuery({
    queryKey: [...deliveryKeys.trips(messId), filter],
    queryFn: ({ signal }) => api.listTrips(messId, filter, signal),
    // Live updates announce new positions, not silence: re-read so a phone that stopped reporting turns into "last seen".
    refetchInterval: (query) => (query.state.data?.items.some((t) => t.status === "ACTIVE") ? 30_000 : false),
  });

export const useTrip = (messId: string, tripId: string) => useQuery({ queryKey: deliveryKeys.trip(messId, tripId), queryFn: ({ signal }) => api.getTrip(messId, tripId, signal) });
/** The remaining road for one trip. Under `all`, so every live `delivery` event (a new GPS fix, a delivered stop) re-reads it. */
export const useTripRoute = (messId: string, tripId: string, enabled: boolean) =>
  useQuery({ queryKey: deliveryKeys.route(messId, tripId), queryFn: ({ signal }) => api.getTripRoute(messId, tripId, signal), enabled, staleTime: 10_000, retry: false });
export const useDelays = (messId: string, tripId: string) => useQuery({ queryKey: deliveryKeys.delays(messId, tripId), queryFn: ({ signal }) => api.listDelays(messId, tripId, signal) });
export const usePartners = (messId: string) => useQuery({ queryKey: deliveryKeys.partners(messId), queryFn: ({ signal }) => api.listPartners(messId, signal) });
export const useStudentAddress = (messId: string, studentId: string) => useQuery({ queryKey: deliveryKeys.address(messId, studentId), queryFn: ({ signal }) => api.getStudentAddress(messId, studentId, signal) });

export function useTripActions(messId: string) {
  const client = useQueryClient();
  const refresh = (data?: TripView) => {
    if (data) client.setQueryData(deliveryKeys.trip(messId, data.id), data);
    void client.invalidateQueries({ queryKey: deliveryKeys.trips(messId) });
    void client.invalidateQueries({ queryKey: deliveryKeys.all(messId) });
  };
  return {
    create: useMutation({ mutationFn: (body: Parameters<typeof api.createTrip>[1]) => api.createTrip(messId, body), onSuccess: refresh }),
    act: useMutation({ mutationFn: (v: { tripId: string; action: "cancel" | "complete" | "reopen" }) => api.tripAction(messId, v.tripId, v.action), onSuccess: refresh }),
    confirmStop: useMutation({ mutationFn: (v: { tripId: string; stopId: string }) => api.confirmStop(messId, v.tripId, v.stopId), onSuccess: refresh }),
    issueTracking: useMutation({ mutationFn: (v: { tripId: string; stopId: string }) => api.issueTrackingLink(messId, v.tripId, v.stopId) }),
    revokeTracking: useMutation({ mutationFn: (v: { tripId: string; stopId: string }) => api.revokeTrackingLink(messId, v.tripId, v.stopId) }),
  };
}

export function useAddressActions(messId: string, studentId: string) {
  const client = useQueryClient();
  return {
    save: useMutation({
      mutationFn: (body: DeliveryAddressInput) => api.saveStudentAddress(messId, studentId, body),
      onSuccess: (data) => client.setQueryData(deliveryKeys.address(messId, studentId), data),
    }),
    issueLink: useMutation({ mutationFn: () => api.issueAddressLink(messId, studentId) }),
    revokeLink: useMutation({ mutationFn: () => api.revokeAddressLink(messId, studentId) }),
  };
}

export type StreamState = "connecting" | "live" | "reconnecting" | "unavailable";

/**
 * Live trip updates for the messwala. The server sends `delivery` ({ tripId }) when a trip or stop changes; each one
 * re-reads the trips (the event carries no data on purpose). A dropped connection reconnects by itself and re-reads
 * on return, so nothing announced meanwhile is lost; `resync` (the server's database listener reconnected) does too.
 *
 * A browser gives up for good when the server answers anything but a stream (for example the 502 a proxy sends while
 * the backend restarts), so this reopens the stream itself, waiting longer after each failure (3 s up to 60 s). Until it
 * has ever been open the screen reports "unavailable" (live delivery may simply be off: the server answers 204) and
 * re-reads on a timer instead; it still tries again every minute, so a deploy never leaves a page stuck.
 */
export function useDeliveryStream(messId: string): StreamState {
  const client = useQueryClient();
  const [state, setState] = useState<StreamState>(typeof EventSource === "undefined" ? "unavailable" : "connecting");

  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    const reread = () => void client.invalidateQueries({ queryKey: deliveryKeys.all(messId) });
    let source: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let everOpened = false;
    let failures = 0;
    let stopped = false;

    const connect = () => {
      const current = new EventSource(api.deliveryStreamUrl(messId));
      source = current;
      current.addEventListener("open", () => {
        // After a drop, anything announced meanwhile was missed.
        if (everOpened) reread();
        everOpened = true;
        failures = 0;
        setState("live");
      });
      current.addEventListener("delivery", reread);
      current.addEventListener("resync", reread);
      current.addEventListener("error", () => {
        if (stopped) return;
        if (current.readyState !== EventSource.CLOSED) return setState(everOpened ? "reconnecting" : "connecting"); // the browser retries
        // Refused for good: open a new one after a pause.
        current.close();
        failures += 1;
        setState(everOpened ? "reconnecting" : "unavailable");
        timer = setTimeout(connect, Math.min(60_000, 3_000 * 2 ** (failures - 1)));
      });
    };
    setState("connecting");
    connect();
    return () => {
      stopped = true;
      clearTimeout(timer);
      source?.close();
    };
  }, [messId, client]);

  // Without live updates the screen still moves: it re-reads every 30 seconds.
  useEffect(() => {
    if (state !== "unavailable") return;
    const timer = setInterval(() => void client.invalidateQueries({ queryKey: deliveryKeys.all(messId) }), 30_000);
    return () => clearInterval(timer);
  }, [state, messId, client]);

  return state;
}

// ── Student (public) ────────────────────────────────────────────────────────────────────────────────────────────
const final = (error: unknown) => error instanceof ApiError && [404, 410].includes(error.status);

/** While the delivery is on the way the page refreshes itself; otherwise it only waits for the run to start. */
export const useTracking = (token: string) =>
  useQuery({
    queryKey: ["delivery-tracking", token],
    queryFn: ({ signal }) => api.getPublicTracking(token, signal),
    retry: (count, error) => count < 2 && !final(error),
    refetchInterval: (query) => (query.state.data?.status === "ON_THE_WAY" ? 15_000 : query.state.data?.status === "NOT_STARTED" ? 60_000 : false),
    refetchOnWindowFocus: true,
  });

export function useConfirmReceipt(token: string) {
  const client = useQueryClient();
  return useMutation({ mutationFn: () => api.confirmReceipt(token), onSuccess: () => client.invalidateQueries({ queryKey: ["delivery-tracking", token] }) });
}

export const usePublicAddress = (token: string) =>
  useQuery({ queryKey: ["delivery-address", token], queryFn: ({ signal }) => api.getPublicAddress(token, signal), retry: (count, error) => count < 2 && !final(error), refetchOnWindowFocus: false });

export function useSavePublicAddress(token: string) {
  const client = useQueryClient();
  return useMutation({ mutationFn: (body: DeliveryAddressInput) => api.savePublicAddress(token, body), onSuccess: (data) => client.setQueryData(["delivery-address", token], data) });
}

/** The signed-in student's own delivery. Refreshes while it is on the way, slowly while it waits to start. */
export const useOwnDelivery = (messId: string) =>
  useQuery({
    queryKey: ["student", "delivery", messId],
    queryFn: ({ signal }) => api.getOwnDelivery(messId, signal),
    refetchInterval: (query) => (query.state.data?.delivery?.status === "ON_THE_WAY" ? 15_000 : query.state.data?.delivery?.status === "NOT_STARTED" ? 60_000 : false),
    refetchOnWindowFocus: true,
  });

export function useConfirmOwnReceipt(messId: string) {
  const client = useQueryClient();
  return useMutation({ mutationFn: (stopId: string) => api.confirmOwnReceipt(messId, stopId), onSuccess: () => client.invalidateQueries({ queryKey: ["student", "delivery", messId] }) });
}
