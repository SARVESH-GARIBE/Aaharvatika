import { ApiError } from "../../lib/api-client";
import { describeError, type DescribedError } from "../../lib/errors";

const MESSAGES: Record<string, string> = {
  ALREADY_VOIDED: "This collection has already been voided. The page now shows the void that was recorded.",
  VALIDATION_ERROR: "Some details are not valid. Check them and try again.",
  FORBIDDEN: "Only a messwala can view or void meal collections.",
  NOT_FOUND: "This collection was not found in this mess.",
  MESS_NOT_ACTIVE: "This mess has not been approved yet, so there are no meal collections.",
  MESS_SUSPENDED: "This mess has been suspended. Meal collections cannot be viewed or changed.",
};

/** A safe message for a failed meal-collection request. Never shows raw server text. */
export function describeCollectionError(error: unknown): DescribedError {
  if (error instanceof ApiError && MESSAGES[error.code]) {
    return { message: MESSAGES[error.code] as string, ...(error.requestId ? { requestId: error.requestId } : {}) };
  }
  return describeError(error);
}
