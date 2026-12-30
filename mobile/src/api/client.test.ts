import { api, ApiError, buildUrl } from "./client";
import { installFakeApi } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

describe("buildUrl", () => {
  it("drops undefined query values", () => {
    expect(buildUrl("http://b", "/x", { a: 1, b: undefined, c: "y" })).toBe("http://b/x?a=1&c=y");
  });
});

describe("api", () => {
  it("sends a change with nothing to say as JSON, which the server requires", async () => {
    const { calls } = installFakeApi({ "POST /trips/t1/start": { body: {} } });
    await api("/trips/t1/start", { method: "POST" });
    expect(calls[0]!.init.body).toBe("{}");
    expect((calls[0]!.init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
  });
  it("sends cookies and JSON, returns the body", async () => {
    const { fake } = installFakeApi({ "POST /x": { body: { ok: true } } });
    await expect(api("/x", { method: "POST", body: { a: 1 }, headers: { "Idempotency-Key": "k" } })).resolves.toEqual({ ok: true });
    const init = fake.mock.calls[0]![1] as RequestInit;
    expect(init.credentials).toBe("include");
    expect(init.headers).toMatchObject({ "Content-Type": "application/json", "Idempotency-Key": "k" });
  });
  it("handles 204", async () => {
    installFakeApi({ "POST /x": { status: 204 } });
    await expect(api("/x", { method: "POST", body: {} })).resolves.toBeUndefined();
  });
  it("turns error bodies into ApiError", async () => {
    installFakeApi({ "GET /x": { status: 403, body: { error: { code: "FORBIDDEN", message: "no", requestId: "r1" } } } });
    await expect(api("/x")).rejects.toMatchObject({ status: 403, code: "FORBIDDEN", requestId: "r1" });
  });
  it("maps a failed fetch to NETWORK_ERROR", async () => {
    globalThis.fetch = jest.fn().mockRejectedValue(new TypeError("Network request failed")) as unknown as typeof fetch;
    const err = await api("/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 0, code: "NETWORK_ERROR" });
  });
});
