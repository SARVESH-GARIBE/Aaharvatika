import { createHmac, timingSafeEqual } from "node:crypto";
import express, { Router } from "express";
import type { Logger } from "pino";
import type { DeliveryStatus } from "./dispatcher.js";
import { DEFAULT_APP_KEY, type WebhookApp } from "./meta-apps.js";
import { mapMetaError } from "./meta-provider.js";
import type { InboundMessage } from "./whatsapp.service.js";

/**
 * The Meta WhatsApp webhook (W5), mounted at /api/v1/whatsapp/webhook only when WHATSAPP_PROVIDER=meta.
 * More Meta apps post to /api/v1/whatsapp/webhook/apps/<appKey>: each path has its own secret and verify token, and the
 * app of a path may only speak for the numbers connected through that same app (see meta-apps.ts).
 *
 * GET  verification handshake: echoes hub.challenge only for hub.mode=subscribe and the configured verify token.
 * POST events: the X-Hub-Signature-256 HMAC (app secret, RAW body) is checked before anything is parsed; unsigned or
 *      wrongly signed requests get 401 and change nothing. Only events for the configured phone number id are used.
 *        - messages → WhatsAppService.handleInbound (consent, JOIN/STOP/PASS rules unchanged; each provider message id
 *          is processed once, so Meta's redeliveries are harmless);
 *        - statuses delivered/read/failed → WhatsAppDispatcher.recordStatus (forward-only transitions, so repeats and
 *          out-of-order receipts are harmless). "sent" is ignored: acceptance was recorded when the API answered.
 *      A receipt can overtake our own record of the send (the API answer and the receipt race); a fresh receipt for
 *      an unknown message id is answered 503 so Meta redelivers it shortly. Any processing error is a 500: Meta
 *      retries, and every step is idempotent.
 */

export interface WebhookEvents {
  /** `phoneNumberId` is the business number the message was sent TO: it decides the mess. */
  messages: Array<InboundMessage & { phoneNumberId: string }>;
  statuses: Array<{ providerMessageId: string; status: DeliveryStatus; at: Date; errorCode?: string; phoneNumberId: string }>;
  /** The same messages as they were written, for the messwala's inbox. */
  chats: Array<{ providerMessageId: string; from: string; name: string | null; type: string; body: string; phoneNumberId: string }>;
  /** WhatsApp Business accounts that removed our access. */
  removedAccounts: string[];
  /** Meta's review result for a message template of an account (approved, rejected, disabled…). */
  templateUpdates: Array<{ wabaId: string; name: string; event: string; reason?: string }>;
}

const STATUS: Record<string, DeliveryStatus> = { delivered: "DELIVERED", read: "READ", failed: "FAILED" };
/** A receipt for a message id we do not know yet is retried only while it is this fresh. */
const FRESH_RECEIPT_MS = 120_000;

/** Constant-time check of "sha256=<hex HMAC of the raw body>". */
export function verifySignature(raw: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const given = Buffer.from(header.slice(7), "hex");
  const expected = createHmac("sha256", appSecret).update(raw).digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const asArray = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null) : []);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

const REMOVAL_EVENTS = new Set(["PARTNER_REMOVED", "ACCOUNT_OFFBOARDED"]);

/** The events of one webhook payload, each tagged with the business number it belongs to. */
export function parseWebhook(payload: unknown): WebhookEvents {
  const out: WebhookEvents = { messages: [], statuses: [], chats: [], removedAccounts: [], templateUpdates: [] };
  if (typeof payload !== "object" || payload === null || (payload as { object?: unknown }).object !== "whatsapp_business_account") return out;
  for (const entry of asArray((payload as { entry?: unknown }).entry)) {
    for (const change of asArray(entry["changes"])) {
      const value = (change["value"] ?? {}) as Record<string, unknown>;
      if ((change["field"] === "account_update" || change["field"] === "account_offboarded") && REMOVAL_EVENTS.has(str(value["event"]) ?? "")) {
        const waba = str((value["waba_info"] as Record<string, unknown> | undefined)?.["waba_id"]) ?? str(entry["id"]);
        if (waba) out.removedAccounts.push(waba);
        continue;
      }
      if (change["field"] === "message_template_status_update") {
        const wabaId = str(entry["id"]);
        const name = str(value["message_template_name"]);
        const event = str(value["event"]);
        if (wabaId && name && event) {
          const reason = str(value["reason"]);
          out.templateUpdates.push({ wabaId, name: name.slice(0, 80), event: event.slice(0, 30), ...(reason ? { reason: reason.slice(0, 80) } : {}) });
        }
        continue;
      }
      if (change["field"] !== "messages") continue;
      const phoneNumberId = str((value["metadata"] as Record<string, unknown> | undefined)?.["phone_number_id"]);
      if (!phoneNumberId) continue;
      for (const m of asArray(value["messages"])) {
        const id = str(m["id"]);
        const from = str(m["from"]);
        if (!id || !from) continue;
        const text =
          str((m["text"] as Record<string, unknown> | undefined)?.["body"]) ??
          str((m["button"] as Record<string, unknown> | undefined)?.["text"]) ??
          str(((m["interactive"] as Record<string, unknown> | undefined)?.["button_reply"] as Record<string, unknown> | undefined)?.["title"]) ??
          ""; // images, voice notes…: recorded once and ignored
        out.messages.push({ providerMessageId: id, from, text: text.slice(0, 1000), phoneNumberId });
        const type = str(m["type"]) ?? "text";
        const caption = str((m[type] as Record<string, unknown> | undefined)?.["caption"]);
        const contact = asArray(value["contacts"]).find((c) => str(c["wa_id"]) === from);
        const name = str((contact?.["profile"] as Record<string, unknown> | undefined)?.["name"]) ?? null;
        out.chats.push({ providerMessageId: id, from, name, type, body: (text || caption || "").slice(0, 4096), phoneNumberId });
      }
      for (const s of asArray(value["statuses"])) {
        const id = str(s["id"]);
        const status = STATUS[str(s["status"]) ?? ""];
        const seconds = Number(str(s["timestamp"]) ?? s["timestamp"]);
        if (!id || !status || !Number.isFinite(seconds)) continue;
        const code = asArray(s["errors"])[0]?.["code"];
        out.statuses.push({
          providerMessageId: id,
          phoneNumberId,
          status,
          at: new Date(seconds * 1000),
          ...(status === "FAILED" ? { errorCode: typeof code === "number" ? mapMetaError(400, code).code : "PROVIDER_FAILED" } : {}),
        });
      }
    }
  }
  return out;
}

export interface WebhookOptions {
  /** The original Meta app ("default"). */
  appSecret: string;
  verifyToken: string;
  /** Further Meta apps by key (WHATSAPP_EXTRA_APPS). Each is reached only on its own path. */
  extraApps?: Record<string, WebhookApp>;
  /** The connected numbers. A number that is not registered here, or belongs to another app, is not ours: its events change nothing. */
  numbers: { messForNumber(phoneNumberId: string, appKey?: string): Promise<string | null>; accessRemoved(wabaId: string, appKey?: string): Promise<void>; templateUpdate?(wabaId: string, name: string, event: string, reason?: string, appKey?: string): Promise<void> };
  inbound: { handleInbound(m: InboundMessage): Promise<unknown> };
  /** Where messages are kept for the messwala to read. */
  inbox?: { record(chat: Omit<WebhookEvents["chats"][number], "phoneNumberId"> & { messId: string }): Promise<void> };
  receipts: {
    recordStatus(input: Omit<WebhookEvents["statuses"][number], "phoneNumberId">): Promise<boolean>;
    knows(providerMessageId: string): Promise<boolean>;
  };
  logger: Logger;
  clock?: () => Date;
}

const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export function whatsappWebhookRouter(o: WebhookOptions): Router {
  const router = Router();
  const clock = o.clock ?? (() => new Date());
  const extras = o.extraApps ?? {};

  /** The handshake and the event handler of ONE app. Everything tenant-related is looked up with that app's key. */
  function mount(path: string, appKey: string, app: WebhookApp): void {
    // The original app's log lines stay exactly as they were; another app's lines name only its key.
    const appTag = appKey === DEFAULT_APP_KEY ? {} : { metaApp: appKey };
    router.get(path, (req, res) => {
      const mode = req.query["hub.mode"];
      const token = req.query["hub.verify_token"];
      const challenge = req.query["hub.challenge"];
      if (mode === "subscribe" && typeof token === "string" && sameSecret(token, app.verifyToken) && typeof challenge === "string" && challenge.length <= 200) {
        res.type("text/plain").send(challenge);
        return;
      }
      res.sendStatus(403);
    });

    // Raw body: the signature covers the exact bytes Meta sent.
    router.post(path, express.raw({ type: () => true, limit: "1mb" }), async (req, res, next) => {
      try {
        const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        // Only THIS path's secret is tried. The app is never chosen from the request's contents.
        if (!verifySignature(raw, req.get("x-hub-signature-256"), app.appSecret)) {
          o.logger.warn({ ...appTag }, "WhatsApp webhook: rejected a request with a missing or wrong signature");
          res.sendStatus(401);
          return;
        }
        let payload: unknown;
        try {
          payload = JSON.parse(raw.toString("utf8"));
        } catch {
          res.sendStatus(400);
          return;
        }
        const events = parseWebhook(payload);
        for (const waba of events.removedAccounts) await o.numbers.accessRemoved(waba, appKey);
        for (const t of events.templateUpdates) await o.numbers.templateUpdate?.(t.wabaId, t.name, t.event, t.reason, appKey);
        // Kept first, so a failure in the automatic replies cannot lose what was written.
        for (const { phoneNumberId, from, ...c } of events.chats) {
          const messId = await o.numbers.messForNumber(phoneNumberId, appKey);
          if (messId) await o.inbox?.record({ ...c, from, messId });
        }
        for (const { phoneNumberId, ...m } of events.messages) {
          // The tenant comes from OUR registration of the number under THIS app, never from anything else in the payload.
          const messId = await o.numbers.messForNumber(phoneNumberId, appKey);
          if (messId) await o.inbound.handleInbound({ ...m, messId });
          // A message for a number we have not registered changes nothing; say so, or it looks like Meta sent nothing.
          else o.logger.warn({ ...appTag, phoneNumberIdEnd: phoneNumberId.slice(-4) }, "WhatsApp webhook: a message arrived for a number that is not connected to any mess through this app");
        }
        if (events.messages.length > 0 || events.statuses.length > 0) o.logger.info({ ...appTag, messages: events.messages.length, statuses: events.statuses.length }, "WhatsApp webhook: events received");
        let redeliver = false;
        for (const { phoneNumberId, ...s } of events.statuses) {
          if (!(await o.numbers.messForNumber(phoneNumberId, appKey))) continue;
          if (await o.receipts.recordStatus(s)) continue;
          if (clock().getTime() - s.at.getTime() < FRESH_RECEIPT_MS && !(await o.receipts.knows(s.providerMessageId))) redeliver = true;
        }
        res.sendStatus(redeliver ? 503 : 200);
      } catch (err) {
        next(err);
      }
    });
  }

  mount("/", DEFAULT_APP_KEY, { appSecret: o.appSecret, verifyToken: o.verifyToken });
  for (const [key, app] of Object.entries(extras)) mount(`/apps/${key}`, key, app);
  // Any other /apps/<key> is not an app of ours: nothing is read, checked or changed.
  router.all("/apps/:appKey", (_req, res) => {
    res.sendStatus(404);
  });

  return router;
}
