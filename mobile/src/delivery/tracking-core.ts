import { ApiError } from "../api/client";
import { uploadLocations } from "./api";
import { ack, enqueue, EXPIRED_PROBE_MS, nextBatch, retryDelayMs, verdictFor, type RawFix } from "./location-queue";
import { initialSampling, nextSampling } from "./sampling";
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
   * "unauthorized": the server refused this account (403): tracking stopped and the queue was discarded.
   * "session-expired": the server said 401. NOTHING was discarded: the queue waits for the same account to sign in again.
   */
  outcome: "idle" | "ok" | "retry-later" | "unauthorized" | "stopped" | "session-expired";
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
    await writeSession({ ...s, queue, sampling: nextSampling(s.sampling ?? initialSampling(), raws), ...(newer ? { lastFixAt: latest.timestamp, lastPosition: { latitude: latest.latitude, longitude: latest.longitude } } : {}) });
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
      // Expired session: do not hammer the server with requests that will be refused. One quiet probe now and then (or
      // when the partner asks) finds out whether the session came back.
      if (s.authExpiredAt && !options.force && now() - (s.lastProbeAt ?? 0) < EXPIRED_PROBE_MS) return { sent, pending: s.queue.points.length, outcome: "session-expired" };
      if (!options.force && !s.authExpiredAt && inBackoff(s, now())) return { sent, pending: s.queue.points.length, outcome: "retry-later" };
      if (s.authExpiredAt) await locked(async () => {
        const cur = await readSession();
        if (cur?.authExpiredAt) await writeSession({ ...cur, lastProbeAt: now() });
      });
      const batch = nextBatch(s.queue);
      try {
        // Sent in the order the phone took them; the server stores each clientSeq once, so a retry cannot double a point.
        await uploadLocations(s.messId, s.tripId, { points: batch });
        await locked(async () => {
          const cur = await readSession();
          // An accepted upload proves the session works: any "expired" mark is lifted.
          if (cur) await writeSession({ ...cur, queue: ack(cur.queue, batch), failures: 0, lastUploadAt: now(), authExpiredAt: null, lastProbeAt: null });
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
        if (verdict === "session-expired") {
          // Keep every queued position. Remember when it started (for the screen and for the collection limit).
          await locked(async () => {
            const cur = await readSession();
            if (cur) await writeSession({ ...cur, authExpiredAt: cur.authExpiredAt ?? now(), lastProbeAt: now() });
          });
          const after = await readSession();
          return { sent, pending: after?.queue.points.length ?? 0, outcome: "session-expired" };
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

/**
 * The same account signed in again: lift the "expired" mark, keeping the queue, so the saved positions go up in their
 * original order (the server stores each clientSeq once). Returns whether a session was waiting. Another account's
 * session is never touched here: see prepareForSignIn, which discards it.
 */
export function resumeAfterSignIn(userId: string): Promise<boolean> {
  return locked(async () => {
    const s = await readSession();
    if (!s || !s.authExpiredAt || (s.userId ?? null) !== userId) return false;
    await writeSession({ ...s, authExpiredAt: null, lastProbeAt: null, failures: 0 });
    return true;
  });
}
