import { vi } from "vitest";

/**
 * A fake `fetch` for the Meta Cloud API tests: no network, every call recorded, and each call answered by the next
 * responder (the last one repeats). Responders build a NEW Response each time, so a body is never read twice.
 */

export interface FetchCall {
  url: string;
  init: RequestInit;
}
export type Responder = (call: FetchCall) => Response | Promise<Response>;

export const json = (body: unknown, status = 200): Responder => () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
export const text = (body: string, status: number): Responder => () => new Response(body, { status });

/** What Meta answers when it accepts a message. */
export const accepted = (id = "wamid.ACCEPTED-1", to = "919876500001"): Responder =>
  json({ messaging_product: "whatsapp", contacts: [{ input: to, wa_id: to }], messages: [{ id }] });

/** A Meta error answer (`error.code` is Meta's own code). */
export const metaError = (code: number, status = 400, message = "Something went wrong"): Responder =>
  json({ error: { message, type: "OAuthException", code, fbtrace_id: "trace" } }, status);

export function fakeFetch(...responders: Responder[]) {
  const calls: FetchCall[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    const responder = responders.length > 1 ? responders.shift()! : responders[0]!;
    return responder(call);
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}
