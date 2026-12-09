import { ApiError } from "../../lib/api-client";
import { describeError, type DescribedError } from "../../lib/errors";

/** Plain-language messages for every billing refusal the server can give (M4a–M4c). Never raw server text. */
const MESSAGES: Record<string, string> = {
  VALIDATION_ERROR: "Some details are not valid. Check them and try again.",
  FORBIDDEN: "Only a messwala can do this.",
  NOT_FOUND: "That could not be found in this mess. It may have been removed, or the page is out of date.",
  MESS_NOT_ACTIVE: "This mess has not been approved yet. Billing for students starts once it is active.",
  MESS_SUSPENDED: "This mess has been suspended.",
  BILLING_BUSY: "Another billing change for this mess is in progress. Wait a moment and try again — nothing was recorded twice.",
  // Policy, plans, items
  POLICY_EFFECTIVE_DATE_INVALID: "A policy takes effect from the 1st of this or a later month, and never in a month whose billing cycle has already opened.",
  PLAN_NAME_EXISTS: "A plan with this name already exists.",
  ITEM_NAME_EXISTS: "An item with this name already exists.",
  PLAN_RATES_EXCEED_PRICE: "The meal rates add up to more than the monthly price in some month. Lower a rate or raise the price.",
  PLAN_ARCHIVED: "This plan is archived. Restore it first.",
  ITEM_ARCHIVED: "This item is archived. Restore it first.",
  PLAN_VERSION_CHANGED: "Someone changed this plan meanwhile. Reload it and make your change again.",
  ITEM_VERSION_CHANGED: "Someone changed this item meanwhile. Reload it and make your change again.",
  PLAN_VERSION_NOT_CURRENT: "That is not the plan's current price any more. Reload and try again.",
  ITEM_VERSION_NOT_CURRENT: "That is not the item's current price any more. Reload and try again.",
  MEAL_TYPE_ARCHIVED: "One of the meals is archived and cannot be used in a new price.",
  // Subscriptions
  NOT_A_STUDENT: "Only a student account can do this.",
  STUDENT_NOT_ACTIVE: "This student is not active in the mess.",
  SUBSCRIPTION_OVERLAP: "The student already has a subscription on some of these dates.",
  SUBSCRIPTION_ENDED: "This subscription has already ended.",
  PLAN_UNCHANGED: "The student is already on this plan version.",
  SUBSCRIPTION_END_BEFORE_COLLECTION: "The student collected a meal after that date, so the subscription cannot end earlier.",
  DATE_TOO_EARLY: "That date is too early.",
  DATE_TOO_LATE: "That date is too far ahead.",
  ITEM_NOT_A_PORTION: "Only a portion item (such as roti) can change a standing portion.",
  ITEM_NOT_APPLICABLE: "That item does not apply to this meal.",
  MEAL_NOT_IN_PLAN: "The student's plan does not include this meal.",
  REDUCTION_NOT_OFFERED: "This item offers no credit for fewer units.",
  ITEM_CHANGE_OUTSIDE_SUBSCRIPTION: "The change must start on a date the subscription covers.",
  // Ledger
  IDEMPOTENCY_KEY_REQUIRED: "The request could not be identified safely. Please try again.",
  IDEMPOTENCY_KEY_REUSED: "This form was already submitted with different details. Close it and start again.",
  MEMBER_WRONG_NUMBER: "This record has a wrong phone number. Record money on the corrected student instead.",
  REFUND_EXCEEDS_REFUNDABLE: "That is more than can be refunded against this payment right now.",
  REFUND_PAYMENT_REVERSED: "This payment was reversed and cannot be refunded.",
  REFUNDS_EXIST: "This payment has refunds. Reverse its refunds first.",
  ALREADY_REVERSED: "This entry has already been reversed.",
  NOT_REVERSIBLE: "Only payments, refunds and manual adjustments can be reversed by hand.",
  // Cycles
  BILLING_NOT_ENABLED: "Billing is not enabled for that month. Set a billing policy first.",
  NO_OPEN_CYCLE: "There is no open billing month for this date. Open the month in Billing cycles first.",
  CYCLE_EXISTS: "That month's billing cycle is already open.",
  CYCLE_NOT_CONSECUTIVE: "Billing months are opened one after another.",
  CYCLE_TOO_EARLY: "The first billing month is this month or the next.",
  CYCLE_TOO_FAR_AHEAD: "A billing month can be opened at most one month ahead.",
  PREVIEW_STALE: "Something changed since the preview (for example a new subscription). Preview again before opening.",
  CYCLE_ALREADY_CLOSED: "This billing month is already closed.",
  NEXT_CYCLE_NOT_OPEN: "Open the next month's billing cycle before closing this one.",
  PREVIOUS_CYCLE_OPEN: "Close the earlier month first.",
  CYCLE_NOT_OVER: "A month can be closed only after its last day.",
  CYCLE_NOT_SETTLED: "Some meal passes for this month are still valid. Try again after they expire.",
  BILLING_EVENTS_PENDING: "Late meal events are still waiting to be settled. Retry them in Reconciliation, then close.",
  BILLING_EVENTS_FAILED: "A late meal event could not be settled, so the month was not closed. See Reconciliation.",
  SETTLEMENT_MISMATCH: "A posted entry no longer matches its inputs. Nothing was changed — please report this.",
  // Meal adjustments
  CYCLE_CLOSED: "That month is closed. Correct it with a ledger adjustment on the student's account.",
  CYCLE_NOT_OPEN: "A late change needs that month's billing cycle to be open.",
  NOT_SCHEDULED: "The student's plan does not include this meal on that date.",
  ALREADY_COVERED: "The student's plan already includes this meal.",
  ALREADY_SKIPPED: "There is already an active skip for this meal.",
  ALREADY_ORDERED: "There is already an active extra meal for this meal.",
  ALREADY_CANCELLED: "This adjustment has already been cancelled.",
  OVERRIDE_REASON_REQUIRED: "The cutoff has passed. A late change needs an override reason.",
  OVERRIDE_NOT_NEEDED: "The cutoff has not passed, so no override reason is needed. Clear it and try again.",
  NO_SERVICE_TIME: "This meal has no service time on that date.",
  ITEM_KIND_MISMATCH: "Use a portion item for extra or fewer units, and a meal item for extra or guest meals.",
  GUEST_MEAL_TOO_EARLY: "Guest meals are recorded after the meal has been served.",
  MEAL_NOT_SERVED: "This meal was not served, so no guest meal can be recorded.",
  GUEST_MEAL_NOT_CANCELLABLE: "A guest meal is charged once recorded and cannot be cancelled. Correct it with a ledger adjustment.",
  // Reconciliation
  ALREADY_DISMISSED: "This collection was already dismissed with another reason.",
  NOT_UNCOVERED: "A subscription or an extra-meal order covers this collection, so there is nothing to dismiss.",
  COLLECTION_VOIDED: "This collection was voided; it needs no review.",
};

/** A safe message for a failed billing request. */
export function describeBillingError(error: unknown): DescribedError {
  if (error instanceof ApiError && MESSAGES[error.code]) {
    return { message: MESSAGES[error.code] as string, ...(error.requestId ? { requestId: error.requestId } : {}) };
  }
  return describeError(error);
}

export const errorCode = (error: unknown): string | null => (error instanceof ApiError ? error.code : null);
