import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import { Linking, PermissionsAndroid, Platform } from "react-native";
import { flushQueue, recordFixes } from "./tracking-core";
import { clearSession, locked, newSession, readSession, writeSession } from "./tracking-store";
import type { RawFix } from "./location-queue";

export const LOCATION_TASK = "aaharvatika-delivery-location";

/** What the partner is told. Never "working" unless it has been seen working. */
export type TrackingMode =
  /** No trip is being tracked. */
  | "off"
  /** The location foreground service is running: Android keeps giving this app fixes with the screen off or the app minimized. */
  | "background"
  /** Fixes only while the app is on screen: Android did not let the foreground service start. */
  | "foreground-only"
  /** Location permission is denied (or was taken back). */
  | "denied"
  /** Location is switched off on the phone. */
  | "services-off";

/**
 * Only "while using the app" location is asked for. The app does NOT declare or request ACCESS_BACKGROUND_LOCATION:
 * a location foreground service (with its visible notification), started while the app is on screen, keeps the
 * while-in-use grant alive after the app is minimized or the screen is locked. expo-location documents this
 * ("a user-initiated foreground service ... does NOT require the background location permission"). See
 * docs/ANDROID_PERMISSIONS_AUDIT.md. Calling the background-permission functions on a build without the permission
 * in its manifest throws, so they must not be called here.
 */
export interface PermissionState {
  foreground: boolean;
  canAskAgain: boolean;
}

export async function getPermissionState(): Promise<PermissionState> {
  const fg = await Location.getForegroundPermissionsAsync();
  return { foreground: fg.granted, canAskAgain: fg.canAskAgain };
}

export async function requestTrackingPermissions(): Promise<PermissionState> {
  const fg = await Location.requestForegroundPermissionsAsync();
  return { foreground: fg.granted, canAskAgain: fg.canAskAgain };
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
  if (!(await recordFixes(locations.map(toRaw)))) return;
  await flushQueue({ onStopped: stopTracking });
}

/**
 * Android 13+ hides the "sharing your location" notice of a running trip unless notifications are allowed. It is asked
 * only when the partner presses a button to start sharing (never on an automatic restart), and the answer never blocks
 * the trip: after a refusal Android does not ask again, and tracking still runs (the service stays listed in the
 * system's "active apps").
 */
async function askToShowNotification(): Promise<void> {
  if (Platform.OS !== "android" || Number(Platform.Version) < 33) return;
  try {
    const name = "android.permission.POST_NOTIFICATIONS" as const;
    if (!(await PermissionsAndroid.check(name))) await PermissionsAndroid.request(name);
  } catch {
    // The notice is a courtesy; the trip does not depend on it.
  }
}

/**
 * Starts tracking a running trip. Returns the mode actually achieved; never throws for a refusal.
 * The foreground-service notification ("Aaharvatika is sharing your location for this delivery") is what keeps
 * Android from stopping the app while the screen is off. It is a requirement of the system, not decoration.
 */
export async function startTracking(messId: string, tripId: string, options: { fresh?: boolean } = {}): Promise<TrackingMode> {
  if (!(await Location.hasServicesEnabledAsync())) return "services-off";
  let perm = await getPermissionState();
  if (!perm.foreground) perm = await requestTrackingPermissions();
  if (!perm.foreground) return "denied";
  if (options.fresh) await askToShowNotification();

  await locked(async () => {
    const existing = await readSession();
    // The same trip keeps its queue (and clientSeq counter) across a restart; a different trip starts fresh.
    if (!existing || existing.tripId !== tripId || existing.messId !== messId) await writeSession(newSession(messId, tripId));
  });

  {
    try {
      if (!(await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK))) {
        await Location.startLocationUpdatesAsync(LOCATION_TASK, {
          accuracy: Location.Accuracy.High,
          timeInterval: 10_000,
          distanceInterval: 15,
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
      return "background";
    } catch {
      // Android refused to start the service (for example the app was not on screen): fall back to the foreground-only
      // mode below, and say so to the partner.
    }
  }
  await startForegroundWatcher();
  return "foreground-only";
}

async function startForegroundWatcher() {
  if (watcher) return;
  watcher = await Location.watchPositionAsync({ accuracy: Location.Accuracy.High, timeInterval: 10_000, distanceInterval: 15 }, (l) => void handleLocations([l]));
}

async function stopForegroundWatcher() {
  watcher?.remove();
  watcher = null;
}

/** Stops everything and forgets the session. Fixes not yet uploaded are flushed first (one try) so a finished trip loses none. */
export async function stopTracking(): Promise<void> {
  await stopForegroundWatcher();
  try {
    if (await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK)) await Location.stopLocationUpdatesAsync(LOCATION_TASK);
  } catch {
    // Already stopped.
  }
  await clearSession();
}

/** Ends a trip's tracking after one last upload attempt. */
export async function finishTracking(): Promise<void> {
  try {
    await flushQueue({ force: true });
  } finally {
    await stopTracking();
  }
}

export interface TrackingStatus {
  mode: TrackingMode;
  pending: number;
  lastFixAt: number | null;
  lastUploadAt: number | null;
  needsLogin: boolean;
  position: { latitude: number; longitude: number } | null;
}

/** Reads the real state from the system and storage each time, so a revoked permission is noticed. */
/** `tripId` set: a session for another trip counts as "off" for this one. */
export async function readTrackingStatus(tripId?: string): Promise<TrackingStatus> {
  const s = await readSession();
  const base = { pending: s?.queue.points.length ?? 0, lastFixAt: s?.lastFixAt ?? null, lastUploadAt: s?.lastUploadAt ?? null, needsLogin: s?.needsLogin ?? false, position: s?.lastPosition ?? null };
  if (!s || (tripId && s.tripId !== tripId)) return { mode: "off", ...base };
  if (!(await Location.hasServicesEnabledAsync())) return { mode: "services-off", ...base };
  const perm = await getPermissionState();
  if (!perm.foreground) return { mode: "denied", ...base };
  const started = await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK).catch(() => false);
  return { mode: started ? "background" : "foreground-only", ...base };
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
    default:
      return { text: "Not sharing your location", tone: "neutral" };
  }
}

/** True when a fix is too old to call "live" (the server uses the same limit for what students see). */
export const isStaleFix = (lastFixAt: number | null, now: number, limitMs = 120_000): boolean => lastFixAt === null || now - lastFixAt > limitMs;

export const isTaskDefined = () => TaskManager.isTaskDefined(LOCATION_TASK);
