import { DELIVERY, type UploadLocationsRequest } from "@aaharvatika/shared";

/**
 * The phone's outbox of GPS fixes, kept as plain data so every rule is testable: a fix is queued the moment the
 * phone takes it, uploaded in batches, and removed only after the server accepted it. Offline, in the background and
 * across an app restart nothing is dropped except what could never be accepted or is far too old to matter.
 */
export type Fix = UploadLocationsRequest["points"][number];

/** What the location task hands over. */
export interface RawFix {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  speed: number | null;
  heading: number | null;
  /** Milliseconds since the epoch, as expo-location reports it. */
  timestamp: number;
}

export interface QueueState {
  /** Next clientSeq. It only goes up for a trip, so a retried upload is recognised by the server as a duplicate. */
  nextSeq: number;
  /** Ordered by recordedAt (and so by clientSeq). */
  points: Fix[];
}

export const emptyQueue = (): QueueState => ({ nextSeq: 0, points: [] });

/** An hour of fixes every few seconds; beyond this the OLDEST go first (the newest say where the partner is). */
export const MAX_QUEUED = 2_000;
/** A fix older than this is no longer worth sending: the live map never shows it. */
export const MAX_AGE_MS = 6 * 60 * 60_000;

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

export function toFix(raw: RawFix, clientSeq: number): Fix | null {
  if (!finite(raw.latitude) || !finite(raw.longitude) || Math.abs(raw.latitude) > 90 || Math.abs(raw.longitude) > 180) return null;
  if (!finite(raw.timestamp)) return null;
  // A fix the server would refuse for its accuracy tells nothing useful: do not queue it.
  if (finite(raw.accuracy) && raw.accuracy > DELIVERY.maxAccuracyM) return null;
  return {
    clientSeq,
    latitude: raw.latitude,
    longitude: raw.longitude,
    accuracyM: finite(raw.accuracy) && raw.accuracy >= 0 ? raw.accuracy : null,
    // Some phones report -1 for "unknown": the server accepts 0..100 only.
    speedMps: finite(raw.speed) && raw.speed >= 0 && raw.speed <= 100 ? raw.speed : null,
    headingDeg: finite(raw.heading) && raw.heading >= 0 && raw.heading <= 360 ? raw.heading : null,
    recordedAt: new Date(raw.timestamp).toISOString(),
  };
}

/**
 * Adds fixes: drops unusable ones and repeats (the OS can deliver the same fix twice), gives each a clientSeq, keeps
 * the queue ordered by time, and trims it to MAX_QUEUED / MAX_AGE_MS. Never mutates the input.
 */
export function enqueue(state: QueueState, raws: readonly RawFix[], now: number): QueueState {
  const seen = new Set(state.points.map((p) => p.recordedAt));
  const ordered = [...raws].filter((r) => finite(r.timestamp)).sort((a, b) => a.timestamp - b.timestamp);
  let nextSeq = state.nextSeq;
  const added: Fix[] = [];
  for (const raw of ordered) {
    const iso = finite(raw.timestamp) ? new Date(raw.timestamp).toISOString() : "";
    if (seen.has(iso)) continue;
    const fix = toFix(raw, nextSeq);
    if (!fix) continue;
    seen.add(iso);
    nextSeq += 1;
    added.push(fix);
  }
  // A late-arriving older fix goes in its place by time, but its clientSeq is already issued: order by time only for sending.
  let points = [...state.points, ...added].sort((a, b) => (a.recordedAt < b.recordedAt ? -1 : a.recordedAt > b.recordedAt ? 1 : a.clientSeq - b.clientSeq));
  const oldest = new Date(now - MAX_AGE_MS).toISOString();
  points = points.filter((p) => p.recordedAt >= oldest);
  if (points.length > MAX_QUEUED) points = points.slice(points.length - MAX_QUEUED);
  return { nextSeq, points };
}

/** The next batch to send: oldest first, never more than the server accepts in one call. */
export const nextBatch = (state: QueueState, max: number = DELIVERY.maxPointsPerBatch): Fix[] => state.points.slice(0, Math.max(0, max));

/** Removes what the server has accepted (or what can never be accepted). */
export function ack(state: QueueState, sent: readonly Fix[]): QueueState {
  const gone = new Set(sent.map((p) => p.clientSeq));
  return { nextSeq: state.nextSeq, points: state.points.filter((p) => !gone.has(p.clientSeq)) };
}

/** Retry delay after `failures` failed uploads in a row: 5 s, 10 s, 20 s ... capped at 2 minutes. */
export const retryDelayMs = (failures: number): number => Math.min(120_000, 5_000 * 2 ** Math.max(0, failures - 1));

export type UploadVerdict = "retry" | "drop-batch" | "stop-tracking" | "unauthorized" | "session-expired";

/**
 * What to do with a batch the server did not accept:
 *  - no answer / 5xx / 429 / timeout: keep it, retry later;
 *  - 401: the SESSION is gone (it ran out, or was ended elsewhere). The positions are the partner's own and still
 *    valid, so they are KEPT on the phone, uploading pauses, and they go up after the same person signs in again;
 *  - 403: this account may not do this: stop tracking and DISCARD the queue (a phone must not keep collecting, or
 *    holding, the positions of someone who is not allowed to share them);
 *  - 409 (the trip is not active any more): nothing more can be accepted, so stop tracking;
 *  - another 4xx (a fix the server will never take): drop only this batch so one bad fix cannot block the rest.
 */
export function verdictFor(status: number | null): UploadVerdict {
  if (status === null || status >= 500 || status === 429 || status === 408) return "retry";
  if (status === 401) return "session-expired";
  if (status === 403) return "unauthorized";
  if (status === 409) return "stop-tracking";
  return "drop-batch";
}

/** While the session is expired the phone still keeps collecting (bounded by the queue limits), but only for this long. */
export const EXPIRED_COLLECT_MS = 2 * 60 * 60_000;
/** While the session is expired, one quiet attempt this often: it succeeds by itself if the session came back. */
export const EXPIRED_PROBE_MS = 5 * 60_000;
