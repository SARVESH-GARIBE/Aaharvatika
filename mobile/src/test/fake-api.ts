/** A tiny fake backend for tests: route "METHOD /path" -> status + JSON body. */
/** `body` may be raw bytes (a file) with the headers a download carries. */
export type Route = { status?: number; body?: unknown; headers?: Record<string, string> } | ((req: { url: string; init: RequestInit }) => { status?: number; body?: unknown } | Promise<{ status?: number; body?: unknown }>);

export function installFakeApi(routes: Record<string, Route>) {
  const calls: { key: string; init: RequestInit; url: string }[] = [];
  const fake = jest.fn(async (input: unknown, init: RequestInit = {}) => {
    const url = String(input);
    const path = url.replace(/^https?:\/\/[^/]+\/api\/v1/, "").split("?")[0];
    const key = `${init.method ?? "GET"} ${path}`;
    calls.push({ key, init, url });
    const route = routes[key];
    if (!route) return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: `no fake for ${key}` } }), { status: 404 });
    const r = (await (typeof route === "function" ? route({ url, init }) : route)) as { status?: number; body?: unknown; headers?: Record<string, string> };
    const status = r.status ?? 200;
    if (r.body instanceof Uint8Array) return new Response(r.body as unknown as BodyInit, { status, headers: r.headers ?? {} });
    return status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(r.body ?? {}), { status, headers: { "Content-Type": "application/json" } });
  });
  globalThis.fetch = fake as unknown as typeof fetch;
  return { calls, fake };
}

export const messwalaMe = {
  user: { id: "u1", email: "messwala@test.dev", name: "Owner" },
  memberships: [{ messId: "m1", messName: "Annapurna", messStatus: "ACTIVE", role: "MESSWALA" }],
};
export const kitchenMe = { user: { id: "u2", email: "kitchen@test.dev", name: "Cook" }, memberships: [{ messId: "m1", messName: "Annapurna", messStatus: "ACTIVE", role: "KITCHEN_STAFF" }] };
