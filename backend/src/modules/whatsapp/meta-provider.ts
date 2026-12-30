import QRCode from "qrcode";
import { monthLabel, safeName } from "../fee-reminders/text.js";
import { WhatsAppSendError, type OutboundMessage, type WhatsAppProvider } from "./provider.js";

/**
 * The live WhatsApp provider: Meta WhatsApp Cloud API (W5).
 *
 * - Replies to a student's own message (opt-in confirmation, meal pass, "no pass") are session messages: plain text,
 *   and the meal pass as a QR image (PNG uploaded to Meta's media endpoint) whose caption carries the meal and window.
 * - Collection confirmations and shortage notices may reach a student who has not written in the last 24 hours, so
 *   they use an APPROVED TEMPLATE when one is configured; without one they are sent as session text, which Meta
 *   refuses outside the 24-hour window (OUTSIDE_SESSION_WINDOW, not retried, visible to the messwala).
 * - Accepted (HTTP 200 with a message id) is only "SENT". Delivery, read and failure arrive later on the webhook.
 * - Errors are mapped to WhatsAppSendError codes; `retryable` follows Meta's error codes (rate limits and outages
 *   retry with the queue's backoff; bad numbers, template errors and the 24-hour rule do not).
 * - Nothing here logs or returns request bodies: a meal pass token is only in the QR image and its caption.
 *
 * Template body parameters, in order (create the templates in WhatsApp Manager with exactly these):
 *   COLLECTION_CONFIRMED: {{1}} mess name · {{2}} meal · {{3}} date · {{4}} time collected
 *   SHORTAGE_NOTICE:      {{1}} mess name · {{2}} meal · {{3}} date · {{4}} what ran short
 *   ANNOUNCEMENT:         {{1}} mess name · {{2}} the messwala's message
 *   FEE_REMINDER:         {{1}} student name · {{2}} month and year · {{3}} the sentence with the amounts
 *   DELIVERY_UPDATE:      {{1}} mess name · {{2}} stage ("on the way" or "delivered") · {{3}} the student's dashboard link, or a short pointer when there is none
 */

export interface MetaProviderConfig {
  accessToken: string;
  phoneNumberId: string;
  /** Graph API version, e.g. "v23.0". */
  apiVersion: string;
  templateLanguage: string;
  templates: Partial<Record<"COLLECTION_CONFIRMED" | "SHORTAGE_NOTICE" | "ANNOUNCEMENT" | "FEE_REMINDER" | "DELIVERY_UPDATE", string>>;
  timeoutMs?: number;
  /** Injected in tests; the global fetch otherwise. */
  fetch?: typeof fetch;
  baseUrl?: string;
}

const REASONS: Record<string, string> = {
  NO_MEAL_OPEN: "no meal is open for collection right now",
  NOT_SUBSCRIBED: "no meal plan covers this meal for you",
  NOT_PUBLISHED: "today's menu for this meal is not published yet",
  CLOSED: "the mess is closed for this meal",
  NO_SERVICE_TIME: "this meal has no service time",
  NOT_YET_OPEN: "collection has not opened yet",
  WINDOW_OVER: "collection time is over",
  ALREADY_COLLECTED: "you have already collected this meal",
  NOT_ELIGIBLE: "your membership is not active",
  MESS_NOT_ACTIVE: "the mess is not active",
};

/** What is submitted to Meta for each mess, with sample values. Parameter order as documented above. */
export const TEMPLATE_DEFINITIONS = {
  COLLECTION_CONFIRMED: { text: "Hello from {{1}}: your {{2}} for {{3}} was collected at {{4}}. Thank you.", example: ["Annapurna Mess", "Lunch", "Sat, 19 Dec", "13:05"] },
  SHORTAGE_NOTICE: {
    text: "Notice from {{1}}: {{2}} on {{3}} has run short ({{4}}). If you have not collected your meal yet, please check with the mess.",
    example: ["Annapurna Mess", "Lunch", "Sat, 19 Dec", "Dal"],
  },
  ANNOUNCEMENT: { text: "Notice from {{1}}: {{2}} Please contact the mess if you have any questions.", example: ["Annapurna Mess", "Lunch, Sat, 19 Dec: dal has run out, rajma is being served instead."] },
  DELIVERY_UPDATE: {
    text: "Update from {{1}}: your tiffin is {{2}}. {{3}}",
    example: ["Annapurna Mess", "on the way", "See details: https://app.example.com/s"],
  },
  FEE_REMINDER: {
    text: "Hello {{1}}, this is a friendly reminder that your mess fee for {{2}} is still pending. {{3}} Please clear your pending balance. Thank you!",
    example: ["Rahul Sharma", "December 2026", "Your total fee is ₹2,500, and the outstanding amount is ₹2,500."],
  },
} as const;

const day = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const time = (at: Date, timeZone: string) => at.toLocaleTimeString("en-IN", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const stageText = (stage: "ON_THE_WAY" | "DELIVERED") => (stage === "DELIVERED" ? "delivered" : "on the way");
const shortOf = (items: string[]) => (items.length ? items.join(", ") : "some dishes");

/** The text of a session (non-template) message. Exported for tests. */
export function sessionText(m: Exclude<OutboundMessage, { kind: "MEAL_PASS" }>): string {
  switch (m.kind) {
    case "OPT_IN_CONFIRMED":
      return [
        `Hi! 👋 Welcome to ${m.messName}. Your WhatsApp is now connected.`,
        "",
        "Send any of these:",
        "MENU - see the menu",
        "DUES - check your dues",
        "TIMINGS - see meal timings",
        "HELP - see what else you can ask",
        "",
        "Send STOP to stop messages. Meals never depend on WhatsApp.",
      ].join("\n");
    case "STUDENT_INFO":
    case "OWNER_INFO":
      return m.text;
    case "DELIVERY_UPDATE":
      return `${m.messName}: your tiffin is ${stageText(m.stage)}. ${m.link ? `See details: ${m.link}` : "Open AaharVatika for details."}`;
    case "FEE_REMINDER":
      return `Hello ${safeName(m.studentName)}, this is a friendly reminder that your mess fee for ${monthLabel(m.month)} is still pending. ${m.sentence} Please clear your pending balance. Thank you!`;
    case "PASS_UNAVAILABLE":
      if (m.reason === "PASS_RETIRED") return `${m.messName}: meal passes are no longer used. Scan the kitchen QR at the counter to see your meals; the kitchen will confirm your meal.`;
      return `${m.messName}: no meal pass right now, because ${REASONS[m.reason] ?? "a pass cannot be issued"}. Ask at the mess if you need help.`;
    case "COLLECTION_CONFIRMED":
      return `${m.messName}: your ${m.mealName} for ${day(m.date)} was collected at ${time(m.collectedAt, m.timeZone)}.`;
    case "ANNOUNCEMENT":
      return `${m.messName}: ${m.text}`;
    case "SHORTAGE_NOTICE":
      return `${m.messName}: ${m.mealName} on ${day(m.date)} has run short (${shortOf(m.itemNames)}). If you have not collected your meal yet, please check with the mess.`;
  }
}

/** The pass image caption: the meal and its window. The code is repeated for typing if a scan fails. */
export function passCaption(m: Extract<OutboundMessage, { kind: "MEAL_PASS" }>): string {
  return `${m.messName} · ${m.mealName} · ${day(m.date)}\nShow this QR code at the counter between ${time(m.validFrom, m.timeZone)} and ${time(m.validUntil, m.timeZone)}. It works once. Do not share it.\nCode: ${m.token}`;
}

/** Meta error → our code and whether the queue should try again. Exported for tests. */
export function mapMetaError(httpStatus: number, code: number | undefined): WhatsAppSendError {
  if (httpStatus === 429 || code === 4 || code === 80007 || code === 130429 || code === 131048 || code === 131056) return new WhatsAppSendError("PROVIDER_RATE_LIMITED", true);
  if (code === 131026 || code === 131030 || code === 131021 || code === 1013) return new WhatsAppSendError("INVALID_RECIPIENT", false);
  if (code === 131047) return new WhatsAppSendError("OUTSIDE_SESSION_WINDOW", false);
  // Not approved for this account, paused or disabled.
  if (code === 132001 || code === 132015 || code === 132016) return new WhatsAppSendError("TEMPLATE_UNAVAILABLE", false);
  if (code !== undefined && code >= 132000 && code < 133000) return new WhatsAppSendError("TEMPLATE_ERROR", false);
  if (httpStatus === 401 || code === 190) return new WhatsAppSendError("PROVIDER_AUTH_FAILED", true); // fixable config: keep retrying
  // A server error can come after the message was taken: unknown, so never sent again.
  if (httpStatus >= 500) return new WhatsAppSendError("PROVIDER_UNAVAILABLE", false, true);
  if (code === 1 || code === 2 || code === 131000 || code === 131016) return new WhatsAppSendError("PROVIDER_UNAVAILABLE", true);
  if (httpStatus >= 400) return new WhatsAppSendError("PROVIDER_REJECTED", false);
  return new WhatsAppSendError("PROVIDER_UNAVAILABLE", false, true);
}

export function createMetaProvider(config: MetaProviderConfig): WhatsAppProvider {
  const doFetch = config.fetch ?? fetch;
  const base = `${config.baseUrl ?? "https://graph.facebook.com"}/${config.apiVersion}/${config.phoneNumberId}`;
  const timeoutMs = config.timeoutMs ?? 15_000;
  const auth = { Authorization: `Bearer ${config.accessToken}` };

  async function call(path: string, init: { body: string | FormData; json: boolean }): Promise<Record<string, unknown>> {
    let res: Response;
    try {
      res = await doFetch(`${base}/${path}`, {
        method: "POST",
        headers: init.json ? { ...auth, "Content-Type": "application/json" } : auth,
        body: init.body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      // Network error or timeout. Meta may or may not have accepted it.
      throw new WhatsAppSendError("PROVIDER_UNAVAILABLE", false, true);
    }
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const code = (body["error"] as { code?: unknown } | undefined)?.code;
      throw mapMetaError(res.status, typeof code === "number" ? code : undefined);
    }
    return body;
  }

  async function message(to: string, payload: Record<string, unknown>): Promise<{ providerMessageId: string }> {
    const body = await call("messages", { json: true, body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: to.replace(/^\+/, ""), ...payload }) });
    const id = (body["messages"] as Array<{ id?: unknown }> | undefined)?.[0]?.id;
    if (typeof id !== "string" || id.length === 0 || id.length > 128) throw new WhatsAppSendError("PROVIDER_BAD_RESPONSE", false, true);
    return { providerMessageId: id };
  }

  const template = (name: string, params: string[]) => ({
    type: "template",
    template: { name, language: { code: config.templateLanguage }, components: [{
      type: "body",
      // Meta refuses line breaks, tabs and long runs of spaces inside a parameter; a written announcement can have them.
      parameters: params.map((text) => ({ type: "text", text: text.replace(/\s+/g, " ").trim().slice(0, 1000) })),
    }] },
  });

  return {
    name: "meta",
    enabled: true,
    needsOpenWindow(m) {
      if (m.kind === "COLLECTION_CONFIRMED" || m.kind === "SHORTAGE_NOTICE" || m.kind === "ANNOUNCEMENT" || m.kind === "DELIVERY_UPDATE") return !config.templates[m.kind];
      return true;
    },
    async send(m) {
      if (m.kind === "MEAL_PASS") {
        const png = await QRCode.toBuffer(m.token, { errorCorrectionLevel: "M", margin: 4, width: 512, type: "png" });
        const form = new FormData();
        form.append("messaging_product", "whatsapp");
        form.append("type", "image/png");
        form.append("file", new Blob([new Uint8Array(png)], { type: "image/png" }), "meal-pass.png");
        // Uploading the picture sends nothing to anyone: whatever goes wrong here is safe to try again.
        const media = await call("media", { json: false, body: form }).catch((err: unknown) => {
          if (err instanceof WhatsAppSendError && err.uncertain) throw new WhatsAppSendError(err.code, true);
          throw err;
        });
        if (typeof media["id"] !== "string") throw new WhatsAppSendError("PROVIDER_BAD_RESPONSE", true);
        return message(m.to, { type: "image", image: { id: media["id"], caption: passCaption(m) } });
      }
      if (m.kind === "COLLECTION_CONFIRMED" && config.templates.COLLECTION_CONFIRMED) {
        return message(m.to, template(config.templates.COLLECTION_CONFIRMED, [m.messName, m.mealName, day(m.date), time(m.collectedAt, m.timeZone)]));
      }
      if (m.kind === "SHORTAGE_NOTICE" && config.templates.SHORTAGE_NOTICE) {
        return message(m.to, template(config.templates.SHORTAGE_NOTICE, [m.messName, m.mealName, day(m.date), shortOf(m.itemNames)]));
      }
      if (m.kind === "ANNOUNCEMENT" && config.templates.ANNOUNCEMENT) {
        return message(m.to, template(config.templates.ANNOUNCEMENT, [m.messName, m.text]));
      }
      if (m.kind === "DELIVERY_UPDATE" && config.templates.DELIVERY_UPDATE) {
        return message(m.to, template(config.templates.DELIVERY_UPDATE, [m.messName, stageText(m.stage), m.link ?? "Open AaharVatika for details."]));
      }
      if (m.kind === "FEE_REMINDER" && config.templates.FEE_REMINDER) {
        return message(m.to, template(config.templates.FEE_REMINDER, [safeName(m.studentName), monthLabel(m.month), m.sentence]));
      }
      return message(m.to, { type: "text", text: { body: sessionText(m), preview_url: false } });
    },
  };
}
