/**
 * The server side of Meta's Embedded Signup: exchange the one-time code for the business's token, check which numbers
 * that token can really reach, subscribe our app to the account and register the number for the Cloud API.
 *
 * The app secret and the tokens stay on the server. Nothing here logs a URL, a body or a token, and errors carry only
 * our own code (Meta's messages are not passed to the browser).
 */
import { AppError } from "../../shared/errors/app-error.js";

export interface MetaSignupConfig {
  /** Needed only to exchange an Embedded Signup code. */
  appId?: string;
  appSecret: string;
  graphVersion: string;
  /** Injected in tests; the global fetch otherwise. */
  fetch?: typeof fetch;
  baseUrl?: string;
}

export interface MetaPhoneNumber {
  id: string;
  displayPhoneNumber: string;
  verifiedName: string | null;
}

/** A refusal from Meta. `auth` means the token is no longer accepted. */
export class MetaSignupError extends AppError {
  constructor(code: string, message: string, readonly auth = false) {
    super(502, code, message);
  }
}

export function createMetaSignup(config: MetaSignupConfig) {
  const doFetch = config.fetch ?? fetch;
  const base = `${config.baseUrl ?? "https://graph.facebook.com"}/${config.graphVersion}`;

  async function call(path: string, init: { method?: "GET" | "POST" | "DELETE"; token?: string; body?: unknown }, failure: [string, string]): Promise<Record<string, unknown>> {
    let res: Response;
    try {
      res = await doFetch(`${base}/${path}`, {
        method: init.method ?? "GET",
        headers: { ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}), ...(init.body ? { "Content-Type": "application/json" } : {}) },
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new MetaSignupError("META_UNAVAILABLE", "Meta could not be reached. Please try again");
    }
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const code = (body["error"] as { code?: unknown } | undefined)?.code;
      if (code === 133005) throw new MetaSignupError("META_PIN_MISMATCH", "That PIN is not this number's two-step verification PIN");
      throw new MetaSignupError(failure[0], failure[1], res.status === 401 || code === 190);
    }
    return body;
  }

  const phone = (v: Record<string, unknown>): MetaPhoneNumber | null =>
    typeof v["id"] === "string" && typeof v["display_phone_number"] === "string"
      ? { id: v["id"], displayPhoneNumber: v["display_phone_number"].slice(0, 32), verifiedName: typeof v["verified_name"] === "string" ? v["verified_name"].slice(0, 128) : null }
      : null;

  return {
    async exchangeCode(code: string): Promise<{ token: string; expiresInSeconds: number | null }> {
      const query = new URLSearchParams({ client_id: config.appId ?? "", client_secret: config.appSecret, code });
      const body = await call(`oauth/access_token?${query.toString()}`, {}, ["META_CODE_REJECTED", "Meta did not accept the sign-up. The code lasts five minutes: connect again"]);
      const token = body["access_token"];
      if (typeof token !== "string" || token.length < 10) throw new MetaSignupError("META_CODE_REJECTED", "Meta did not return access. Connect again");
      const expires = body["expires_in"];
      return { token, expiresInSeconds: typeof expires === "number" && expires > 0 ? expires : null };
    },

    /** The numbers of this WhatsApp Business account, as seen with this token. */
    async phoneNumbers(token: string, wabaId: string): Promise<MetaPhoneNumber[]> {
      const body = await call(`${encodeURIComponent(wabaId)}/phone_numbers?fields=id,display_phone_number,verified_name&limit=100`, { token }, ["META_ACCOUNT_REFUSED", "Meta did not allow access to that WhatsApp Business account"]);
      return (Array.isArray(body["data"]) ? (body["data"] as Record<string, unknown>[]) : []).map(phone).filter((p) => p !== null);
    },

    async number(token: string, phoneNumberId: string): Promise<MetaPhoneNumber> {
      const found = phone(await call(`${encodeURIComponent(phoneNumberId)}?fields=id,display_phone_number,verified_name`, { token }, ["META_NUMBER_REFUSED", "Meta did not allow access to the number"]));
      if (!found) throw new MetaSignupError("META_NUMBER_REFUSED", "Meta did not return the number");
      return found;
    },

    /** Meta then sends this account's messages to our webhook. */
    async subscribe(token: string, wabaId: string): Promise<void> {
      await call(`${encodeURIComponent(wabaId)}/subscribed_apps`, { method: "POST", token }, ["META_SUBSCRIBE_FAILED", "The account could not be subscribed to messages. Please try again"]);
    },

    async unsubscribe(token: string, wabaId: string): Promise<void> {
      await call(`${encodeURIComponent(wabaId)}/subscribed_apps`, { method: "DELETE", token }, ["META_UNSUBSCRIBE_FAILED", "Meta did not confirm the disconnection"]);
    },

    /** Asks Meta to review a message template on the mess's account. Approval is Meta's, and comes later. */
    async createTemplate(token: string, wabaId: string, template: { name: string; language: string; text: string; example: string[] }): Promise<void> {
      await call(
        `${encodeURIComponent(wabaId)}/message_templates`,
        { method: "POST", token, body: { name: template.name, language: template.language, category: "UTILITY", components: [{ type: "BODY", text: template.text, example: { body_text: [template.example] } }] } },
        ["META_TEMPLATE_FAILED", "The message template could not be created"],
      );
    },

    async register(token: string, phoneNumberId: string, pin: string): Promise<void> {
      await call(`${encodeURIComponent(phoneNumberId)}/register`, { method: "POST", token, body: { messaging_product: "whatsapp", pin } }, ["META_REGISTER_FAILED", "The number could not be registered. A number still in use in the WhatsApp app cannot be connected"]);
    },
  };
}
export type MetaSignup = ReturnType<typeof createMetaSignup>;
