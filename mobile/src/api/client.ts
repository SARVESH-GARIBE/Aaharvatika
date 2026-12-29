/**
 * The only place the app talks to the backend. The server accepts just its session cookie, so requests use the
 * platform cookie jar (credentials: "include"); nothing is stored by the app itself.
 */
import { apiBase } from "../config";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  readonly requestId: string | undefined;

  constructor(status: number, code: string, message: string, details?: unknown, requestId?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }
}

/** A request that has not answered in this long is given up (a phone on a bad connection otherwise waits forever). */
export const REQUEST_TIMEOUT_MS = 30_000;

/**
 * Reading a photo (receipt, register page, payment proof) runs a text-recognition engine on the server, which allows itself
 * 45 seconds per pass and may try a turned or straightened copy. Giving up at 30 seconds abandoned work the server was still
 * doing and made every retry queue behind it.
 */
export const READ_PHOTO_TIMEOUT_MS = 120_000;

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  /** Undefined values are left out. */
  query?: Record<string, string | number | boolean | undefined>;
  signal?: AbortSignal;
  /** Extra headers (e.g. an Idempotency-Key for billing writes). */
  headers?: Record<string, string>;
  /** Give up after this long. Defaults to REQUEST_TIMEOUT_MS; a request the server legitimately works on for longer (reading a photo) asks for more. */
  timeoutMs?: number;
}

export function buildUrl(base: string, path: string, query: RequestOptions["query"]): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) params.set(key, String(value));
  }
  const qs = params.toString();
  return `${base}${path}${qs ? `?${qs}` : ""}`;
}

interface ErrorBody {
  error?: { code?: unknown; message?: unknown; details?: unknown; requestId?: unknown };
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = "GET", body, query, signal, headers, timeoutMs = REQUEST_TIMEOUT_MS } = options;
  let response: Response;
  // Our own controller carries the timeout; the caller's signal (react-query cancelling a request) is forwarded to it.
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const forward = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", forward);
  }
  try {
    response = await fetch(buildUrl(apiBase(), path, query), {
      method,
      credentials: "include",
      headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(headers ?? {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
  } catch (cause) {
    if (timedOut) throw new ApiError(0, "TIMEOUT", "The server took too long to respond");
    if (cause instanceof Error && cause.name === "AbortError") throw cause;
    throw new ApiError(0, "NETWORK_ERROR", "Cannot reach the server");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", forward);
  }

  if (response.status === 204) return undefined as T;

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }

  if (!response.ok) {
    const error = (payload as ErrorBody | undefined)?.error;
    throw new ApiError(
      response.status,
      typeof error?.code === "string" ? error.code : "UNKNOWN_ERROR",
      typeof error?.message === "string" ? error.message : "Something went wrong",
      error?.details,
      typeof error?.requestId === "string" ? error.requestId : undefined,
    );
  }
  return payload as T;
}
