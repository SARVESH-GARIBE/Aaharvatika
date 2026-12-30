/** WhatsApp inbox: what people sent to a mess's connected number. Messwala only; read-only; kept for 90 days. */
export const WHATSAPP_CHAT_RETENTION_DAYS = 90;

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
  receivedAt: string;
}
export interface WhatsAppChatThreadResponse {
  chat: WhatsAppChatSummary;
  /** Oldest first; the latest 200. */
  messages: WhatsAppChatMessageView[];
}
