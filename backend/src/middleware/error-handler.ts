import type { ErrorRequestHandler, Request } from "express";
import { AppError, type ErrorResponseBody } from "../shared/errors/app-error.js";

interface ClientError {
  status: number;
  code: string;
  message: string;
  details?: unknown;
}

/** Errors thrown by Express's body parser carry a `type` and a 4xx `status`. */
function isBodyParserError(err: unknown): err is { type: string; status: number } {
  return (
    typeof err === "object" &&
    err !== null &&
    typeof (err as { type?: unknown }).type === "string" &&
    typeof (err as { status?: unknown }).status === "number"
  );
}

/** Maps a known error to a safe client response, or returns null if unknown. */
function toClientError(err: unknown): ClientError | null {
  if (err instanceof AppError) {
    return { status: err.statusCode, code: err.code, message: err.message, details: err.details };
  }
  // A raw ZodError is deliberately NOT mapped here: request validation must convert it with
  // AppError.validation(). An unconverted ZodError comes from internal data and is a 500.
  if (isBodyParserError(err)) {
    if (err.type === "entity.parse.failed") {
      return { status: 400, code: "INVALID_JSON", message: "Request body is not valid JSON" };
    }
    if (err.type === "entity.too.large") {
      return { status: 413, code: "PAYLOAD_TOO_LARGE", message: "Request body is too large" };
    }
    if (err.status >= 400 && err.status < 500) {
      return { status: err.status, code: "BAD_REQUEST", message: "Malformed request" };
    }
  }
  return null;
}

function requestIdOf(req: Request): string {
  return typeof req.id === "string" ? req.id : String(req.id ?? "");
}

/**
 * The single place that turns errors into HTTP responses.
 * - Known errors → their status and safe message.
 * - Anything else → 500 with a generic message; details go to the log only.
 * Every response carries the request ID so it can be traced in the logs.
 */
export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  const requestId = requestIdOf(req);
  const known = toClientError(err);

  const body: ErrorResponseBody = known
    ? {
        error: {
          code: known.code,
          message: known.message,
          requestId,
          ...(known.details === undefined ? {} : { details: known.details }),
        },
      }
    : { error: { code: "INTERNAL_ERROR", message: "Something went wrong", requestId } };

  if (!known) {
    req.log.error({ err }, "Unhandled error");
  }

  res.status(known?.status ?? 500).json(body);
};
