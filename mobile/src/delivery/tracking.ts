import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { Linking } from "react-native";
import { flushQueue, recordFixes, resumeAfterSignIn, setNativeStop } from "./tracking-core";
import { EXPIRED_COLLECT_MS } from "./location-queue";
import { initialSampling, PROFILE_OPTIONS, type SamplingProfile } from "./sampling";
import { clearRevoked, clearSession, locked, newSession, readRevoked, readSession, writeSession } from "./tracking-store";
import type { RawFix } from "./location-queue";

export const LOCATION_TASK = "aaharvatika-delivery-location";

/** What the partner is told. Never "working" unless it has been seen working. */
export type TrackingMode =
  /** No trip is being tracked. */
  | "off"
  /** The system is giving this app fixes even with the screen off (needs "Allow all the time" and the notification). */
  | "background"
  /** Fixes only while the app is on screen: the partner did not allow background location. */
  | "foreground-only"
  /** Location permission is denied (or was taken back). */
  | "denied"
  /** Location is switched off on the phone. */
  | "services-off"
  /** The server refused this account's uploads (403): tracking was stopped and the queue discarded. */
  | "unauthorized"
  /** The sign-in ended (401). Positions are kept on the phone and go up after the same person signs in again. */
  | "session-expired";

export interface PermissionState {
  foreground: boolean;
  background: boolean;
  canAskAgain: boolean;
}

export async function getPermissionState(): Promise<PermissionState> {
  const fg = await Location.getForegroundPermissionsAsync();
  const bg = fg.granted ? await Location.getBackgroundPermissionsAsync() : { granted: false };
  return { foreground: fg.granted, background: bg.granted, canAskAgain: fg.canAskAgain };
}

/**
 * Android asks in two steps: "while using the app" first, then (a separate system screen) "all the time". Background
 * tracking is only attempted when both are granted; the partner can still work with the first.
 */
export async function requestTrackingPermissions(): Promise<PermissionState> {
  const fg = await Location.requestForegroundPermissionsAsync();
  if (!fg.granted) return { foreground: false, background: false, canAskAgain: fg.canAskAgain };
  const bg = await Location.requestBackgroundPermissionsAsync();
  return { foreground: true, background: bg.granted, canAskAgain: fg.canAskAgain };
}

export const openPhoneSettings = () => Linking.openSettings();

let watcher: Location.LocationSubscription | null = null;

const toRaw = (l: Location.LocationObject): RawFix => ({
  latitude: l.coords.latitude,
  longitude: l.coords.longitude,
  accuracy: l.coords.accuracy,
  speed: l.coords.speed,
  heading: l.coords.heading,
  timestamp: l.timestamp,
});

/** Called by the location task and by the foreground watcher with whatever the system delivered. */
export async function handleLocations(locations: readonly Location.LocationObject[]): Promise<void> {
  if (locations.length === 0) return;
  if (!(await recordFixes(locations.map(toRaw)))) {
    // A fix arrived but nobody is being tracked: the session ended while the system kept the service running (or a stop
    // failed). Stop it now rather than keep collecting positions that are thrown away.
    if (!(await readSession())) await stopNative();
    return;
  }
  // Signed out by the server: positions are kept for the same account, but collecting for ever with nobody able to send
  // them helps no one. After a while the phone stops collecting (the queue is kept) until the partner signs in.
  const s = await readSession();
  if (s?.authExpiredAt && Date.now() - s.authExpiredAt > EXPIRED_COLLECT_MS) {
    await stopNative();
    return;
  }
  await applySampling();
  await flushQueue();
}

/**
 * Starts tracking a running trip. Returns the mode actually achieved; never throws for a refusal.
 * The foreground-service notification ("Aaharvatika is sharing your location for this delivery") is what keeps
 * Android from stopping the app while the screen is off. It is a requirement of the system, not decoration.
 */
export async function startTracking(messId: string, tripId: string, userId: string, options: { fresh?: boolean } = {}): Promise<TrackingMode> {
  let profile: SamplingProfile = "moving";
  // `fresh` is the partner pressing the button: it lifts a refusal. Anything automatic must not restart refused tracking.
  if (options.fresh) {
    await clearRevoked();
    // The partner pressed the button, so they are signed in: let the next upload find out whether the session is good.
    await resumeAfterSignIn(userId);
  } else {
    const revoked = await readRevoked();
    if (revoked && revoked.tripId === tripId && revoked.userId === userId) return "unauthorized";
  }
  if (!(await Location.hasServicesEnabledAsync())) return "services-off";
  let perm = await getPermissionState();
  if (!perm.foreground) perm = await requestTrackingPermissions();
  if (!perm.foreground) return "denied";

  await locked(async () => {
    const existing = await readSession();
    // The same trip, for the same account, keeps its queue (and clientSeq counter) across a restart; a different trip or
    // a different account starts fresh and never inherits what the other left behind.
    if (!existing || existing.tripId !== tripId || existing.messId !== messId || (existing.userId ?? null) !== userId) await writeSession(newSession(messId, tripId, userId));
    // A restarted task asks at the pace the session had settled on, not always the fast one.
    else profile = existing.sampling?.profile ?? "moving";
  });

  if (perm.background) {
    try {
      if (!(await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK))) {
        await Location.startLocationUpdatesAsync(LOCATION_TASK, {
          accuracy: Location.Accuracy.High,
          ...PROFILE_OPTIONS[profile],
          pausesUpdatesAutomatically: false,
          showsBackgroundLocationIndicator: true,
          foregroundService: {
            notificationTitle: "Aaharvatika delivery",
            notificationBody: "Sharing your location with students waiting for their meal.",
            notificationColor: "#C74732",
          },
        });
      }
      await stopForegroundWatcher();
      await markApplied(profile);
      return "background";
    } catch {
      // Falls through to the foreground-only mode below, and says so to the partner.
    }
  }
  await startForegroundWatcher(profile);
  await markApplied(profile);
  return "foreground-only";
}

async function startForegroundWatcher(profile: SamplingProfile = "moving") {
  if (watcher) return;
  watcher = await Location.watchPositionAsync({ accuracy: Location.Accuracy.High, ...PROFILE_OPTIONS[profile] }, (l) => void handleLocations([l]));
}

/** True while the on-screen watcher (the fallback without background permission) is collecting. */
export const isForegroundWatcherActive = (): boolean => watcher !== null;

async function markApplied(profile: SamplingProfile): Promise<void> {
  await locked(async () => {
    const cur = await readSession();
    if (cur) await writeSession({ ...cur, sampling: { ...(cur.sampling ?? initialSampling()), applied: profile } });
  });
}

/**
 * Tells the location service about a change of pace (moving <-> stationary). Only called when the chosen profile differs
 * from the last one applied. A failure leaves the old pace running (fixes keep coming) and is tried again on the next fix.
 */
async function applySampling(): Promise<void> {
  const s = await readSession();
  const want = s?.sampling?.profile ?? "moving";
  if (!s || want === (s.sampling?.applied ?? "moving")) return;
  try {
    if (watcher) {
      await stopForegroundWatcher();
      await startForegroundWatcher(want);
    } else if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK)) {
      // Starting an already-started task updates its request; the foreground service notification stays as it is.
      await Location.startLocationUpdatesAsync(LOCATION_TASK, {
        accuracy: Location.Accuracy.High,
        ...PROFILE_OPTIONS[want],
        pausesUpdatesAutomatically: false,
        showsBackgroundLocationIndicator: true,
        foregroundService: { notificationTitle: "Aaharvatika delivery", notificationBody: "Sharing your location with students waiting for their meal.", notificationColor: "#C74732" },
      });
    } else return;
    await markApplied(want);
  } catch {
    // Keep the pace we have.
  }
}

async function stopForegroundWatcher() {
  watcher?.remove();
  watcher = null;
}

/** Stops the phone collecting positions: the foreground watcher and the background task. Tries twice; never throws. */
export async function stopNative(): Promise<void> {
  await stopForegroundWatcher();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK)) await Location.stopLocationUpdatesAsync(LOCATION_TASK);
      return;
    } catch {
      // Try once more; if it still fails, the next fix that arrives finds no session and stops the task (handleLocations).
    }
  }
}
setNativeStop(stopNative);

/** Stops everything and forgets the session and its queue. A refusal marker (if any) is kept: see clearRevoked. */
export async function stopTracking(): Promise<void> {
  await stopNative();
  await clearSession();
}

/** Ends a trip's tracking after one last upload attempt, so a finished trip loses none. */
export async function finishTracking(): Promise<void> {
  try {
    await flushQueue({ force: true });
  } finally {
    await stopTracking();
    await clearRevoked();
  }
}

/**
 * Called when someone signs in. A refusal from an earlier sign-in is forgotten, and a tracking session that belongs to
 * another account is thrown away with its queue, so the new account starts clean and can never upload (or see) it.
 */
export async function prepareForSignIn(userId: string): Promise<void> {
  try {
    await clearRevoked();
    const s = await readSession();
    if (s && (s.userId ?? null) !== userId) await stopTracking();
    // The same account again: the positions saved while the session was out go up now, in their original order.
    else if (s && (await resumeAfterSignIn(userId))) void flushQueue({ force: true }).catch(() => undefined);
  } catch {
    // Signing in must never fail because of tracking housekeeping.
  }
}

/**
 * Signing out ends tracking for good: the phone must not keep collecting a signed-out person's position. One bounded
 * attempt to upload what is queued comes first (the session cookie is still valid at that moment); anything that does
 * not make it is discarded with the session. Never throws and never delays the sign-out by more than `timeoutMs`.
 */
export async function stopForSignOut(timeoutMs = 4_000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([flushQueue({ force: true }).catch(() => undefined), new Promise<void>((resolve) => (timer = setTimeout(resolve, timeoutMs)))]);
  } finally {
    if (timer) clearTimeout(timer);
    await stopTracking().catch(() => undefined);
    await clearRevoked().catch(() => undefined);
  }
}

export interface TrackingStatus {
  mode: TrackingMode;
  /** True when something on this phone is actually collecting positions (the background task or the on-screen watcher). */
  collecting: boolean;
  pending: number;
  lastFixAt: number | null;
  lastUploadAt: number | null;
  position: { latitude: number; longitude: number } | null;
}

/** Reads the real state from the system and storage each time, so a revoked permission is noticed. */
/** `tripId` set: a session for another trip counts as "off" for this one. */
export async function readTrackingStatus(tripId?: string): Promise<TrackingStatus> {
  // Read together: this runs every few seconds, and a refusal marker is only needed when there is no session.
  const [s, revoked] = await Promise.all([readSession(), readRevoked()]);
  const base = { collecting: false, pending: s?.queue.points.length ?? 0, lastFixAt: s?.lastFixAt ?? null, lastUploadAt: s?.lastUploadAt ?? null, position: s?.lastPosition ?? null };
  if (!s || (tripId && s.tripId !== tripId)) {
    return { mode: !s && revoked && (!tripId || revoked.tripId === tripId) ? "unauthorized" : "off", ...base };
  }
  if (s.authExpiredAt) return { mode: "session-expired", ...base };
  if (!(await Location.hasServicesEnabledAsync())) return { mode: "services-off", ...base };
  const perm = await getPermissionState();
  if (!perm.foreground) return { mode: "denied", ...base };
  const started = await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).catch(() => false);
  return { mode: started && perm.background ? "background" : "foreground-only", ...base, collecting: started || watcher !== null };
}

/** Plain-language status for the partner. */
export function describeMode(mode: TrackingMode): { text: string; tone: "success" | "warning" | "danger" | "neutral" } {
  switch (mode) {
    case "background":
      return { text: "Sharing your location, even with the screen off", tone: "success" };
    case "foreground-only":
      return { text: "Sharing only while this screen is open", tone: "warning" };
    case "denied":
      return { text: "Location is not allowed. Students cannot see you", tone: "danger" };
    case "services-off":
      return { text: "Location is switched off on this phone", tone: "danger" };
    case "unauthorized":
      return { text: "Sharing stopped: this account is not allowed to share this trip", tone: "danger" };
    case "session-expired":
      return { text: "Your sign-in ended. Sign in again to send your saved positions", tone: "danger" };
    default:
      return { text: "Not sharing your location", tone: "neutral" };
  }
}

/** True when a fix is too old to call "live" (the server uses the same limit for what students see). */
export const isStaleFix = (lastFixAt: number | null, now: number, limitMs = 120_000): boolean => lastFixAt === null || now - lastFixAt > limitMs;

export const isTaskDefined = () => TaskManager.isTaskDefined(LOCATION_TASK);
