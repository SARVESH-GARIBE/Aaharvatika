import { ApiError } from "../../lib/api-client";
import { describeError } from "../../lib/errors";

/** A refused change comes with a sentence the server wrote for the student; anything else uses the app's own wording. */
export const studentError = (error: unknown): string => (error instanceof ApiError && error.status === 409 && error.message ? error.message : describeError(error).message);
