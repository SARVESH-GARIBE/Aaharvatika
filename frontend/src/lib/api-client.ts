/**
 * The only place the app talks to the backend. Sends the session cookie (same origin), speaks
 * JSON, and turns every failure into an ApiError the UI can describe.
 */
import { isDemo } from "../features/demo/demo-mode";

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "/api/v1";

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

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  /** Undefined values are left out. */
  query?: Record<string, string | number | boolean | undefined>;
  signal?: AbortSignal;
  /** Extra request headers (e.g. an Idempotency-Key for billing writes). */
  headers?: Record<string, string>;
}

export function buildUrl(path: string, query: RequestOptions["query"]): string {
  // Demo Mode: plain download links must not reach the server either (the browser may hold a real session cookie).
  if (isDemo()) return "data:text/plain,Downloads%20are%20switched%20off%20in%20the%20Aaharvatika%20demo.";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) params.set(key, String(value));
  }
  const queryString = params.toString();
  return `${API_BASE}${path}${queryString ? `?${queryString}` : ""}`;
}

interface ErrorBody {
  error?: { code?: unknown; message?: unknown; details?: unknown; requestId?: unknown };
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  // Demo Mode: answered from fictional data in this tab. Nothing below (and no network request) runs.
  if (isDemo()) return (await import("../features/demo/demo-server")).demoRequest<T>(path, options);
  const { method = "GET", query, signal, headers } = options;
  // The server refuses any POST, PUT or PATCH that is not sent as JSON (415), even one with nothing to say
  // ("start this trip"), so a change with no body is sent as an empty JSON object.
  const body = options.body ?? (method === "POST" || method === "PUT" || method === "PATCH" ? {} : undefined);
  let response: Response;
  try {
    response = await fetch(buildUrl(path, query), {
      method,
      credentials: "same-origin",
      headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(headers ?? {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    throw new ApiError(0, "NETWORK_ERROR", "Cannot reach the server");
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
