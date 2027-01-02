import type { PartnerTripView, ReportDelayRequest, UploadLocationsRequest } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api, ApiError } from "../../lib/api-client";

/** The delivery partner's own trips: the same calls the phone app makes. */
const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/delivery/my/trips`;
const tripPath = (messId: string, tripId: string) => `${base(messId)}/${encodeURIComponent(tripId)}`;
const key = (messId: string) => ["mess", messId, "delivery", "my"] as const;

export const useMyTrips = (messId: string) =>
  useQuery({ queryKey: key(messId), queryFn: ({ signal }) => api<{ items: PartnerTripView[] }>(base(messId), { signal }), refetchInterval: 30_000 });

export function useTripActions(messId: string, tripId: string) {
  const client = useQueryClient();
  const onSettled = () => client.invalidateQueries({ queryKey: key(messId) });
  return {
    start: useMutation({ mutationFn: () => api<PartnerTripView>(`${tripPath(messId, tripId)}/start`, { method: "POST" }), onSettled }),
    end: useMutation({ mutationFn: () => api<PartnerTripView>(`${tripPath(messId, tripId)}/end`, { method: "POST" }), onSettled }),
    deliver: useMutation({ mutationFn: (stopId: string) => api(`${tripPath(messId, tripId)}/stops/${encodeURIComponent(stopId)}/delivered`, { method: "POST" }), onSettled }),
    delay: useMutation({ mutationFn: (body: ReportDelayRequest) => api(`${tripPath(messId, tripId)}/delays`, { method: "POST", body }), onSettled }),
  };
}

type Point = UploadLocationsRequest["points"][number];
export type Sharing =
  | { state: "off" | "waiting" | "denied" | "unavailable" }
  | { state: "on"; latitude: number; longitude: number; sentAt: number | null };

const SEND_EVERY_MS = 10_000;

/**
 * Sends this browser's position while a trip is on the road. A browser can only do this while the page is open and the
 * screen is on, so the screen is asked to stay awake; the phone app is the one that carries on in the background.
 */
export function useLocationSharing(messId: string, tripId: string, startedAt: string | null, active: boolean): Sharing {
  const [sharing, setSharing] = useState<Sharing>({ state: "off" });

  useEffect(() => {
    if (!active) return setSharing({ state: "off" });
    if (!("geolocation" in navigator)) return setSharing({ state: "unavailable" });
    setSharing({ state: "waiting" });
    const began = startedAt ? Date.parse(startedAt) : Date.now();
    let queue: Point[] = [];
    let sending = false;
    let stopped = false;
    let lastSeq = -1;
    let first = true;

    const send = async () => {
      if (sending || stopped || queue.length === 0) return;
      sending = true;
      const batch = queue.slice(0, 100);
      try {
        await api(`${tripPath(messId, tripId)}/locations`, { method: "POST", body: { points: batch } });
        queue = queue.slice(batch.length);
        setSharing((s) => (s.state === "on" ? { ...s, sentAt: Date.now() } : s));
      } catch (err) {
        // No answer or a server problem: kept and tried again. A refusal will not change, so the batch is dropped.
        if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 429) queue = queue.slice(batch.length);
      } finally {
        sending = false;
      }
    };

    const take = ({ coords, timestamp }: GeolocationPosition) => {
      if (stopped) return;
      setSharing((s) => ({ state: "on", latitude: coords.latitude, longitude: coords.longitude, sentAt: s.state === "on" ? s.sentAt : null }));
      // One point a second at most, numbered by the second of the trip, so a reloaded page never reuses a number.
      const seq = Math.max(0, Math.floor((timestamp - began) / 1000));
      if (seq === lastSeq || coords.accuracy > 500) return;
      lastSeq = seq;
      queue.push({
        clientSeq: seq,
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracyM: coords.accuracy,
        speedMps: coords.speed !== null && coords.speed >= 0 && coords.speed <= 100 ? coords.speed : null,
        headingDeg: coords.heading !== null && coords.heading >= 0 && coords.heading <= 360 ? coords.heading : null,
        recordedAt: new Date(timestamp).toISOString(),
      });
      queue = queue.slice(-1000);
      if (first) {
        first = false;
        void send();
      }
    };
    const failed = (e: GeolocationPositionError) => {
      if (e.code === e.PERMISSION_DENIED) setSharing({ state: "denied" });
    };
    const options = { enableHighAccuracy: true, maximumAge: 5_000, timeout: 20_000 };
    const watch = navigator.geolocation.watchPosition(take, failed, options);
    const timer = setInterval(() => {
      // A partner who is standing still gets no updates, so ask: the map must not go stale.
      navigator.geolocation.getCurrentPosition(take, failed, options);
      void send();
    }, SEND_EVERY_MS);

    let lock: WakeLockSentinel | null = null;
    const keepAwake = () => {
      if (document.visibilityState !== "visible") return;
      navigator.wakeLock?.request("screen").then(
        (l) => (stopped ? void l.release() : void (lock = l)),
        () => undefined,
      );
    };
    keepAwake();
    document.addEventListener("visibilitychange", keepAwake);

    return () => {
      stopped = true;
      navigator.geolocation.clearWatch(watch);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", keepAwake);
      void lock?.release();
    };
  }, [messId, tripId, startedAt, active]);

  return sharing;
}
