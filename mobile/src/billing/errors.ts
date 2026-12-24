import { ApiError } from "../api/client";
import { describeError, type DescribedError } from "../lib/errors";

/** Plain-language messages for the billing refusals the mobile screens can meet. Never raw server text. */
const MESSAGES: Record<string, string> = {
  MESS_NOT_ACTIVE: "This mess has not been approved yet. Billing for students starts once it is active.",
  BILLING_BUSY: "Another billing change for this mess is in progress. Wait a moment and try again — nothing was recorded twice.",
  IDEMPOTENCY_KEY_REQUIRED: "The request could not be identified safely. Please try again.",
  IDEMPOTENCY_KEY_REUSED: "This form was already submitted with different details. Close it and start again.",
  MEMBER_WRONG_NUMBER: "This record has a wrong phone number. Record money on the corrected student instead.",
  ALREADY_REVERSED: "This entry has already been reversed.",
  NOT_REVERSIBLE: "Only payments, refunds and manual adjustments can be reversed by hand.",
  REFUNDS_EXIST: "This payment has refunds. Reverse its refunds first.",
  NO_OPEN_CYCLE: "There is no open billing month for this date. Open the month on the website first.",
  BILLING_NOT_ENABLED: "Billing is not enabled for that month. Set a billing policy on the website first.",
  NOT_FOUND: "That could not be found in this mess. It may have been removed, or the screen is out of date.",
  NOT_A_STUDENT: "Only a student account can do this.",
  STUDENT_NOT_ACTIVE: "This student is not active in the mess.",
};

export function describeBillingError(error: unknown): DescribedError {
  if (error instanceof ApiError) {
    const base = describeError(error);
    const message = MESSAGES[error.code] ?? base.message;
    // A lost connection on a write: the request may or may not have arrived. Retrying is safe (same key).
    return { message: error.code === "NETWORK_ERROR" || error.code === "TIMEOUT" ? `${message} If you were recording something, tap the button again: it will not be recorded twice.` : message, ...(base.requestId ? { requestId: base.requestId } : {}) };
  }
  return describeError(error);
}
