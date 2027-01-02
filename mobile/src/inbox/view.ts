import type { WhatsAppChatMessageView, WhatsAppChatSummary } from "@aaharvatika/shared";
import { formatPhone } from "../lib/format";

/** What to show for a message that is not text (the file itself is not kept). */
const KINDS: Record<string, string> = { image: "Photo", video: "Video", audio: "Voice note", document: "Document", sticker: "Sticker", location: "Location", contacts: "Contact" };

export function describeMessage(type: string, body: string): string {
  if (type === "text" || type === "button" || type === "interactive") return body;
  const kind = KINDS[type] ?? "Unsupported message";
  return body ? `${kind}: ${body}` : kind;
}

export const chatName = (chat: WhatsAppChatSummary) => chat.name ?? formatPhone(chat.phone);

const STATUS: Record<string, string> = { SENDING: "Sending…", SENT: "Sent", DELIVERED: "Delivered", READ: "Read", FAILED: "Not sent", UNKNOWN: "May not have been sent" };
const REASONS: Record<string, string> = {
  INVALID_RECIPIENT: "WhatsApp cannot send to this number",
  OUTSIDE_SESSION_WINDOW: "more than 24 hours since their last message",
  PROVIDER_AUTH_FAILED: "reconnect your WhatsApp number",
  PROVIDER_RATE_LIMITED: "too many messages, try again shortly",
};

export function statusText(m: WhatsAppChatMessageView): string {
  const label = STATUS[m.status ?? ""] ?? "";
  const reason = m.status === "FAILED" ? REASONS[m.errorCode ?? ""] : undefined;
  return reason ? `${label}: ${reason}` : label;
}

/** "25 Dec, 2:05 pm" on the phone's own clock. */
export function messageTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()];
  const hour = d.getHours() % 12 || 12;
  return `${d.getDate()} ${month}, ${hour}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "am" : "pm"}`;
}
