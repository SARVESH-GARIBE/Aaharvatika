import type { WhatsAppMessageKind, WhatsAppMessageStatus, WhatsAppStudentState } from "@aaharvatika/shared";
import type { BadgeTone } from "../../components/ui/Badge";

export const STATE: Record<WhatsAppStudentState, { label: string; tone: BadgeTone; text: string }> = {
  NOT_INVITED: { label: "Not messaged yet", tone: "neutral", text: "Replies start as soon as the student sends any message to the mess from their enrolled number. Meals are not affected." },
  INVITED: { label: "Code given", tone: "info", text: "Waiting for the student to send the code from their enrolled number." },
  CONFIRMED: { label: "On WhatsApp", tone: "success", text: "The student has messaged the mess from this number and can request meal passes on WhatsApp." },
  OPTED_OUT: { label: "Opted out", tone: "warning", text: "The student asked not to get WhatsApp messages. Nothing is sent. Meals are not affected." },
  INACTIVE: { label: "Unavailable", tone: "neutral", text: "Deactivated students and wrong numbers cannot use WhatsApp." },
};

export const KIND: Record<WhatsAppMessageKind, string> = {
  OPT_IN_CONFIRMED: "Opt-in confirmation",
  MEAL_PASS: "Meal pass",
  PASS_UNAVAILABLE: "Pass not available",
  COLLECTION_CONFIRMED: "Collection confirmation",
  SHORTAGE_NOTICE: "Shortage notice",
  STUDENT_INFO: "Reply to a question",
  REQUEST_DECISION: "Answer to a meal request",
  ANNOUNCEMENT: "Notification from you",
  FEE_REMINDER: "Fee reminder",
};

/** "Sent" means handed to WhatsApp, not delivered: only a delivery receipt says that. */
export const STATUS: Record<WhatsAppMessageStatus, { label: string; tone: BadgeTone }> = {
  QUEUED: { label: "Waiting to send", tone: "neutral" },
  SENDING: { label: "Sending", tone: "info" },
  SENT: { label: "Sent (not yet confirmed delivered)", tone: "info" },
  DELIVERED: { label: "Delivered", tone: "success" },
  READ: { label: "Read", tone: "success" },
  FAILED: { label: "Failed", tone: "danger" },
  UNCERTAIN: { label: "Delivery unknown (not resent)", tone: "warning" },
  CANCELLED: { label: "Not sent", tone: "neutral" },
  TEMPLATE_REQUIRED: { label: "Template required (not sent)", tone: "warning" },
};

const REASONS: Record<string, string> = {
  OPTED_OUT: "the student opted out",
  NOT_ALLOWED: "the student cannot receive WhatsApp messages",
  NO_WHATSAPP_CONSENT: "the student has not opted in",
  NO_MEAL_OPEN: "no meal was open for collection",
  NOT_SUBSCRIBED: "no meal plan covers this meal",
  NOT_PUBLISHED: "the menu is not published",
  CLOSED: "the meal is closed",
  NO_SERVICE_TIME: "the meal has no service time",
  NOT_YET_OPEN: "collection had not opened yet",
  WINDOW_OVER: "collection time was over",
  ALREADY_COLLECTED: "the meal was already collected",
  NOT_ELIGIBLE: "the student is not active",
  MESS_NOT_ACTIVE: "the mess is not active",
  INVALID_RECIPIENT: "this number cannot receive WhatsApp messages",
  PROVIDER_UNAVAILABLE: "WhatsApp could not be reached",
  PROVIDER_NOT_CONFIGURED: "WhatsApp is not connected",
  SEND_UNCONFIRMED: "an earlier send was interrupted",
  COLLECTED: "the student collected the meal before it was sent",
  VOIDED: "the collection was voided",
  PASS_ALREADY_ISSUED: "a pass for this meal already works",
};

export const reasonText = (code: string | null): string | null => (code ? (REASONS[code] ?? code.toLowerCase().replace(/_/g, " ")) : null);
