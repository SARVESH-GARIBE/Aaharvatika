import { z } from "zod";
import { phoneSchema } from "../auth/auth.contract.js";

/**
 * WhatsApp W1–W2: student opt-in / opt-out and meal-pass delivery, as the MESSWALA sees them. Kitchen staff have no
 * route here (students:view / students:manage are messwala-only). Responses never contain a phone number, a pass
 * token or message text.
 *
 * Opt-in: the messwala creates a one-time code and hands it to the student in person; the student sends
 * "JOIN <code>" from the enrolled number. Opt-out: the student sends "STOP", or the messwala records it.
 * WhatsApp is optional: it never affects whether a student may eat.
 */

/** How long an opt-in code stays usable. */
export const WHATSAPP_INVITE_TTL_HOURS = 48;
/** 8 characters from an alphabet without look-alikes (no I, O, 0, 1); shown as XXXX-XXXX. */
export const WHATSAPP_INVITE_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const WHATSAPP_INVITE_CODE_LENGTH = 8;

export const WHATSAPP_MESSAGE_KINDS = ["OPT_IN_CONFIRMED", "MEAL_PASS", "PASS_UNAVAILABLE", "COLLECTION_CONFIRMED", "SHORTAGE_NOTICE", "STUDENT_INFO", "ANNOUNCEMENT", "REQUEST_DECISION", "FEE_REMINDER", "DELIVERY_UPDATE"] as const;
export type WhatsAppMessageKind = (typeof WHATSAPP_MESSAGE_KINDS)[number];

export const WHATSAPP_MESSAGE_STATUSES = ["QUEUED", "SENDING", "SENT", "DELIVERED", "READ", "FAILED", "UNCERTAIN", "TEMPLATE_REQUIRED", "CANCELLED"] as const;
export type WhatsAppMessageStatus = (typeof WHATSAPP_MESSAGE_STATUSES)[number];

/** The student's WhatsApp state in this mess. INACTIVE: deactivated or a wrong number (nothing can be sent). */
export type WhatsAppStudentState = "NOT_INVITED" | "INVITED" | "CONFIRMED" | "OPTED_OUT" | "INACTIVE";

export interface WhatsAppMessageView {
  id: string;
  memberId: string;
  studentName: string;
  kind: WhatsAppMessageKind;
  status: WhatsAppMessageStatus;
  /** MEAL_PASS only. */
  date: string | null;
  mealName: string | null;
  /** Why it was cancelled or why a pass was unavailable (a code, e.g. WINDOW_OVER, OPTED_OUT). */
  detail: string | null;
  attempts: number;
  /** The last error code (e.g. INVALID_RECIPIENT, PROVIDER_UNAVAILABLE), never provider text. */
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
  failedAt: string | null;
  cancelledAt: string | null;
}

export interface WhatsAppConsentView {
  kind: "OPT_IN" | "OPT_OUT";
  source: "STUDENT_WHATSAPP" | "MESSWALA_RECORDED";
  at: string;
  recordedByName: string | null;
}

export interface StudentWhatsAppResponse {
  state: WhatsAppStudentState;
  confirmedAt: string | null;
  optedOutAt: string | null;
  /** The live (unused, unrevoked, unexpired) code's dates; the code itself is shown only once, at creation. */
  invite: { createdAt: string; expiresAt: string } | null;
  consents: WhatsAppConsentView[];
  /** Newest first, at most 20. */
  messages: WhatsAppMessageView[];
  /** False while no WhatsApp provider is connected: nothing can actually be sent. */
  deliveryEnabled: boolean;
}

export interface CreateWhatsAppInviteResponse {
  /** Shown ONCE, formatted XXXX-XXXX. Hand it to the student in person. */
  code: string;
  expiresAt: string;
  /** What the student sends, e.g. "JOIN ABCD-EFGH". */
  instruction: string;
  /** THIS mess's connected number to send it to; null when none is connected. */
  whatsappNumber: string | null;
}

export const recordWhatsAppOptOutSchema = z.object({
  /** Required confirmation that the student asked for it. */
  confirm: z.literal(true),
});
export type RecordWhatsAppOptOutRequest = z.infer<typeof recordWhatsAppOptOutSchema>;

export const listWhatsAppMessagesQuerySchema = z.object({
  status: z.enum(["problems", ...WHATSAPP_MESSAGE_STATUSES]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type ListWhatsAppMessagesQuery = z.infer<typeof listWhatsAppMessagesQuerySchema>;

export interface WhatsAppMessagesResponse {
  deliveryEnabled: boolean;
  /** Last 7 days, by status. */
  summary: Record<WhatsAppMessageStatus, number>;
  messages: WhatsAppMessageView[];
}

// ───────────── Messwala assistant (Phase 2A) ─────────────

/** How long a dashboard-made link code can be used (it is sent from the messwala's phone within minutes). */
export const WHATSAPP_OWNER_LINK_TTL_MINUTES = 15;
/** Link codes one messwala may make per hour. */
export const WHATSAPP_OWNER_LINK_CODES_PER_HOUR = 5;
/** "MESS <n>" is remembered this long; after that the messwala is asked again. */
export const WHATSAPP_OWNER_SELECTION_TTL_HOURS = 4;

export interface WhatsAppOwnerLinkStatusResponse {
  /** Whether a number is linked now. The number itself is only ever shown masked. */
  linked: boolean;
  /** Masked, e.g. "+91 ••••• ••001". Null when not linked. */
  phoneMasked: string | null;
  linkedAt: string | null;
  lastUsedAt: string | null;
  /** Whether a provider is connected, so the assistant can answer at all. */
  deliveryEnabled: boolean;
}

export interface CreateWhatsAppOwnerLinkCodeResponse {
  /** Shown ONCE, formatted XXXX-XXXX. */
  code: string;
  expiresAt: string;
  /** What to send from the phone to link, e.g. "LINK ABCD-EFGH". */
  instruction: string;
}

// ───────────── Each mess's own WhatsApp Business number (Embedded Signup) ─────────────

export type WhatsAppConnectionStatus = "CONNECTED" | "NEEDS_RECONNECT";

export interface WhatsAppConnectionResponse {
  /** The public values the Meta popup needs; null when the server is not set up for connecting numbers. */
  signup: { appId: string; configId: string; graphVersion: string } | null;
  connection: {
    status: WhatsAppConnectionStatus;
    displayPhoneNumber: string;
    /** The business name Meta shows for the number (its display name). Null until Meta has approved one. */
    verifiedName: string | null;
    /** When the number was connected (ISO). */
    connectedAt: string;
    problem: string | null;
  } | null;
}

/** What the browser hands back after Meta's popup. The server verifies the ids with Meta before storing anything. */
export const completeWhatsAppSignupSchema = z.object({
  code: z.string().min(1).max(2048),
  wabaId: z.string().regex(/^\d{5,32}$/),
  phoneNumberId: z.string().regex(/^\d{5,32}$/).optional(),
  /**
   * The number the messwala typed before Meta's window opened, in international format. The server connects only if Meta
   * returns exactly this number: typing a number never grants access to it, it only has to agree with what Meta proves.
   */
  phone: phoneSchema,
  /** Only when the number already has a two-step PIN of its own; otherwise the server picks one. Never stored. */
  pin: z.string().regex(/^\d{6}$/, "The PIN is six digits").optional(),
});
export type CompleteWhatsAppSignupRequest = z.infer<typeof completeWhatsAppSignupSchema>;

/** The mess's WhatsApp AI switch, the shared limits and today's use (UTC day). */
export interface WhatsAppAgentStatusResponse {
  /** This mess's switch (off by default). */
  enabled: boolean;
  /** The server-wide switch. The assistant answers only while both are on. */
  available: boolean;
  /** This mess has a working WhatsApp Business connection. The switch cannot be turned on without one. */
  connected: boolean;
  limits: { perSenderPerMinute: number; perSenderPerDay: number; perMessPerDay: number; perMessTokensPerDay: number };
  /** WhatsApp messages the AI took today, and model tokens used today by this mess (dashboard assistant included). */
  today: { messages: number; tokens: number };
}
