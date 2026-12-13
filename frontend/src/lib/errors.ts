import { ApiError } from "./api-client";

export interface DescribedError {
  message: string;
  /** Quote this when asking for help; it finds the request in the server log. */
  requestId?: string;
}

const KNOWN: Record<string, string> = {
  NETWORK_ERROR: "Cannot reach the server. Check your connection and try again.",
  UNAUTHENTICATED: "Your session has ended. Please sign in again.",
  INVALID_CREDENTIALS: "Wrong email or password.",
  ASSISTANT_UNAVAILABLE: "The assistant could not answer just now. Please try again.",
  TOO_MANY_REQUESTS: "Too many attempts. Wait a few minutes and try again.",
  FORBIDDEN: "You do not have permission to do this.",
  ALREADY_MARKED: "Attendance is already marked for this date. Use Correct to change it.",
  FUTURE_DATE: "Attendance cannot be marked for a future date.",
  MESS_NOT_ACTIVE: "This mess has not been approved yet. Students can be managed once it is active.",
  MESS_SUSPENDED: "This mess has been suspended.",
  NOT_FOUND: "That could not be found.",
  MEMBER_ALREADY_INACTIVE: "This student is already deactivated.",
  STUDENT_HAS_SUBSCRIPTION: "This student still has a meal plan. End the subscription first, then try again.",
  MEMBER_ALREADY_ACTIVE: "This student is already active.",
  MEMBER_WRONG_NUMBER: "This record was marked as a wrong number and can no longer be changed.",
  MEMBER_ALREADY_REPLACED: "The correct number has already been enrolled for this student.",
  MEMBER_NOT_MARKED_WRONG: "Report the number as wrong first, then enroll the correct one.",
  INTERNAL_ERROR: "Something went wrong on the server. Please try again.",
  VALIDATION_ERROR: "Some details are not valid. Check them and try again.",
  EMAIL_TAKEN: "An account with this email already exists. Sign in instead.",
  OTP_INVALID: "That code is not right. Check the email and try again.",
  OTP_EXPIRED: "This code has expired. Send a new code.",
  OTP_ATTEMPTS_EXCEEDED: "Too many wrong codes. Send a new code.",
  RESEND_COOLDOWN: "Please wait a minute before asking for another code.",
  TOO_MANY_CODES: "Too many codes were sent. Please try again in an hour.",
  EMAIL_NOT_CONFIGURED: "Email verification is not available right now. Please try again later.",
  EMAIL_SEND_FAILED: "The verification email could not be sent. Please try again.",
  USER_NOT_FOUND: "No account exists with this email. Ask them to create an account first, then add them.",
  KITCHEN_MEMBERSHIP_EXISTS: "This person already works in a kitchen. One account can be kitchen staff of one mess only.",
  MEMBER_EXISTS: "This person is already a member of this mess.",
  MEMBER_INACTIVE: "This person's membership is deactivated. Reactivate it instead.",
  CANNOT_MODIFY_SELF: "You cannot change or deactivate your own membership. Another messwala must do it.",
  STUDENT_ROLE_FIXED: "Student and staff memberships cannot be converted into each other.",
  MEAL_TYPE_EXISTS: "A meal type with this name already exists.",
  MEAL_TYPE_LIMIT: "This mess already has the maximum number of active meal types.",
  MEAL_TYPE_ARCHIVED: "This meal type is archived. Restore it first.",
  DATE_IN_PAST: "New times cannot start on a date that has already begun. Choose tomorrow or later.",
  SERVICE_WINDOW_EFFECTIVE_DATE: "That change would affect a meal whose menu is already locked or published. Choose a later date.",
  TIME_ZONE_LOCKED: "The time zone cannot change once service times or published menus exist.",
  MENU_BUSY: "Another change to this mess is in progress. Please try again.",
  PHONE_PREVIOUSLY_WRONG: "This number was marked as wrong in this mess before.",
  // Closures and holidays
  CLOSURE_CONFLICT: "That date or meal is already closed.",
  CLOSURE_TOO_LATE: "That meal's menu is already locked. Record it as an emergency closure instead.",
  EMERGENCY_IN_FUTURE: "An emergency closure is for today or an earlier day. Plan a future closure as a holiday.",
  BACKDATED_NOT_EMERGENCY: "A past day can only be recorded as an emergency closure.",
  STUDENT_INACTIVE: "This student is deactivated or has a wrong number, so WhatsApp cannot be set up.",
  WHATSAPP_ALREADY_CONFIRMED: "This student has already opted in to WhatsApp.",
  WHATSAPP_ALREADY_OPTED_OUT: "This student has already opted out of WhatsApp.",
  WHATSAPP_BUSY: "Another change to this student is in progress. Please try again.",
  BACKDATED_CYCLE_NOT_OPEN: "A past day can be closed or reopened only while that month's billing cycle is open. Open the month's cycle first.",
  CLOSURE_ALREADY_LIFTED: "This closure has already been lifted.",
  CYCLE_CLOSED: "That month's billing cycle is closed, so its days can no longer change. Correct a bill with a ledger adjustment.",
  DATE_TOO_LATE: "That date is too far ahead.",
  DATE_TOO_EARLY: "Days that have already started keep their weekly off. Choose today or later.",
  WEEKLY_OFF_CONFLICT: "That weekday and meal already have a weekly off.",
  WEEKLY_OFF_START_TOO_EARLY: "A weekly off starts tomorrow at the earliest.",
  WEEKLY_OFF_ENDED: "This weekly off has already been ended.",
  MEAL_TYPE_NOT_FOUND: "One of the meals is not an active meal of this mess.",
  MEAL_CLOSED: "The mess is closed for this meal.",
  // Manual meal pass
  NOT_ELIGIBLE: "This student is deactivated or has a wrong number, so no meal pass can be issued.",
  NOT_SUBSCRIBED: "No meal plan or extra-meal order covers this meal for the student.",
  NOT_PUBLISHED: "This meal's menu is not published.",
  CLOSED: "The mess is closed for this meal.",
  NO_SERVICE_TIME: "This meal has no service time.",
  NOT_YET_OPEN: "Collection for this meal has not opened yet. Passes can be issued from 30 minutes before service.",
  WINDOW_OVER: "Collection time for this meal is over.",
  ALREADY_COLLECTED: "The student has already collected this meal.",
  PASS_ALREADY_ISSUED: "The student already has a pass that works for this meal. Replace it only if it is lost.",
  // Shortages
  MEAL_NOT_PUBLISHED: "This meal's menu is not published.",
  MEAL_NOT_AVAILABLE: "This meal has no service time today.",
  // Cooking status (kitchen)
  NOT_TODAY: "This screen shows another day. Reload to see today's meals.",
  INVALID_COOKING_TRANSITION: "Change the cooking status one step at a time.",
  MEAL_OVER: "Collection for this meal is over, so a shortage notice would reach nobody in time.",
  UNKNOWN_ITEM: "One of the items is not on this meal's published menu.",
  SHORTAGE_ALREADY_REPORTED: "A shortage for this meal is already waiting for the messwala.",
  SHORTAGE_ALREADY_DECIDED: "This shortage has already been authorized or dismissed.",
  SHORTAGE_BUSY: "Collection for this meal is busy right now. Please try again.",
  // Inventory
  INGREDIENT_NAME_TAKEN: "An ingredient with this name already exists (it may be archived).",
  INGREDIENT_ARCHIVED: "This ingredient is archived. Restore it to record stock.",
  INSUFFICIENT_STOCK: "There is not that much in stock.",
  STOCK_COUNT_UNCHANGED: "The count matches the current stock: nothing to adjust.",
  STOCK_DATE_IN_FUTURE: "Stock cannot be recorded for a future date.",
  STOCK_DATE_TOO_OLD: "Stock can be recorded for the last 31 days only.",
};

/** A message safe and useful to show to a messwala. Never shows raw server text for unknown codes. */
export function describeError(error: unknown): DescribedError {
  if (error instanceof ApiError) {
    return {
      message: KNOWN[error.code] ?? "Something went wrong. Please try again.",
      ...(error.requestId ? { requestId: error.requestId } : {}),
    };
  }
  return { message: "Something went wrong. Please try again." };
}
