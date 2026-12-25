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
  VALIDATION_ERROR: "Some details are not valid. Check them and try again.",
};

export interface DescribedError {
  message: string;
  /** Quote this when asking for help; it finds the request in the server log. */
  requestId?: string;
}

export function describeError(error: unknown): DescribedError {
  if (error instanceof ApiError) {
    return { message: KNOWN[error.code] ?? error.message, ...(error.requestId ? { requestId: error.requestId } : {}) };
  }
  return { message: "Something went wrong. Please try again." };
}
