import { ApiError } from "../api/client";
import { uploadLocations } from "./api";
import { ack, enqueue, nextBatch, retryDelayMs, verdictFor, type RawFix } from "./location-queue";
import { clearSession, locked, readSession, writeRevoked, writeSession, type TrackingSession } from "./tracking-store";

/**
 * The part of tracking that is plain logic over storage and the API (no native module), so it can be tested without a
 * phone: record fixes, upload them in order, and decide what a failure means.
 */
export interface FlushResult {
  sent: number;
  pending: number;
  /**
   * "stopped": the server says the trip is not running, so the session was ended.
   * "unauthorized": the server refused this account (401/403): tracking stopped and the queue was discarded.
   */
  outcome: "idle" | "ok" | "retry-later" | "unauthorized" | "stopped";
}

export type StopReason = "trip-ended" | "unauthorized";

/**
 * What stops the phone's own location collection (the background task and the foreground watcher). It lives in
 * tracking.ts, which needs this file, so it is registered from there rather than imported. A caller may pass its own.
 */
let nativeStop: (() => Promise<void>) | null = null;
export const setNativeStop = (fn: () => Promise<void>) => {
  nativeStop = fn;
};

/** Records fixes for the tracked trip. Returns false when no trip is being tracked (the fixes are then ignored). */
export function recordFixes(raws: readonly RawFix[], now: number = Date.now()): Promise<boolean> {
  return locked(async () => {
    const s = await readSession();
    if (!s) return false;
    const queue = enqueue(s.queue, raws, now);
    const latest = [...raws].filter((r) => Number.isFinite(r.timestamp)).sort((a, b) => b.timestamp - a.timestamp)[0];
    const newer = latest && latest.timestamp >= (s.lastFixAt ?? 0);
    await writeSession({ ...s, queue, ...(newer ? { lastFixAt: latest.timestamp, lastPosition: { latitude: latest.latitude, longitude: latest.longitude } } : {}) });
    return true;
  });
}

/** True while a retry is still being waited out (so a stream of fixes does not hammer a server that is down). */
export const inBackoff = (s: TrackingSession, now: number): boolean => s.failures > 0 && s.lastUploadAt !== null && now - s.lastUploadAt < retryDelayMs(s.failures);

let flushing: Promise<FlushResult> | null = null;

/** Uploads queued fixes batch by batch until the queue is empty or one batch fails. One flush runs at a time. */
export function flushQueue(options: { now?: () => number; force?: boolean; onStopped?: (reason: StopReason) => Promise<void> } = {}): Promise<FlushResult> {
  if (flushing) return flushing;
  const now = options.now ?? Date.now;
  flushing = (async (): Promise<FlushResult> => {
    let sent = 0;
    for (;;) {
      const s = await readSession();
      if (!s) return { sent, pending: 0, outcome: "idle" };
      if (s.queue.points.length === 0) return { sent, pending: 0, outcome: sent > 0 ? "ok" : "idle" };
      if (!options.force && inBackoff(s, now())) return { sent, pending: s.queue.points.length, outcome: "retry-later" };
      const batch = nextBatch(s.queue);
      try {
        // Sent in the order the phone took them; the server stores each clientSeq once, so a retry cannot double a point.
        await uploadLocations(s.messId, s.tripId, { points: batch });
        await locked(async () => {
          const cur = await readSession();
          if (cur) await writeSession({ ...cur, queue: ack(cur.queue, batch), failures: 0, lastUploadAt: now() });
        });
        sent += batch.length;
      } catch (error) {
        const status = error instanceof ApiError ? (error.status === 0 ? null : error.status) : null;
        const verdict = verdictFor(status);
        if (verdict === "drop-batch") {
          await locked(async () => {
            const cur = await readSession();
            if (cur) await writeSession({ ...cur, queue: ack(cur.queue, batch), failures: 0 });
          });
          continue;
        }
        if (verdict === "stop-tracking" || verdict === "unauthorized") {
          const reason: StopReason = verdict === "unauthorized" ? "unauthorized" : "trip-ended";
          // Discard the queue and the session FIRST, whoever called: nothing refused may be kept or sent again.
          await locked(async () => {
            const cur = await readSession();
            if (cur && reason === "unauthorized") await writeRevoked({ tripId: cur.tripId, userId: cur.userId ?? null, at: now() });
            await clearSession();
          });
          await (options.onStopped ?? (() => nativeStop?.()))(reason);
          return { sent, pending: 0, outcome: reason === "unauthorized" ? "unauthorized" : "stopped" };
        }
        // Only a failure that says nothing about permission (no network, timeout, 5xx, 429) keeps the queue.
        await locked(async () => {
          const cur = await readSession();
          if (cur) await writeSession({ ...cur, failures: cur.failures + 1, lastUploadAt: now() });
        });
        const after = await readSession();
        return { sent, pending: after?.queue.points.length ?? 0, outcome: "retry-later" };
      }
    }
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}
