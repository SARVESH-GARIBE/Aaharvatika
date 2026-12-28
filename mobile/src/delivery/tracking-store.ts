import AsyncStorage from "@react-native-async-storage/async-storage";
import { emptyQueue, type QueueState } from "./location-queue";
import { initialSampling, type SamplingState } from "./sampling";

/**
 * What tracking needs to survive an app restart or a swipe-away: which trip it is tracking and the fixes not yet
 * uploaded. Stored on the phone only. It holds GPS positions and ids (no password, token, phone number or address).
 */
export interface TrackingSession {
  messId: string;
  tripId: string;
  /** Whose session this is. A different account never inherits it (missing in sessions written by older versions). */
  userId?: string | null;
  queue: QueueState;
  /** When the last fix was taken / uploaded (ms since epoch), for the status line. */
  lastFixAt: number | null;
  lastUploadAt: number | null;
  /** The newest fix, for the partner's own dot on the map. */
  lastPosition: { latitude: number; longitude: number } | null;
  failures: number;
  /**
   * Set (ms since epoch) when the server answered 401: the session ended. The queue is KEPT and uploads pause until the
   * same account signs in again (or a quiet probe succeeds). Cleared by a successful upload or a sign-in.
   */
  authExpiredAt?: number | null;
  /** The last quiet probe while expired, so a stream of fixes does not retry on every one. */
  lastProbeAt?: number | null;
  /** How often the GPS is being asked (missing in sessions written by older versions: treated as "moving"). */
  sampling?: SamplingState;
}

const KEY = "aaharvatika.delivery.tracking.v1";

export const newSession = (messId: string, tripId: string, userId: string | null = null): TrackingSession => ({ messId, tripId, userId, queue: emptyQueue(), lastFixAt: null, lastUploadAt: null, lastPosition: null, failures: 0, sampling: initialSampling() });

/** Every read-modify-write goes through here one at a time: the location task and the screen both write. */
let chain: Promise<unknown> = Promise.resolve();
export function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

const isSession = (v: unknown): v is TrackingSession => {
  const s = v as Partial<TrackingSession> | null;
  return !!s && typeof s.messId === "string" && typeof s.tripId === "string" && !!s.queue && Array.isArray(s.queue.points) && typeof s.queue.nextSeq === "number";
};

export async function readSession(): Promise<TrackingSession | null> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isSession(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export const writeSession = (s: TrackingSession) => AsyncStorage.setItem(KEY, JSON.stringify(s));
export const clearSession = () => AsyncStorage.removeItem(KEY);

/**
 * The server refused this account's uploads (401/403) and tracking was stopped. Kept so the screen does not restart
 * tracking by itself and can say why; it holds no positions. Cleared by an explicit "try again", a new sign-in, signing
 * out, or the end of the trip.
 */
export interface RevokedMarker {
  tripId: string;
  userId: string | null;
  at: number;
}
const REVOKED_KEY = "aaharvatika.delivery.tracking.revoked.v1";

export async function readRevoked(): Promise<RevokedMarker | null> {
  try {
    const raw = await AsyncStorage.getItem(REVOKED_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<RevokedMarker> | null;
    return v && typeof v.tripId === "string" ? { tripId: v.tripId, userId: typeof v.userId === "string" ? v.userId : null, at: typeof v.at === "number" ? v.at : 0 } : null;
  } catch {
    return null;
  }
}
export const writeRevoked = (m: RevokedMarker) => AsyncStorage.setItem(REVOKED_KEY, JSON.stringify(m));
export const clearRevoked = () => AsyncStorage.removeItem(REVOKED_KEY);
