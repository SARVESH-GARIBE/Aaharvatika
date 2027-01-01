import QRCode from "qrcode";
import { monthLabel, safeName } from "../fee-reminders/text.js";
import { SAY, WhatsAppSendError, type OutboundMessage, type WhatsAppProvider } from "./provider.js";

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
 *   TIFFIN_ARRIVED:       {{1}} mess name · {{2}} meal · {{3}} the student's private link
 */

export interface MetaProviderConfig {
  accessToken: string;
  phoneNumberId: string;
  /** Graph API version, e.g. "v23.0". */
  apiVersion: string;
  templateLanguage: string;
  templates: Partial<Record<"COLLECTION_CONFIRMED" | "SHORTAGE_NOTICE" | "ANNOUNCEMENT" | "FEE_REMINDER" | "TIFFIN_ARRIVED", string>>;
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
  FEE_REMINDER: {
    text: "Hello {{1}}, this is a friendly reminder that your mess fee for {{2}} is still pending. {{3}} Please clear your pending balance. Thank you!",
    example: ["Rahul Sharma", "December 2026", "Your total fee is ₹2,500, and the outstanding amount is ₹2,500."],
  },
  TIFFIN_ARRIVED: {
    text: "Your tiffin has arrived from {{1}} ({{2}}). Confirm it, change your next meal or give feedback on your page: {{3}} This link is only for you and works for 24 hours.",
    example: ["Annapurna Mess", "Lunch", "https://app.example.com/student/open#sample"],
  },
} as const;

const day = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const time = (at: Date, timeZone: string) => at.toLocaleTimeString("en-IN", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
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
        "PASS - get your meal pass (during meal time)",
        "TIMINGS - see meal timings",
        "HELP - see what else you can ask",
        "",
        "Send STOP to stop messages. Meals never depend on WhatsApp.",
      ].join("\n");
    case "STUDENT_INFO":
    case "OWNER_INFO":
    case "CHAT_REPLY":
      return m.text;
    case "FEE_REMINDER":
      return `Hello ${safeName(m.studentName)}, this is a friendly reminder that your mess fee for ${monthLabel(m.month)} is still pending. ${m.sentence} Please clear your pending balance. Thank you!`;
    case "PASS_UNAVAILABLE":
      return `${m.messName}: no meal pass right now, because ${REASONS[m.reason] ?? "a pass cannot be issued"}. Ask at the mess if you need help.`;
    case "COLLECTION_CONFIRMED":
      return `${m.messName}: your ${m.mealName} for ${day(m.date)} was collected at ${time(m.collectedAt, m.timeZone)}.`;
    case "ANNOUNCEMENT":
      return `${m.messName}: ${m.text}`;
    case "TIFFIN_ARRIVED":
      return [
        `${m.messName}: your tiffin has arrived! 🍱${m.mealName ? ` (${m.mealName})` : ""}`,
        ...(m.link ? ["", "Confirm it, change your next meal or give feedback:", m.link, "", "This link is only for you and works for 24 hours. Please do not forward it."] : []),
      ].join("\n");
    case "SHORTAGE_NOTICE":
      return `${m.messName}: ${m.mealName} on ${day(m.date)} has run short (${shortOf(m.itemNames)}). If you have not collected your meal yet, please check with the mess.`;
  }
}

const BUTTON_BODY = 1024;
/**
 * The buttons or list for a reply to the messwala, or null when its text is too long or has nothing to tap. Each one's id
 * is what the messwala would otherwise type, so a tap and a typed answer are the same message to the server.
 */
export function interactiveOf(m: Extract<OutboundMessage, { kind: "OWNER_INFO" }>): Record<string, unknown> | null {
  const body = { text: m.text };
  if (m.text.length > BUTTON_BODY) return null;
  const buttons = (items: { title: string; say: string }[]) => ({ type: "button", body, action: { buttons: items.map((b) => ({ type: "reply", reply: { id: `${SAY}${b.say}`, title: b.title } })) } });
  if (m.confirm) return buttons([{ title: "Confirm", say: `YES ${m.confirm}` }, { title: "Cancel", say: "NO" }]);
  const choices = [...new Set(m.choices ?? [])];
  if (choices.length === 0 || choices.length > 10 || choices.some((c) => !c.trim() || c.length > 150)) return null;
  if (choices.length <= 3 && choices.every((c) => c.length <= 20)) return buttons(choices.map((c) => ({ title: c, say: c })));
  const short = (c: string) => (c.length > 24 ? `${c.slice(0, 23)}…` : c);
  // Two rows that look the same could not be told apart.
  if (new Set(choices.map(short)).size !== choices.length) return null;
  return { type: "list", body, action: { button: "Choose", sections: [{ title: "Options", rows: choices.map((c) => ({ id: `${SAY}${c}`, title: short(c) })) }] } };
}

/** Pictures are fetched only from Meta's own hosts, whatever address the answer names. */
const MEDIA_HOST = /(?:^|\.)(?:fbsbx\.com|facebook\.com|whatsapp\.net|fbcdn\.net)$/;
export const MAX_MEDIA_BYTES = 8 * 1024 * 1024;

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

  async function media(id: string): Promise<{ mimeType: string; data: Buffer }> {
    const unavailable = () => new WhatsAppSendError("MEDIA_UNAVAILABLE", false);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw unavailable();
    try {
      const signal = AbortSignal.timeout(30_000);
      const info = await doFetch(`${config.baseUrl ?? "https://graph.facebook.com"}/${config.apiVersion}/${id}?phone_number_id=${config.phoneNumberId}`, { headers: auth, signal });
      const meta = (await info.json().catch(() => ({}))) as { url?: unknown; mime_type?: unknown; file_size?: unknown };
      if (!info.ok || typeof meta.url !== "string" || Number(meta.file_size ?? 0) > MAX_MEDIA_BYTES) throw unavailable();
      const url = new URL(meta.url);
      if (url.protocol !== "https:" || !MEDIA_HOST.test(url.hostname)) throw unavailable();
      const file = await doFetch(url, { headers: auth, signal, redirect: "error" });
      if (!file.ok) throw unavailable();
      const data = Buffer.from(await file.arrayBuffer());
      if (data.length === 0 || data.length > MAX_MEDIA_BYTES) throw unavailable();
      return { mimeType: typeof meta.mime_type === "string" ? meta.mime_type.split(";")[0]!.trim().toLowerCase() : "", data };
    } catch {
      throw unavailable();
    }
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
    media,
    needsOpenWindow(m) {
      if (m.kind === "COLLECTION_CONFIRMED" || m.kind === "SHORTAGE_NOTICE" || m.kind === "ANNOUNCEMENT") return !config.templates[m.kind];
      // The template has a place for the link, so without one the message can only go as free text.
      if (m.kind === "TIFFIN_ARRIVED") return !config.templates.TIFFIN_ARRIVED || m.link === null;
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
      if (m.kind === "FEE_REMINDER" && config.templates.FEE_REMINDER) {
        return message(m.to, template(config.templates.FEE_REMINDER, [safeName(m.studentName), monthLabel(m.month), m.sentence]));
      }
      if (m.kind === "TIFFIN_ARRIVED" && m.link && config.templates.TIFFIN_ARRIVED) {
        return message(m.to, template(config.templates.TIFFIN_ARRIVED, [m.messName, m.mealName ?? "your meal", m.link]));
      }
      const interactive = m.kind === "OWNER_INFO" ? interactiveOf(m) : null;
      if (interactive) {
        try {
          return await message(m.to, { type: "interactive", interactive });
        } catch (err) {
          // Refused outright (buttons not accepted for this number or phone): the same text goes out without them.
          if (!(err instanceof WhatsAppSendError) || err.uncertain || err.code !== "PROVIDER_REJECTED") throw err;
        }
      }
      return message(m.to, { type: "text", text: { body: sessionText(m), preview_url: false } });
    },
  };
}
