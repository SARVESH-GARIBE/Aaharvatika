import { ApiError } from "../../lib/api-client";
import { describeError, type DescribedError } from "../../lib/errors";

const MESSAGES: Record<string, string> = {
  PREVIEW_STALE: "The menus changed since this preview (or a meal just became final), so nothing was published. The preview has been refreshed: check it and publish again.",
  DATE_IN_PAST: "The dates include a day that has already passed. Start from today or later.",
  RANGE_TOO_LARGE: "Choose a shorter range of dates.",
  VALIDATION_ERROR: "Some details are not valid. Check them and try again.",
  TEMPLATE_ARCHIVED: "That template was archived. Choose another template, or none.",
  NOT_FOUND: "That could not be found in this mess.",
  MESS_NOT_ACTIVE: "This mess has not been approved yet. Menus can be previewed, but published or withdrawn only once it is active.",
  MESS_SUSPENDED: "This mess has been suspended. Menus cannot be changed.",
  MENU_BUSY: "Another change to this mess's menus is being saved right now. Try again in a moment.",
  SERVICE_WINDOW_MISSING: "A meal no longer has a service time on one of these dates. Preview again.",
};

/** A safe message for a failed publishing request. Never shows raw server text. */
export function describePublishError(error: unknown): DescribedError {
  const base = describeError(error);
  if (error instanceof ApiError && MESSAGES[error.code]) return { ...base, message: MESSAGES[error.code] as string };
  return base;
}

export const isPreviewStale = (error: unknown): boolean => error instanceof ApiError && error.code === "PREVIEW_STALE";
