import AsyncStorage from "@react-native-async-storage/async-storage";
import { emptyQueue, type QueueState } from "./location-queue";

/**
 * What tracking needs to survive an app restart or a swipe-away: which trip it is tracking and the fixes not yet
 * uploaded. Stored on the phone only. It holds GPS positions and ids (no password, token, phone number or address).
 */
export interface TrackingSession {
  messId: string;
  tripId: string;
  queue: QueueState;
  /** When the last fix was taken / uploaded (ms since epoch), for the status line. */
  lastFixAt: number | null;
  lastUploadAt: number | null;
  /** The newest fix, for the partner's own dot on the map. */
  lastPosition: { latitude: number; longitude: number } | null;
  failures: number;
  /** The server said the session ended: uploads wait until the partner signs in again. */
  needsLogin: boolean;
}

const KEY = "aaharvatika.delivery.tracking.v1";

export const newSession = (messId: string, tripId: string): TrackingSession => ({ messId, tripId, queue: emptyQueue(), lastFixAt: null, lastUploadAt: null, lastPosition: null, failures: 0, needsLogin: false });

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
