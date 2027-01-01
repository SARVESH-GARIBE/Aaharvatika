import { randomUUID } from "node:crypto";

/**
 * The WhatsApp provider boundary (W2). The application never talks to Meta directly: a provider takes one outbound
 * message and either accepts it (returns the provider's message id) or throws WhatsAppSendError.
 *
 * "Accepted" is NOT "delivered": delivery and read receipts arrive later through provider status callbacks
 * (WhatsAppDispatcher.recordStatus). Providers:
 *   - "disabled" (default): nothing is sent; messages stay QUEUED and the dashboard says WhatsApp is not connected;
 *   - "mock" (development and tests only, refused in production): records messages in memory, never claims delivery.
 *   - "meta" (W5, meta-provider.ts): the WhatsApp Cloud API; receipts arrive on the signed webhook (webhook.ts).
 */

export type OutboundMessage =
  | { kind: "OPT_IN_CONFIRMED"; to: string; messName: string }
  | {
      kind: "MEAL_PASS";
      to: string;
      messName: string;
      mealName: string;
      date: string;
      /** The pass token (rendered as a QR code by a real provider). Never stored or logged. */
      token: string;
      validFrom: Date;
      validUntil: Date;
      timeZone: string;
    }
  | { kind: "PASS_UNAVAILABLE"; to: string; messName: string; reason: string }
  | { kind: "COLLECTION_CONFIRMED"; to: string; messName: string; mealName: string; date: string; collectedAt: Date; timeZone: string }
  /** D14 fixed wording: the meal and the affected item names only, phrased "if you have not collected yet". */
  | { kind: "SHORTAGE_NOTICE"; to: string; messName: string; mealName: string; date: string; itemNames: string[] }
  /** A notification the messwala wrote and confirmed; `text` is what follows the mess's name. */
  | { kind: "ANNOUNCEMENT"; to: string; messName: string; text: string }
  /** A reply to the student's own question (MENU, TIMINGS, DUES, PLAN, HELP): the text is built at send time. */
  | { kind: "STUDENT_INFO"; to: string; messName: string; text: string }
  /** A messwala-confirmed fee reminder. `sentence` carries the amounts, built from the live ledger at send time. */
  | { kind: "FEE_REMINDER"; to: string; messName: string; studentName: string; month: string; sentence: string }
  /** The student's tiffin was delivered. `link` opens that student's own page: never stored or logged. */
  | { kind: "TIFFIN_ARRIVED"; to: string; messName: string; mealName: string | null; link: string | null }
  /** A reply to a linked messwala's own question (Phase 2A): the text is built at send time and is never stored. */
  | {
      kind: "OWNER_INFO";
      to: string;
      /** Complete on its own: whatever a button offers can also be typed. */
      text: string;
      /** Possible answers, shown as buttons or a list when WhatsApp can (at most ten, short). */
      choices?: readonly string[];
      /** The confirmation code of a change: shown as a Confirm and a Cancel button. */
      confirm?: string;
    }
  /** What the messwala typed in the inbox, sent exactly as written. */
  | { kind: "CHAT_REPLY"; to: string; text: string };

/** Starts the id of a button we made; the rest is what tapping it says. */
export const SAY = "say:";

export interface WhatsAppProvider {
  readonly name: "disabled" | "mock" | "meta";
  /** Whether anything can actually be sent. */
  readonly enabled: boolean;
  /** True when this message would go as free text, which WhatsApp allows only inside the 24-hour window. */
  needsOpenWindow?(message: OutboundMessage): boolean;
  /** `idempotencyKey` is stable per message attempt. */
  send(message: OutboundMessage, idempotencyKey: string): Promise<{ providerMessageId: string }>;
  /** Downloads a picture someone sent to this number. */
  media?(id: string): Promise<{ mimeType: string; data: Buffer }>;
}

/**
 * A send that did not end in acceptance. Two different things:
 *   - rejected (`uncertain` false): the provider definitely did not take it; `retryable` says whether trying again can help;
 *   - uncertain: it may or may not have gone out (no answer, timeout, server error, unreadable success). Never retried.
 */
export class WhatsAppSendError extends Error {
  constructor(
    readonly code: string,
    readonly retryable: boolean,
    readonly uncertain = false,
  ) {
    super(`WhatsApp send failed: ${code}`);
    this.name = "WhatsAppSendError";
  }
}

export function createDisabledProvider(): WhatsAppProvider {
  return {
    name: "disabled",
    enabled: false,
    send: () => Promise.reject(new WhatsAppSendError("PROVIDER_NOT_CONFIGURED", true)),
  };
}

export interface MockWhatsAppProvider extends WhatsAppProvider {
  readonly name: "mock";
  /** Everything accepted, in order (in memory only). */
  readonly sent: Array<OutboundMessage & { providerMessageId: string; idempotencyKey: string }>;
  /** Tests set this to play a provider that has no template for a message. Unset: no window rule. */
  needsOpenWindow?: (message: OutboundMessage) => boolean;
  /** Make the next sends fail with these errors, one per send. */
  failNext(...errors: WhatsAppSendError[]): void;
  /** Pictures `media` answers with, by id. */
  readonly pictures: Map<string, { mimeType: string; data: Buffer }>;
}

export function createMockProvider(): MockWhatsAppProvider {
  if (process.env["NODE_ENV"] === "production") throw new Error("The mock WhatsApp provider cannot be used in production");
  const failures: WhatsAppSendError[] = [];
  const sent: MockWhatsAppProvider["sent"] = [];
  const pictures: MockWhatsAppProvider["pictures"] = new Map();
  return {
    name: "mock",
    enabled: true,
    sent,
    pictures,
    media: (id) => {
      const found = pictures.get(id);
      return found ? Promise.resolve(found) : Promise.reject(new WhatsAppSendError("MEDIA_UNAVAILABLE", false));
    },
    failNext: (...errors) => void failures.push(...errors),
    send: (message, idempotencyKey) => {
      const failure = failures.shift();
      if (failure) return Promise.reject(failure);
      const providerMessageId = `mock-${randomUUID()}`;
      sent.push({ ...message, providerMessageId, idempotencyKey });
      return Promise.resolve({ providerMessageId });
    },
  };
}
