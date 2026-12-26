import { ApiError } from "../api/client";

const KNOWN: Record<string, string> = {
  NETWORK_ERROR: "Cannot reach the server. Check your connection and try again.",
  TIMEOUT: "The server took too long to answer. Check your connection and try again.",
  UNAUTHENTICATED: "Your session has ended. Please sign in again.",
  INVALID_CREDENTIALS: "Wrong email or password.",
  SESSION_NOT_KEPT: "You signed in, but this phone did not keep the sign-in. Close the app, open it again and try once more. If it keeps happening, contact support and quote the reference below.",
  TOO_MANY_REQUESTS: "Too many attempts. Wait a few minutes and try again.",
  FORBIDDEN: "You do not have permission to do this.",
  MESS_SUSPENDED: "This mess has been suspended.",
  NOT_FOUND: "That could not be found.",
  INTERNAL_ERROR: "Something went wrong on the server. Please try again.",
  EMAIL_TAKEN: "An account with this email already exists. Go back and sign in instead.",
  EMAIL_VERIFICATION_REQUIRED: "This server needs the emailed code to create an account.",
  OTP_INVALID: "That code is not right. Check it and try again.",
  OTP_EXPIRED: "That code has expired. Go back and ask for a new one.",
  OTP_ATTEMPTS_EXCEEDED: "Too many wrong codes. Go back and ask for a new one.",
  RESEND_COOLDOWN: "Wait a moment before asking for another code.",
  EMAIL_NOT_CONFIGURED: "This server cannot send email right now. Try again later.",
  VALIDATION_ERROR: "Some details are not valid. Check them and try again.",
};

export interface DescribedError {
  message: string;
  /** Quote this when asking for help; it finds the request in the server log. */
  requestId?: string;
}

/**
 * The server answers an address it does not have with 404 and the message "Route not found" (a missing record says what
 * it could not find). That means this app is newer than the server it talks to, which no retry can fix, so say so.
 */
export const isMissingOnServer = (error: unknown): boolean => error instanceof ApiError && error.status === 404 && error.code === "NOT_FOUND" && error.message === "Route not found";

export function describeError(error: unknown): DescribedError {
  if (isMissingOnServer(error)) {
    const e = error as ApiError;
    return { message: "This feature is not available on the server yet. The app is newer than the server: ask support to update the server, and quote the reference below.", ...(e.requestId ? { requestId: e.requestId } : {}) };
  }
  if (error instanceof ApiError) {
    return { message: KNOWN[error.code] ?? error.message, ...(error.requestId ? { requestId: error.requestId } : {}) };
  }
  return { message: "Something went wrong. Please try again." };
}
