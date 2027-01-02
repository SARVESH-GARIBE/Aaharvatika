import { describe, expect, it, vi } from "vitest";
import { api, ApiError } from "./api-client";
import { fail, mockApi, ok } from "../test/fake-api";

describe("api client", () => {
  it("sends the session cookie to the same origin and asks for JSON", async () => {
    const fake = mockApi([{ method: "GET", path: "/auth/me", respond: () => ok({ hello: 1 }) }]);
    await expect(api("/auth/me")).resolves.toEqual({ hello: 1 });
    expect(fake.calls[0]).toMatchObject({ method: "GET", path: "/auth/me", credentials: "same-origin" });
    expect(fake.calls[0]?.headers["Accept"]).toBe("application/json");
    expect(fake.calls[0]?.headers["Content-Type"]).toBeUndefined();
  });

  it("sends a change with nothing to say as JSON, which the server requires (else 415)", async () => {
    const fake = mockApi([{ method: "POST", path: "/delivery/my/trips/t1/start", respond: () => ok({}) }]);
    await api("/delivery/my/trips/t1/start", { method: "POST" });
    expect(fake.calls[0]?.headers["Content-Type"]).toBe("application/json");
    expect(fake.calls[0]?.body).toEqual({});
  });

  it("does not add a body to a read or a delete", async () => {
    const fake = mockApi([{ method: "GET", path: "/a", respond: () => ok({}) }, { method: "DELETE", path: "/b", respond: () => ok({}) }]);
    await api("/a");
    await api("/b", { method: "DELETE" });
    expect(fake.calls.map((c) => c.headers["Content-Type"])).toEqual([undefined, undefined]);
  });

  it("builds the query string and leaves out undefined values", async () => {
    const fake = mockApi([{ method: "GET", path: "/x", respond: () => ok({}) }]);
    await api("/x", { query: { q: "a b&c", status: "active", whatsapp: undefined, limit: 20, flag: false } });
    expect(fake.calls[0]?.query).toEqual({ q: "a b&c", status: "active", limit: "20", flag: "false" });
  });

  it("sends a JSON body with the right content type", async () => {
    const fake = mockApi([{ method: "POST", path: "/x", respond: () => ok({}, 201) }]);
    await api("/x", { method: "POST", body: { name: "Ravi" } });
    expect(fake.calls[0]?.body).toEqual({ name: "Ravi" });
    expect(fake.calls[0]?.headers["Content-Type"]).toBe("application/json");
  });

  it("returns nothing for 204", async () => {
    mockApi([{ method: "POST", path: "/auth/logout", respond: () => ({ status: 204 }) }]);
    await expect(api("/auth/logout", { method: "POST", body: {} })).resolves.toBeUndefined();
  });

  it("turns an error body into an ApiError with code, details and request id", async () => {
    mockApi([{ method: "POST", path: "/x", respond: () => fail(409, "MEMBER_EXISTS", { studentId: "s9" }) }]);
    const error = await api("/x", { method: "POST", body: {} }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: "MEMBER_EXISTS", details: { studentId: "s9" }, requestId: "req-123" });
  });

  it("copes with an error that is not JSON (a proxy page, say)", async () => {
    vi.stubGlobal("fetch", async () => new Response("<html>Bad gateway</html>", { status: 502 }));
    const error = await api("/x").catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 502, code: "UNKNOWN_ERROR" });
    expect((error as ApiError).message).not.toContain("html");
  });

  it("reports an unreachable server as NETWORK_ERROR", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(api("/x")).rejects.toMatchObject({ status: 0, code: "NETWORK_ERROR" });
  });

  it("lets an aborted request stay an abort", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new DOMException("aborted", "AbortError");
    });
    await expect(api("/x")).rejects.toMatchObject({ name: "AbortError" });
  });
});
