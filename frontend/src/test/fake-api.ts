import type { CurrentUserResponse, MembershipSummary, StudentDetailResponse, StudentListResponse, StudentResponse } from "@aaharvatika/shared";
import { vi } from "vitest";

export interface RecordedCall {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  credentials: RequestCredentials | undefined;
  headers: Record<string, string>;
  /** Lets a test see whether the browser cancelled the request. */
  signal: AbortSignal | undefined;
}
export interface Reply {
  status?: number;
  body?: unknown;
}
type Responder = (call: RecordedCall) => Reply | Promise<Reply>;
interface Route {
  method: string;
  path: string | RegExp;
  respond: Responder;
}

export const ok = (body: unknown, status = 200): Reply => ({ status, body });
export const fail = (status: number, code: string, details?: unknown): Reply => ({
  status,
  body: { error: { code, message: `server says ${code}`, requestId: "req-123", ...(details === undefined ? {} : { details }) } },
});

/** Replaces fetch for one test. Every request is recorded; a request nobody answers fails the test. */
export function mockApi(initial: Route[] = []) {
  const routes: Route[] = [
    // The top-bar bell of every staff screen (empty); tests about notifications override it.
    { method: "GET", path: /^\/(messes\/[^/]+|kitchen)\/notifications$/, respond: () => ok({ items: [], unread: 0, nextCursor: null }) },
    // The mess profile (its city) read by Mess setup; tests about the city override it.
    {
      method: "GET",
      path: /^\/messes\/[^/]+$/,
      respond: (call) => ok({ id: call.path.split("/")[2], name: "Mess", status: "ACTIVE", timeZone: "Asia/Kolkata", city: null, createdAt: "2026-12-01T00:00:00.000Z" }),
    },
    { method: "GET", path: /^\/(messes\/[^/]+|kitchen)\/assistant$/, respond: () => ok({ enabled: false }) },
    // The signed-in student's own page (an empty day, nothing due); tests about it override these.
    { method: "GET", path: /^\/student\/messes\/[^/]+\/meals$/, respond: () => ok({ messName: "Mess", timeZone: "Asia/Kolkata", businessDate: "2027-01-05", meals: [] }) },
    { method: "GET", path: /^\/student\/messes\/[^/]+\/delivery$/, respond: () => ok({ delivery: null }) },
    { method: "GET", path: /^\/student\/messes\/[^/]+\/bill$/, respond: () => ok({ messName: "Mess", studentName: "Student", duePaise: 0, recentPayments: [], payment: null }) },
    ...initial,
  ];
  const calls: RecordedCall[] = [];
  const unhandled: string[] = [];

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
      const url = new URL(String(input), "http://localhost");
      const call: RecordedCall = {
        method: (init.method ?? "GET").toUpperCase(),
        path: url.pathname.replace(/^\/api\/v1/, ""),
        query: Object.fromEntries(url.searchParams),
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
        credentials: init.credentials,
        headers: Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>)),
        signal: init.signal ?? undefined,
      };
      calls.push(call);
      const route = [...routes].reverse().find((r) => r.method === call.method && (typeof r.path === "string" ? r.path === call.path : r.path.test(call.path)));
      if (!route) {
        unhandled.push(`${call.method} ${call.path}`);
        throw new TypeError("no route");
      }
      // A cancelled request fails the way a real one does.
      const aborted = new Promise<never>((_, reject) => {
        const abort = () => reject(new DOMException("aborted", "AbortError"));
        if (init.signal?.aborted) abort();
        init.signal?.addEventListener("abort", abort);
      });
      const reply = await Promise.race([Promise.resolve(route.respond(call)), aborted]);
      const status = reply.status ?? 200;
      return new Response(status === 204 ? null : JSON.stringify(reply.body ?? {}), { status, headers: { "Content-Type": "application/json" } });
    },
  );

  return {
    calls,
    unhandled,
    /** Later routes win, so a test can override a default answer. */
    on(method: string, path: string | RegExp, respond: Responder | Reply) {
      routes.push({ method, path, respond: typeof respond === "function" ? respond : () => respond });
    },
    callsTo: (method: string, path: string | RegExp) =>
      calls.filter((c) => c.method === method && (typeof path === "string" ? c.path === path : path.test(c.path))),
  };
}
export type FakeApi = ReturnType<typeof mockApi>;

const id = (n: number) => `0190dddd-0000-7000-8000-${String(n).padStart(12, "0")}`;
export const [S1, S2, S3, S7, S9] = [id(1), id(2), id(3), id(7), id(9)] as [string, string, string, string, string];

export const MESS_A = "0190aaaa-0000-7000-8000-00000000000a";
export const MESS_B = "0190bbbb-0000-7000-8000-00000000000b";
export const MESS_C = "0190cccc-0000-7000-8000-00000000000c";
export const MESS_K = "0190eeee-0000-7000-8000-00000000000e";

export const membership = (o: Partial<MembershipSummary> = {}): MembershipSummary => ({
  messId: MESS_A,
  messName: "Annapurna Mess",
  messStatus: "ACTIVE",
  role: "MESSWALA",
  ...o,
});

export const me = (memberships: MembershipSummary[] = [membership()]): CurrentUserResponse => ({
  user: { id: "u1", email: "asha@example.com", name: "Asha" },
  language: "en",
  memberships,
});

export const student = (o: Partial<StudentResponse> = {}): StudentResponse => ({
  id: S1,
  name: "Ravi Kumar",
  phone: "+919876500001",
  status: "ACTIVE",
  whatsappConfirmed: false,
  whatsappConfirmedAt: null,
  enrolledAt: "2026-12-01T05:00:00.000Z",
  deactivatedAt: null,
  wrongNumberAt: null,
  replacesStudentId: null,
  replacedByStudentId: null,
  ...o,
});

export const detail = (o: Partial<StudentDetailResponse> = {}): StudentDetailResponse => ({
  ...student(),
  history: [{ action: "enrolled", at: "2026-12-01T05:00:00.000Z", by: "Asha" }],
  ...o,
});

export const listOf = (items: StudentResponse[], o: Partial<StudentListResponse> = {}): StudentListResponse => ({
  items,
  total: items.length,
  limit: 20,
  offset: 0,
  ...o,
});

/** A signed-in messwala of mess A, with an empty student list unless the test says otherwise. */
export function signedIn(memberships: MembershipSummary[] = [membership()]): FakeApi {
  const api = mockApi([{ method: "GET", path: "/auth/me", respond: () => ok(me(memberships)) }]);
  return api;
}
