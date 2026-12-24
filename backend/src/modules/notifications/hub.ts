import pg from "pg";
import type { Logger } from "pino";
import type { Audience } from "./notify.js";

/** The channel the `notifications_announce` trigger signals on (only when the inserting transaction commits). */
export const NOTIFICATION_CHANNEL = "aaharvatika_notifications";

/**
 * An id for a new notification, or null: "some may have been missed, re-read the list" (after a reconnect). With kind
 * "cooking", the id is a meal type whose cooking status changed (dashboard S1): re-read the Today screen. With kind
 * "delivery", the id is a delivery trip that changed (status, a stop, or a new GPS fix): re-read that trip.
 */
type Listener = (id: string | null, kind?: "cooking" | "delivery") => void;

export interface NotificationHub {
  /** Calls `fn` for every new notification of (mess, audience); `onClose` when the hub shuts down. Returns unsubscribe. */
  subscribe(messId: string, audience: Audience, fn: Listener, onClose?: () => void): () => void;
  /** Routes one channel payload to its subscribers (exposed for tests). */
  deliver(payload: string): void;
  /** Tells every subscriber to re-read (the listener was down, so announcements may have been lost). */
  resync(): void;
  close(): Promise<void>;
}

/** Fan-out only: no database access, no content. Payloads carry ids; content is read through the API. */
export function createLocalHub(): NotificationHub {
  const subs = new Map<string, Set<Listener>>();
  const closers = new Set<() => void>();
  const key = (messId: string, audience: string) => `${messId}|${audience}`;
  return {
    subscribe(messId, audience, fn, onClose) {
      const k = key(messId, audience);
      const set = subs.get(k) ?? new Set<Listener>();
      set.add(fn);
      subs.set(k, set);
      if (onClose) closers.add(onClose);
      return () => {
        set.delete(fn);
        if (set.size === 0) subs.delete(k);
        if (onClose) closers.delete(onClose);
      };
    },
    deliver(payload) {
      let p: { messId?: unknown; audience?: unknown; id?: unknown; kind?: unknown };
      try {
        p = JSON.parse(payload) as typeof p;
      } catch {
        return;
      }
      if (typeof p.messId !== "string" || typeof p.audience !== "string" || typeof p.id !== "string") return;
      const kind = p.kind === "cooking" || p.kind === "delivery" ? p.kind : undefined;
      for (const fn of subs.get(key(p.messId, p.audience)) ?? []) fn(p.id, kind);
    },
    resync() {
      for (const set of subs.values()) for (const fn of set) fn(null);
    },
    async close() {
      // End open streams so a shutdown is not held up by connected browsers.
      for (const end of [...closers]) end();
      closers.clear();
      subs.clear();
    },
  };
}

/**
 * The live hub: one dedicated connection LISTENs on the channel and fans payloads out in this process. It needs a
 * session-mode connection (a direct database URL); behind a transaction-mode pooler LISTEN receives nothing and
 * clients simply refresh when the window regains focus. Reconnects with backoff after a dropped connection.
 */
export function createPgNotificationHub(connectionString: string, logger: Logger): NotificationHub {
  const local = createLocalHub();
  let client: pg.Client | null = null;
  let closed = false;
  let delay = 1_000;
  let connectedBefore = false;
  let closing: Promise<void> | null = null;

  const connect = async () => {
    if (closed) return;
    const c = new pg.Client({ connectionString });
    c.on("notification", (msg) => {
      if (msg.channel === NOTIFICATION_CHANNEL && msg.payload) local.deliver(msg.payload);
    });
    c.on("error", (err) => {
      logger.warn({ err }, "Notification listener connection lost");
      void c.end().catch(() => undefined);
      if (client === c) client = null;
      schedule();
    });
    try {
      await c.connect();
      await c.query(`LISTEN ${NOTIFICATION_CHANNEL}`);
      client = c;
      delay = 1_000;
      logger.info("Notification listener ready");
      if (connectedBefore) local.resync();
      connectedBefore = true;
    } catch (err) {
      logger.warn({ err }, "Notification listener could not connect; live notifications paused");
      void c.end().catch(() => undefined);
      schedule();
    }
  };
  const schedule = () => {
    if (closed) return;
    const wait = delay;
    delay = Math.min(delay * 2, 60_000);
    setTimeout(() => void connect(), wait).unref();
  };
  void connect();

  return {
    subscribe: local.subscribe,
    deliver: local.deliver,
    resync: local.resync,
    // Idempotent: shutdown ends streams first and closes again on disconnect (a second pg `end()` could hang).
    close() {
      closing ??= (async () => {
        closed = true;
        await local.close();
        await client?.end().catch(() => undefined);
      })();
      return closing;
    },
  };
}
