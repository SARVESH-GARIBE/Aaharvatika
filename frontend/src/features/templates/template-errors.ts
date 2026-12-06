import { ApiError } from "../../lib/api-client";
import { describeError, type DescribedError } from "../../lib/errors";

const TEMPLATE_MESSAGES: Record<string, string> = {
  TEMPLATE_NAME_EXISTS: "A template with this name already exists. Choose another name.",
  TEMPLATE_LIMIT: "This mess already has the most templates allowed (50). Archive one you no longer use first.",
  TEMPLATE_ARCHIVED: "This template is archived. Restore it before changing it.",
  MEAL_TYPE_ARCHIVED: "A meal type in this plan was archived in the meantime. Reload the template to see the current meal types.",
  MENU_BUSY: "Another change to this mess's menus is being saved right now. Try again in a moment.",
  VALIDATION_ERROR: "Some details are not valid. Check them and try again.",
  NOT_FOUND: "This template, or one of its meal types, no longer exists in this mess.",
  MESS_SUSPENDED: "This mess has been suspended. Templates cannot be changed.",
};

/** A safe message for a failed template request. Never shows raw server text. */
export function describeTemplateError(error: unknown): DescribedError {
  const base = describeError(error);
  if (error instanceof ApiError && TEMPLATE_MESSAGES[error.code]) return { ...base, message: TEMPLATE_MESSAGES[error.code] as string };
  return base;
}

/** The revision the server holds now, from a 409 REVISION_CONFLICT; null for any other error. */
export function conflictRevision(error: unknown): number | null {
  if (!(error instanceof ApiError) || error.code !== "REVISION_CONFLICT") return null;
  const current = (error.details as { currentRevision?: unknown } | undefined)?.currentRevision;
  return typeof current === "number" && Number.isInteger(current) && current >= 1 ? current : null;
}

export const isNameTaken = (error: unknown): boolean => error instanceof ApiError && error.code === "TEMPLATE_NAME_EXISTS";
