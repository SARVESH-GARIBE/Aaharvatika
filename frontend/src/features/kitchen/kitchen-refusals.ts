import { ApiError } from "../../lib/api-client";

/**
 * Why the server will not serve this account any kitchen screen (the kitchen gate, `requireKitchenMess`).
 * Shared by every Kitchen Staff Interface page so they explain it the same way.
 */
export const KITCHEN_REFUSALS: Record<string, { title: string; text: string }> = {
  NOT_FOUND: { title: "No kitchen is linked to this account", text: "Ask your messwala to add you to their mess as kitchen staff." },
  KITCHEN_MESS_AMBIGUOUS: {
    title: "This account is linked to more than one kitchen",
    text: "A kitchen account can work for one mess at a time. Ask your messwala to fix this; you cannot choose a mess here.",
  },
  MESS_NOT_ACTIVE: { title: "This mess is not active yet", text: "Menus and meal collection open here once the mess has been approved." },
  MESS_SUSPENDED: { title: "This mess is suspended", text: "Menus and meal collection are unavailable while the mess is suspended." },
};

export function kitchenRefusal(error: unknown): { code: string; title: string; text: string } | null {
  if (!(error instanceof ApiError)) return null;
  const refusal = KITCHEN_REFUSALS[error.code];
  return refusal ? { code: error.code, ...refusal } : null;
}
