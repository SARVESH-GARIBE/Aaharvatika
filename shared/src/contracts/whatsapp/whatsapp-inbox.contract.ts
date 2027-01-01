import { z } from "zod";

/** WhatsApp inbox: what people sent to a mess's connected number, and the messwala's replies. Kept for 90 days. */
export const WHATSAPP_CHAT_RETENTION_DAYS = 90;
export const WHATSAPP_REPLY_MAX_LENGTH = 4096;

/** `clientId` is made once per message written, so pressing Send twice sends it once. */
export const sendWhatsAppReplySchema = z.object({ clientId: z.uuid(), text: z.string().trim().min(1).max(WHATSAPP_REPLY_MAX_LENGTH) }).strict();
export type SendWhatsAppReplyInput = z.infer<typeof sendWhatsAppReplySchema>;

export type WhatsAppChatDirection = "IN" | "OUT";
/** Of a reply. UNKNOWN: WhatsApp did not answer, so it may or may not have gone. */
export type WhatsAppReplyStatus = "SENDING" | "SENT" | "DELIVERED" | "READ" | "FAILED" | "UNKNOWN";

export interface WhatsAppChatSummary {
  /** The id of the latest message; opens this person's conversation (so no phone number goes into a URL). */
  id: string;
  phone: string;
  /** The student with this number in this mess, or null for someone who is not a student. */
  studentId: string | null;
  /** The student's name, else the name on their WhatsApp profile, else null. */
  name: string | null;
  lastType: string;
  lastBody: string;
  lastDirection: WhatsAppChatDirection;
  lastAt: string;
}
export interface WhatsAppChatListResponse {
  items: WhatsAppChatSummary[];
}
export interface WhatsAppChatMessageView {
  id: string;
  /** "text", or what was sent instead: "image", "audio", "document"… (the file itself is not kept). */
  type: string;
  body: string;
  direction: WhatsAppChatDirection;
  /** Null for a message from the other person. */
  status: WhatsAppReplyStatus | null;
  /** Why a reply was not sent, as a code. */
  errorCode: string | null;
  /** When it arrived, or when the reply was written. */
  receivedAt: string;
}
export interface WhatsAppChatThreadResponse {
  chat: WhatsAppChatSummary;
  /** Oldest first; the latest 200. */
  messages: WhatsAppChatMessageView[];
  /** WhatsApp allows a typed reply only for 24 hours after the person's last message. */
  reply: { blocked: "WINDOW_CLOSED" | "NOT_CONNECTED" | null; until: string | null };
}
