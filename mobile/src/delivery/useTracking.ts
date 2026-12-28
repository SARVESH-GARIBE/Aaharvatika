import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import * as Network from "expo-network";
import { flushQueue } from "./tracking-core";
import { getPermissionState, readTrackingStatus, startTracking, finishTracking, type TrackingMode, type TrackingStatus } from "./tracking";

const OFF: TrackingStatus = { mode: "off", collecting: false, pending: 0, lastFixAt: null, lastUploadAt: null, position: null };

/**
 * The tracking state of one trip, read from the phone itself every few seconds (so a permission taken back, a
 * switched-off GPS or an upload that keeps failing shows up), plus the actions the trip screen needs.
 */
export function useTracking(messId: string, tripId: string, tripStatus: string | undefined, userId: string | null) {
  const [status, setStatus] = useState<TrackingStatus>(OFF);
  const [online, setOnline] = useState(true);
  // A refusal leaves no session behind, so it is remembered here to be shown (until the partner returns from settings).
  const [refused, setRefused] = useState<TrackingMode | null>(null);
  // The partner pressed "Stop sharing": the screen must not switch sharing back on by itself until they ask again.
  const [paused, setPaused] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setStatus(await readTrackingStatus(tripId));
    } catch {
      setStatus(OFF);
    }
  }, [tripId]);

  const syncNow = useCallback(async () => {
    await flushQueue({ force: true }).catch(() => undefined);
    await refresh();
  }, [refresh]);

  /** `fresh`: the partner asked for it (a button), which lifts an earlier refusal; automatic restarts never do. */
  const turnOn = useCallback(
    async (fresh = false): Promise<TrackingMode> => {
      if (!userId) return "off"; // who is signed in is not known yet: nothing may be tracked for "nobody"
      if (fresh) setPaused(false);
      const mode = await startTracking(messId, tripId, userId, { fresh });
      setRefused(mode === "denied" || mode === "services-off" ? mode : null);
      await refresh();
      return mode;
    },
    [messId, tripId, userId, refresh],
  );

  const turnOff = useCallback(async () => {
    await finishTracking();
    await refresh();
  }, [refresh]);

  /** The partner's own "Stop sharing": one last upload attempt, then everything stops and stays stopped until they ask. */
  const stopSharing = useCallback(async () => {
    setPaused(true);
    await turnOff();
  }, [turnOff]);

  // Poll the status; refresh at once when the app comes back to the foreground.
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 5_000);
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") {
        setRefused(null);
        void syncNow();
      }
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [refresh, syncNow]);

  // Network: show it, and upload what was saved while offline the moment the phone is back online.
  useEffect(() => {
    let alive = true;
    void Network.getNetworkStateAsync().then((n) => alive && setOnline(n.isConnected !== false && n.isInternetReachable !== false)).catch(() => undefined);
    const sub = Network.addNetworkStateListener((n) => {
      const up = n.isConnected !== false && n.isInternetReachable !== false;
      setOnline(up);
      if (up) void syncNow();
    });
    return () => {
      alive = false;
      sub.remove();
    };
  }, [syncNow]);

  // After an app restart a running trip resumes sharing by itself, but only if the permission is already there:
  // a permission dialog must never appear without the partner having asked for it.
  useEffect(() => {
    if (tripStatus !== "ACTIVE" || status.mode !== "off" || refused || paused || !userId) return;
    let cancelled = false;
    void getPermissionState().then(async (p) => {
      if (!cancelled && p.foreground) await turnOn();
    });
    return () => {
      cancelled = true;
    };
  }, [tripStatus, status.mode, refused, paused, userId, turnOn]);

  // Recovery. A session can outlive the thing that was collecting for it: Android ended the background task (battery manager,
  // low memory, an update) or the app was restarted and the on-screen watcher is gone. The queue is still there, but nothing
  // adds to it and the students see the partner go quiet. Start collecting again (never asking for a permission: only when it
  // is already granted), at most every 30 s so a phone that keeps refusing is not hammered.
  const lastRecovery = useRef(0);
  useEffect(() => {
    const running = tripStatus === "ACTIVE" && (status.mode === "background" || status.mode === "foreground-only");
    if (!running || status.collecting || paused || !userId) return;
    if (Date.now() - lastRecovery.current < 30_000) return;
    lastRecovery.current = Date.now();
    void turnOn();
  }, [tripStatus, status.mode, status.collecting, paused, userId, turnOn]);

  // A trip that is over must not keep the phone tracking.
  useEffect(() => {
    if ((tripStatus === "COMPLETED" || tripStatus === "CANCELLED") && status.mode !== "off") void turnOff();
  }, [tripStatus, status.mode, turnOff]);

  const shown: TrackingStatus = refused && status.mode === "off" ? { ...status, mode: refused } : status;
  return { status: shown, online, turnOn, turnOff, stopSharing, syncNow, refresh };
}
