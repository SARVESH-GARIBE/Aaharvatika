import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ATTEMPT_MS, cancelEmbeddedSignup, runEmbeddedSignup, SignupError } from "./embedded-signup";

const config = { appId: "123456", configId: "654321", graphVersion: "v23.0" };
type LoginCallback = (response: { authResponse?: { code?: string } | null }) => void;

function fakeSdk() {
  const calls: LoginCallback[] = [];
  return { calls, sdk: { init: vi.fn(), login: (cb: LoginCallback) => void calls.push(cb) } };
}

/** A window message as Meta's popup sends it. */
function fromMeta(data: unknown, source: object = {}, origin = "https://www.facebook.com") {
  const event = new Event("message");
  Object.assign(event, { origin, source, data: JSON.stringify(data) });
  window.dispatchEvent(event);
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cancelEmbeddedSignup();
  vi.useRealTimers();
});

describe("runEmbeddedSignup", () => {
  it("stops waiting when Meta's window never opens and never calls back", async () => {
    const { sdk } = fakeSdk();
    const result = runEmbeddedSignup(sdk, config);
    const outcome = result.then(() => "resolved", (error: unknown) => error);
    await vi.advanceTimersByTimeAsync(ATTEMPT_MS - 1);
    let settled = false;
    void outcome.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false); // a slow but real sign-up is not cut short
    await vi.advanceTimersByTimeAsync(1);
    const error = await outcome;
    expect(error).toBeInstanceOf(SignupError);
    expect((error as Error).message).toMatch(/pop-ups/i);
  });

  it("ends when the messwala stops waiting", async () => {
    const { sdk } = fakeSdk();
    const result = runEmbeddedSignup(sdk, config);
    cancelEmbeddedSignup();
    await expect(result).rejects.toBeInstanceOf(SignupError);
  });

  it("rejects when Meta calls back without a code (window closed)", async () => {
    const { sdk, calls } = fakeSdk();
    const result = runEmbeddedSignup(sdk, config);
    calls[0]!({ authResponse: null });
    await expect(result).rejects.toThrow(/closed/);
  });

  it("rejects, rather than throwing, when the SDK fails to open the window", async () => {
    const sdk = { init: vi.fn(), login: () => { throw new Error("blocked"); } };
    await expect(runEmbeddedSignup(sdk, config)).rejects.toThrow("blocked");
  });

  it("resolves with the code and the account Meta reports", async () => {
    const { sdk, calls } = fakeSdk();
    const result = runEmbeddedSignup(sdk, config);
    const popup = {};
    fromMeta({ type: "WA_EMBEDDED_SIGNUP", event: "FINISH", data: { waba_id: "111", phone_number_id: "222" } }, popup);
    calls[0]!({ authResponse: { code: "the-code" } });
    await expect(result).resolves.toEqual({ code: "the-code", wabaId: "111", phoneNumberId: "222" });
  });

  it("ignores messages that do not come from Facebook", async () => {
    const { sdk, calls } = fakeSdk();
    const result = runEmbeddedSignup(sdk, config);
    fromMeta({ type: "WA_EMBEDDED_SIGNUP", event: "FINISH", data: { waba_id: "111" } }, {}, "https://evil.example");
    calls[0]!({ authResponse: { code: "the-code" } });
    const outcome = result.then(() => "resolved", () => "rejected");
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(outcome).resolves.toBe("rejected"); // no account ever arrived: the second-half timer fires
  });

  it("does not let an old attempt's timer affect the next one", async () => {
    const first = fakeSdk();
    const a = runEmbeddedSignup(first.sdk, config);
    const second = fakeSdk();
    const b = runEmbeddedSignup(second.sdk, config);
    await expect(a).rejects.toBeInstanceOf(SignupError);
    second.calls[0]!({ authResponse: null });
    await expect(b).rejects.toBeInstanceOf(SignupError);
  });
});
