import { ApiError } from "../api/client";
import { uploadLocations } from "./api";
import { ack, enqueue, nextBatch, retryDelayMs, verdictFor, type RawFix } from "./location-queue";
import { locked, readSession, writeSession, type TrackingSession } from "./tracking-store";

/**
 * The part of tracking that is plain logic over storage and the API (no native module), so it can be tested without a
 * phone: record fixes, upload them in order, and decide what a failure means.
 */
export interface FlushResult {
  sent: number;
  pending: number;
  /** "stopped": the server says the trip is not running, so the session was ended. */
  outcome: "idle" | "ok" | "retry-later" | "needs-login" | "stopped";
}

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
export function flushQueue(options: { now?: () => number; force?: boolean; onStopped?: () => Promise<void> } = {}): Promise<FlushResult> {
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
          if (cur) await writeSession({ ...cur, queue: ack(cur.queue, batch), failures: 0, lastUploadAt: now(), needsLogin: false });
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
        if (verdict === "stop-tracking") {
          await options.onStopped?.();
          return { sent, pending: 0, outcome: "stopped" };
        }
        await locked(async () => {
          const cur = await readSession();
          if (cur) await writeSession({ ...cur, failures: cur.failures + 1, lastUploadAt: now(), needsLogin: verdict === "needs-login" });
        });
        const after = await readSession();
        return { sent, pending: after?.queue.points.length ?? 0, outcome: verdict === "needs-login" ? "needs-login" : "retry-later" };
      }
    }
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}
