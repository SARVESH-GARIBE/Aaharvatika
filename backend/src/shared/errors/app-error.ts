import type { ZodError } from "zod";

/**
 * An expected, client-facing error (validation failure, not found, forbidden…).
 * Its `code` and `message` are safe to send to the client.
 * Anything that is NOT an AppError is treated as an unexpected failure and
 * reported to the client only as a generic 500.
 */
export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }

  static badRequest(message: string, details?: unknown): AppError {
    return new AppError(400, "BAD_REQUEST", message, details);
  }

  static notFound(message = "Resource not found"): AppError {
    return new AppError(404, "NOT_FOUND", message);
  }

  static unauthenticated(message = "Authentication required"): AppError {
    return new AppError(401, "UNAUTHENTICATED", message);
  }

  static forbidden(message = "You do not have permission to perform this action"): AppError {
    return new AppError(403, "FORBIDDEN", message);
  }

  static messNotActive(): AppError {
    return new AppError(403, "MESS_NOT_ACTIVE", "This mess is not active yet");
  }

  static conflict(code: string, message: string): AppError {
    return new AppError(409, code, message);
  }

  /**
   * Converts a Zod error from validating REQUEST input into a 400.
   * Only field paths and rule messages are kept — never the submitted values.
   * A ZodError that is NOT converted (e.g. from parsing internal data) is a bug
   * and is reported as a 500 by the error handler.
   */
  static validation(error: ZodError): AppError {
    return new AppError(
      400,
      "VALIDATION_ERROR",
      "Request validation failed",
      error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    );
  }
}

/** Shape of every error response body. */
export interface ErrorResponseBody {
  error: {
    code: string;
    message: string;
    requestId: string;
    details?: unknown;
  };
}
