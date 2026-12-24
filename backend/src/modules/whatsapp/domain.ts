import { createHash, randomInt } from "node:crypto";
import { phoneSchema, WHATSAPP_INVITE_CODE_ALPHABET, WHATSAPP_INVITE_CODE_LENGTH } from "@aaharvatika/shared";
import type { Lang } from "./lang.js";
import { parseInfoIntent, type InfoCommand } from "./intents.js";

/**
 * Pure rules of the WhatsApp channel (W1–W2): opt-in codes, sender handling, commands and retry timing.
 * No database and no clock reading.
 */

/** Counted send attempts before a message is FAILED (the same budget as the billing outbox, N5). */
export const WHATSAPP_MAX_ATTEMPTS = 5;
/** A message left in SENDING this long (a crashed sender) is re-queued: its delivery is unknown. */
export const WHATSAPP_STALE_SENDING_MS = 5 * 60_000;
/** Failed JOIN attempts allowed per sender per hour before further JOINs are ignored. */
export const WHATSAPP_JOIN_FAILURES_PER_HOUR = 5;

/** A new opt-in code: 8 characters (40 bits) from the OS CSPRNG, without look-alike characters. */
export function newInviteCode(): string {
  let code = "";
  for (let i = 0; i < WHATSAPP_INVITE_CODE_LENGTH; i += 1) code += WHATSAPP_INVITE_CODE_ALPHABET[randomInt(WHATSAPP_INVITE_CODE_ALPHABET.length)];
  return code;
}

/** XXXX-XXXX, for people. */
export const formatInviteCode = (code: string): string => `${code.slice(0, 4)}-${code.slice(4)}`;

/** What a student typed → the canonical code, or null. Case, spaces and hyphens are ignored. */
export function normalizeInviteCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/g, "");
  if (code.length !== WHATSAPP_INVITE_CODE_LENGTH) return null;
  for (const ch of code) if (!WHATSAPP_INVITE_CODE_ALPHABET.includes(ch)) return null;
  return code;
}

export const hashInviteCode = (code: string): string => createHash("sha256").update(`whatsapp-invite:${code}`, "utf8").digest("hex");

/** The sender as E.164, or null. Providers usually send digits without "+". */
export function normalizeSender(from: string): string | null {
  const digits = from.trim().replace(/^\+/, "");
  if (!/^\d{8,15}$/.test(digits)) return null;
  const parsed = phoneSchema.safeParse(`+${digits}`);
  return parsed.success ? parsed.data : null;
}

export const hashSender = (phone: string): string => createHash("sha256").update(`whatsapp-sender:${phone}`, "utf8").digest("hex");

/** Answers to a student's questions per hour per sender (a flood guard; the sender is a hash, see hashSender). */
export const WHATSAPP_INFO_REPLIES_PER_HOUR = 30;
/** An opted-in student's unrecognised message is answered with the HELP text at most this often, per membership. */
export const WHATSAPP_HELP_FALLBACK_INTERVAL_MS = 60 * 60_000;

export type InboundCommand =
  | { command: "JOIN"; code: string }
  | { command: "STOP" }
  | { command: "PASS" }
  /** The answer to a request the student was asked to confirm. */
  | { command: "YES"; code: string | null }
  | { command: "NO" }
  | InfoCommand
  | { command: "OTHER" };

export type { InfoCommand } from "./intents.js";

/**
 * The commands a student can send. JOIN, STOP and PASS are exact and are decided first (in English, with a few
 * Devanagari / romanized Hindi-Marathi words for STOP and PASS); then the questions (intents.ts). Anything else is
 * OTHER.
 */
export function parseCommand(text: string): InboundCommand {
  const t = text.trim().replace(/\s+/g, " ");
  const join = /^(?:JOIN|START)\s+(.+)$/i.exec(t);
  if (join?.[1]) return { command: "JOIN", code: join[1] };
  if (/^(?:STOP|UNSUBSCRIBE|रोको|थांबा|बंद करो|band karo)$/iu.test(t)) return { command: "STOP" };
  if (/^(?:PASS|QR|MEAL PASS|पास|मील पास|क्यूआर)$/iu.test(t)) return { command: "PASS" };
  const yes = /^YES(?:\s+([A-Z0-9]{4}))?[.!]?$/i.exec(t);
  if (yes) return { command: "YES", code: yes[1]?.toUpperCase() ?? null };
  if (/^NO[.!]?$/i.test(t)) return { command: "NO" };
  return parseInfoIntent(t) ?? { command: "OTHER" };
}

/**
 * Turns a message into a command. The default is the keyword parser above. This is the seam for a language model
 * (Gemini, a later phase): it is asked only when the keywords found nothing (OTHER), it may only return a question
 * or PASS, and JOIN / STOP are never taken from it (the service refuses them), so a model can neither opt a person
 * in or out nor spend an opt-in code. It must never touch the database.
 */
/** What a resolver may return: one command, several (a message that asks several things), or those with the language of the message. */
export interface ResolvedIntent {
  commands: readonly InboundCommand[];
  lang?: Lang;
}
export interface IntentResolver {
  /** `senderKey` is a hash of the sender (for cost limits); never a phone number. */
  resolve(text: string, senderKey?: string): Promise<InboundCommand | readonly InboundCommand[] | ResolvedIntent>;
}

export function normalizeResolved(r: InboundCommand | readonly InboundCommand[] | ResolvedIntent): ResolvedIntent {
  if (Array.isArray(r)) return { commands: r as readonly InboundCommand[] };
  return "commands" in r ? r : { commands: [r as InboundCommand] };
}

/** What may come from a resolver beyond the keywords. */
export const resolvedCommand = (c: InboundCommand): InboundCommand => (c.command === "JOIN" || c.command === "STOP" || c.command === "YES" || c.command === "NO" ? { command: "OTHER" } : c);

/** The default: no model, so "not understood" stays OTHER. */
export const keywordOnlyResolver: IntentResolver = { resolve: () => Promise.resolve({ command: "OTHER" }) };

/** Delay before retry n (1-based): 30 s, 1, 2, 4 … minutes, at most 10 minutes (passes are time-sensitive). */
export function retryDelayMs(attempt: number): number {
  return Math.min(30_000 * 2 ** Math.max(0, attempt - 1), 10 * 60_000);
}
