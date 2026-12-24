import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { api, ApiError } from "../api/client";
import { resolveApiBase } from "../config";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const ID = "11111111-1111-4111-8111-111111111111";
const two = { ...messwalaMe, memberships: [{ messId: "m1", messName: "Annapurna", messStatus: "ACTIVE", role: "MESSWALA" }, { messId: "m2", messName: "Bhojan", messStatus: "ACTIVE", role: "MESSWALA" }] };
const student = { id: ID, name: "Ravi Kumar", phone: "+919876543210", status: "ACTIVE", whatsappConfirmed: false, whatsappConfirmedAt: null, enrolledAt: "2026-12-01T10:00:00Z", deactivatedAt: null, wrongNumberAt: null, replacesStudentId: null, replacedByStudentId: null };
const empty = { body: { items: [], total: 0, limit: 25, offset: 0 } };
const unauth = { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "x" } } };

describe("multi-mess: no screen of the previous mess survives a switch", () => {
  it("resets the open student profile when the mess changes", async () => {
    const { calls } = installFakeApi({
      "GET /auth/me": { body: two },
      "GET /messes/m1/students": { body: { items: [student], total: 1, limit: 25, offset: 0 } },
      [`GET /messes/m1/students/${ID}`]: { body: { ...student, history: [] } },
      [`GET /messes/m1/billing/accounts/${ID}`]: { status: 404, body: { error: { code: "NOT_FOUND", message: "x" } } },
      "GET /messes/m2/students": empty,
      "GET /messes/m2/today": { body: { mess: { id: "m2", name: "Bhojan" }, now: "", businessDate: "2026-12-17", timeZone: "Asia/Kolkata", date: "2026-12-17", plansInUse: false, meals: [], attention: [] } },
    });
    await renderRouter(tree, { initialUrl: "/students" });
    await fireEvent.press(await screen.findByLabelText("Open Ravi Kumar"));
    await waitFor(() => expect(screen).toHavePathname(`/students/${ID}`));
    await fireEvent.press(screen.getAllByText("More")[0]!);
    await fireEvent.press(await screen.findByLabelText("Switch to Bhojan"));
    await fireEvent.press(screen.getAllByText("Students")[0]!);
    await waitFor(() => expect(screen).toHavePathname("/students"));
    expect(screen.queryByText("Ravi Kumar")).toBeNull();
    expect(calls.filter((c) => c.key === `GET /messes/m2/students/${ID}`).length).toBe(0);
  });
});

describe("session expiry", () => {
  it("sends the user to login when a screen's request answers 401", async () => {
    let expired = false;
    installFakeApi({
      "GET /auth/me": () => (expired ? unauth : { body: messwalaMe }),
      "GET /messes/m1/today": () => {
        expired = true;
        return unauth;
      },
    });
    await renderRouter(tree, { initialUrl: "/today" });
    await waitFor(() => expect(screen).toHavePathname("/login"));
  });
});

describe("network handling", () => {
  it("gives up on a request that never answers", async () => {
    jest.useFakeTimers();
    globalThis.fetch = jest.fn((_u: unknown, init?: RequestInit) => new Promise((_res, rej) => init?.signal?.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))))) as unknown as typeof fetch;
    const result = api("/x").catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(31_000);
    const err = await result;
    jest.useRealTimers();
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 0, code: "TIMEOUT" });
  });

  it("still passes the caller's own abort through", async () => {
    const ctl = new AbortController();
    globalThis.fetch = jest.fn((_u: unknown, init?: RequestInit) => new Promise((_res, rej) => init?.signal?.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))))) as unknown as typeof fetch;
    const result = api("/x", { signal: ctl.signal }).catch((e: unknown) => e);
    ctl.abort();
    expect(await result).toMatchObject({ name: "AbortError" });
  });
});

describe("configuration", () => {
  it("requires https outside development", () => {
    expect(() => resolveApiBase("http://api.example.com/api/v1", undefined, false)).toThrow(/https/);
    expect(resolveApiBase("https://api.example.com/api/v1", undefined, false)).toBe("https://api.example.com/api/v1");
  });
  it("allows plain http in development only", () => {
    expect(resolveApiBase("http://192.168.1.5:4000/api/v1", undefined, true)).toBe("http://192.168.1.5:4000/api/v1");
  });
});
