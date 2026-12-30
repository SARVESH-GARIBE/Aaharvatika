import type { WhatsAppConnectionResponse } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fail, MESS_A, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const CONNECTION = `/messes/${MESS_A}/whatsapp/connection`;
const signup = { appId: "999999", configId: "888888", graphVersion: "v23.0" };
const connected = { status: "CONNECTED" as const, displayPhoneNumber: "+91 90000 00001", verifiedName: "Sharma Mess", connectedAt: "2026-12-20T10:00:00.000Z", problem: null };

function page(initial: WhatsAppConnectionResponse) {
  const api = signedIn();
  let current = initial;
  api.on("GET", CONNECTION, () => ok(current));
  api.on("GET", `/messes/${MESS_A}/whatsapp/messages`, ok({ deliveryEnabled: true, summary: { QUEUED: 0, SENDING: 0, SENT: 0, DELIVERED: 0, READ: 0, FAILED: 0, CANCELLED: 0 }, messages: [] }));
  api.on("GET", "/whatsapp/owner-link", ok({ linked: false, phoneMasked: null, linkedAt: null, lastUsedAt: null, deliveryEnabled: true }));
  return { api, set: (next: WhatsAppConnectionResponse) => (current = next) };
}
const card = async () => screen.findByRole("region", { name: "Connect your WhatsApp Business" });

/** A window other than ours, as Meta's popup would be: a message only counts if it comes from one. */
function otherWindow(): Window {
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  return frame.contentWindow as Window;
}
const FINISH = JSON.stringify({ type: "WA_EMBEDDED_SIGNUP", event: "FINISH", data: { waba_id: "1111111", phone_number_id: "5551111" } });

/** Stands in for Meta's SDK: the popup reports the account through a window message and returns a code. */
function fakeMeta(origin = "https://www.facebook.com", source: Window | null | "self" = otherWindow()) {
  const login = vi.fn((callback: (r: { authResponse: { code: string } }) => void) => {
    window.dispatchEvent(new MessageEvent("message", { origin, data: FINISH, ...(source === null ? {} : { source: source === "self" ? window : source }) }));
    callback({ authResponse: { code: "one-time-code" } });
  });
  window.FB = { init: vi.fn(), login };
  return login;
}

afterEach(() => {
  delete window.FB;
});

const CONNECT = "Connect WhatsApp Business";
const connection = connected;
/** Types the number the way a messwala would: country already +91, then ten digits. */
async function typeNumber(user: ReturnType<typeof renderApp>["user"], region: HTMLElement, value = "90000 00001") {
  await user.type(await within(region).findByLabelText("WhatsApp Business number"), value);
}

describe("connecting the mess's own WhatsApp Business number", () => {
  it("asks for the number first, defaults to India, and sends the typed number with Meta's code and ids; nothing technical is shown", async () => {
    const { api, set } = page({ signup, connection: null });
    api.on("POST", CONNECTION, () => {
      set({ signup, connection: connected });
      return ok({ signup, connection: connected }, 201);
    });
    const login = fakeMeta();
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    expect(((await within(region).findByLabelText("Country")) as HTMLSelectElement).value).toBe("+91");
    expect(await within(region).findByText(/Connect your own WhatsApp Business number/)).toBeTruthy();
    expect(within(region).getByText(/Facebook Page is\s+not required/)).toBeTruthy();
    expect(within(region).queryByLabelText(/token|waba|phone number id/i)).toBeNull();
    await typeNumber(user, region);
    await user.click(await within(region).findByRole("button", { name: CONNECT }));
    await waitFor(() => expect(api.callsTo("POST", CONNECTION)).toHaveLength(1));
    expect(api.callsTo("POST", CONNECTION)[0]?.body).toEqual({ code: "one-time-code", wabaId: "1111111", phoneNumberId: "5551111", phone: "+919000000001" });
    expect(login.mock.calls[0]).toContainEqual(expect.objectContaining({ config_id: "888888", response_type: "code" }));
    expect(await within(region).findByText("WhatsApp Connected")).toBeTruthy();
    expect(within(region).getByText("Sharma Mess")).toBeTruthy();
    expect(within(region).getByText("+91 90000 00001")).toBeTruthy();
    expect(region.textContent).not.toMatch(/1111111|5551111|one-time-code|token|webhook|API/i);
  });

  it("does not open Meta's window for an empty or invalid number, and explains", async () => {
    const { api } = page({ signup, connection: null });
    const login = fakeMeta();
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    await user.click(await within(region).findByRole("button", { name: CONNECT }));
    expect(await within(region).findByText("Enter your WhatsApp Business number.")).toBeTruthy();
    await typeNumber(user, region, "12345");
    await user.click(within(region).getByRole("button", { name: CONNECT }));
    expect(await within(region).findByText("Enter a valid 10-digit Indian mobile number.")).toBeTruthy();
    expect(login).not.toHaveBeenCalled();
    expect(api.callsTo("POST", CONNECTION)).toHaveLength(0);
  });

  it("accepts spaces and a leading 0, and another country code", async () => {
    const { api } = page({ signup, connection: null });
    api.on("POST", CONNECTION, fail(400, "WHATSAPP_NUMBER_MISMATCH"));
    fakeMeta();
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    await user.selectOptions(await within(region).findByLabelText("Country"), "+44");
    await typeNumber(user, region, "07911 123456");
    await user.click(within(region).getByRole("button", { name: CONNECT }));
    await waitFor(() => expect(api.callsTo("POST", CONNECTION)).toHaveLength(1));
    expect(api.callsTo("POST", CONNECTION)[0]?.body).toMatchObject({ phone: "+447911123456" });
  });

  it("shows a clear message when Meta returns a different number than the one typed, and lets the messwala retry", async () => {
    const { api } = page({ signup, connection: null });
    api.on("POST", CONNECTION, fail(400, "WHATSAPP_NUMBER_MISMATCH"));
    fakeMeta();
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    await typeNumber(user, region);
    await user.click(await within(region).findByRole("button", { name: CONNECT }));
    expect(await within(region).findByText(/not the number you entered/)).toBeTruthy();
    await user.click(within(region).getByRole("button", { name: CONNECT }));
    await waitFor(() => expect(api.callsTo("POST", CONNECTION)).toHaveLength(2));
  });

  it.each([
    ["WHATSAPP_NUMBER_IN_USE", /already connected to another mess/],
    ["META_ACCOUNT_REFUSED", /didn't give permission/],
    ["META_CODE_REJECTED", /took too long/],
    ["META_SUBSCRIBE_FAILED", /couldn't finish the connection/],
    ["META_UNAVAILABLE", /couldn't be reached/],
  ])("explains %s in plain words, with no ids or secrets", async (code, text) => {
    const { api } = page({ signup, connection: null });
    api.on("POST", CONNECTION, fail(409, code));
    fakeMeta();
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    await typeNumber(user, region);
    await user.click(await within(region).findByRole("button", { name: CONNECT }));
    expect(await within(region).findByText(text)).toBeTruthy();
    expect(region.textContent).not.toMatch(/1111111|5551111|one-time-code/);
  });

  it("handles the Meta window being closed: nothing is sent and the messwala can try again", async () => {
    const { api } = page({ signup, connection: null });
    window.FB = { init: vi.fn(), login: vi.fn((cb: (r: { authResponse: null }) => void) => cb({ authResponse: null })) };
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    await typeNumber(user, region);
    await user.click(await within(region).findByRole("button", { name: CONNECT }));
    expect(await within(region).findByText(/closed before you finished/)).toBeTruthy();
    expect(api.callsTo("POST", CONNECTION)).toHaveLength(0);
    expect(within(region).getByRole("button", { name: CONNECT }).hasAttribute("disabled")).toBe(false);
  });

  it("when Meta's window never opens, says what to do after a while and lets the messwala stop waiting", async () => {
    const { api } = page({ signup, connection: null });
    window.FB = { init: vi.fn(), login: vi.fn() }; // blocked pop-up: the SDK never calls back
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
      const region = await card();
      await typeNumber(user, region);
      await user.click(await within(region).findByRole("button", { name: CONNECT }));
      expect(await within(region).findByText(/Waiting for you in Meta's window/)).toBeTruthy();
      expect(within(region).queryByRole("button", { name: "Stop waiting" })).toBeNull();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await within(region).findByText(/Allow pop-ups for this site/)).toBeTruthy();
      await user.click(within(region).getByRole("button", { name: "Stop waiting" }));
      expect(await within(region).findByText(/You stopped waiting/)).toBeTruthy();
      expect(within(region).queryByText(/Waiting for you in Meta's window/)).toBeNull();
      expect(within(region).getByRole("button", { name: CONNECT }).hasAttribute("disabled")).toBe(false);
      expect(api.callsTo("POST", CONNECTION)).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says at once that the browser blocked Meta's window, instead of waiting", async () => {
    const { api } = page({ signup, connection: null });
    const realOpen = window.open;
    window.open = (() => null) as typeof window.open; // what a blocked pop-up returns
    window.FB = { init: vi.fn(), login: vi.fn(() => void window.open("https://www.facebook.com/", "_blank")) };
    try {
      const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
      const region = await card();
      await typeNumber(user, region);
      await user.click(await within(region).findByRole("button", { name: CONNECT }));
      expect(await within(region).findByText(/browser blocked Meta's window/)).toBeTruthy();
      expect(within(region).queryByText(/Waiting for you in Meta's window/)).toBeNull();
      expect(api.callsTo("POST", CONNECTION)).toHaveLength(0);
    } finally {
      window.open = realOpen;
    }
  });

  it("shows Meta's own reason when it rejects the sign-up", async () => {
    page({ signup, connection: null });
    const source = otherWindow();
    window.FB = {
      init: vi.fn(),
      login: vi.fn(() => {
        const data = JSON.stringify({ type: "WA_EMBEDDED_SIGNUP", event: "ERROR", data: { error_message: "Invalid configuration", error_id: "100" } });
        window.dispatchEvent(new MessageEvent("message", { origin: "https://www.facebook.com", data, source }));
      }),
    };
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    await typeNumber(user, region);
    await user.click(await within(region).findByRole("button", { name: CONNECT }));
    expect(await within(region).findByText(/Meta did not accept this sign-up.*100: Invalid configuration/)).toBeTruthy();
    expect(within(region).queryByText(/Waiting for you in Meta's window/)).toBeNull();
  });

  it("reports an SDK that throws when asked to open the window", async () => {
    page({ signup, connection: null });
    window.FB = { init: vi.fn(), login: vi.fn(() => { throw new Error("FB.login blew up"); }) };
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    await typeNumber(user, region);
    await user.click(await within(region).findByRole("button", { name: CONNECT }));
    expect(await within(region).findByText(/sign-up window could not be started.*FB.login blew up/)).toBeTruthy();
  });

  it("tells the messwala Meta's window did open when it did, while waiting", async () => {
    page({ signup, connection: null });
    const realOpen = window.open;
    window.open = (() => ({}) as Window) as typeof window.open;
    window.FB = { init: vi.fn(), login: vi.fn(() => void window.open("https://www.facebook.com/", "_blank")) };
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
      const region = await card();
      await typeNumber(user, region);
      await user.click(await within(region).findByRole("button", { name: CONNECT }));
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await within(region).findByText(/Meta's window opened\. Finish there/)).toBeTruthy();
    } finally {
      vi.useRealTimers();
      window.open = realOpen;
    }
  });

  it("asks for the PIN only when the number already has one", async () => {
    const { api } = page({ signup, connection: null });
    api.on("POST", CONNECTION, () => fail(502, "META_PIN_MISMATCH"));
    fakeMeta();
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    await typeNumber(user, region);
    await user.click(await within(region).findByRole("button", { name: CONNECT }));
    await user.type(await within(region).findByLabelText("Your number's 6-digit WhatsApp PIN"), "987654");
    await user.click(within(region).getByRole("button", { name: CONNECT }));
    await waitFor(() => expect(api.callsTo("POST", CONNECTION)).toHaveLength(2));
    expect(api.callsTo("POST", CONNECTION)[1]?.body).toMatchObject({ pin: "987654", phone: "+919000000001" });
  });

  it("ignores a message that does not come from facebook.com", async () => {
    const { api } = page({ signup, connection: null });
    fakeMeta("https://facebook.com.evil.example");
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    await typeNumber(user, region);
    await user.click(await within(region).findByRole("button", { name: CONNECT }));
    expect(api.callsTo("POST", CONNECTION)).toHaveLength(0);
  });

  it.each([
    ["no source window", null],
    ["our own page as the source", "self" as const],
  ])("ignores a message from a good origin with %s", async (_name, source) => {
    const { api } = page({ signup, connection: null });
    fakeMeta("https://www.facebook.com", source);
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    await typeNumber(user, region);
    await user.click(await within(region).findByRole("button", { name: CONNECT }));
    expect(api.callsTo("POST", CONNECTION)).toHaveLength(0);
  });

  it("accepts a message from Meta's window, and ignores a later one from a different window", async () => {
    const { api } = page({ signup, connection: null });
    api.on("POST", CONNECTION, ok({ signup, connection }, 201));
    const popup = otherWindow();
    const intruder = otherWindow();
    window.FB = {
      init: vi.fn(),
      login: vi.fn((callback: (r: { authResponse: { code: string } }) => void) => {
        window.dispatchEvent(new MessageEvent("message", { origin: "https://www.facebook.com", source: popup, data: FINISH }));
        // Another frame on facebook.com tries to change which account is used.
        window.dispatchEvent(new MessageEvent("message", { origin: "https://web.facebook.com", source: intruder, data: JSON.stringify({ type: "WA_EMBEDDED_SIGNUP", event: "FINISH", data: { waba_id: "9999999", phone_number_id: "7777777" } }) }));
        callback({ authResponse: { code: "one-time-code" } });
      }),
    };
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    await typeNumber(user, region);
    await user.click(await within(region).findByRole("button", { name: CONNECT }));
    await waitFor(() => expect(api.callsTo("POST", CONNECTION)).toHaveLength(1));
    expect(api.callsTo("POST", CONNECTION)[0]?.body).toMatchObject({ wabaId: "1111111", phoneNumberId: "5551111" });
  });

  it("shows the connected state with a working test button, and changes the number only after confirmation", async () => {
    const { api } = page({ signup, connection: connected });
    api.on("POST", `${CONNECTION}/check`, ok({ signup, connection: connected }));
    api.on("POST", CONNECTION, ok({ signup, connection: connected }, 201));
    const login = fakeMeta();
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    expect(await within(region).findByText("WhatsApp Connected")).toBeTruthy();
    expect(within(region).getByText("20 Dec 2026")).toBeTruthy();
    expect(within(region).queryByLabelText("WhatsApp Business number")).toBeNull();
    await user.click(within(region).getByRole("button", { name: "Test connection" }));
    expect(await within(region).findByText("Your WhatsApp Business number is working.")).toBeTruthy();
    await user.click(within(region).getByRole("button", { name: "Change number" }));
    expect(login).not.toHaveBeenCalled();
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Continue" }));
    await typeNumber(user, region);
    await user.click(await within(region).findByRole("button", { name: CONNECT }));
    await waitFor(() => expect(api.callsTo("POST", CONNECTION)).toHaveLength(1));
  });

  it("a failed test says the number needs reconnecting", async () => {
    const { api } = page({ signup, connection: connected });
    api.on("POST", `${CONNECTION}/check`, ok({ signup, connection: { ...connected, status: "NEEDS_RECONNECT", problem: "TOKEN_REFUSED" } }));
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    await user.click(await within(region).findByRole("button", { name: "Test connection" }));
    expect(await within(region).findByText(/no longer accepts the permission/)).toBeTruthy();
  });

  it("shows reconnect needed and disconnects only after confirmation", async () => {
    const { api, set } = page({ signup, connection: { ...connected, status: "NEEDS_RECONNECT", problem: "TOKEN_EXPIRED" } });
    api.on("POST", `${CONNECTION}/disconnect`, () => {
      set({ signup, connection: null });
      return ok({ signup, connection: null });
    });
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    expect(await within(region).findByText("Reconnect needed")).toBeTruthy();
    expect(within(region).getByText(/permission you gave Aaharvatika has expired/)).toBeTruthy();
    expect(within(region).getByRole("button", { name: "Reconnect WhatsApp Business" })).toBeTruthy();
    await user.click(within(region).getByRole("button", { name: "Disconnect" }));
    expect(api.callsTo("POST", `${CONNECTION}/disconnect`)).toHaveLength(0);
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Disconnect" }));
    expect(await within(region).findByText("Not connected")).toBeTruthy();
  });

  it("says so honestly when the server has no sign-up configured, with no dead button", async () => {
    page({ signup: null, connection: null });
    renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    expect(await within(region).findByText(/Not set up on this server yet/)).toBeTruthy();
    expect(within(region).queryByRole("button", { name: CONNECT })).toBeNull();
    expect(within(region).queryByLabelText("WhatsApp Business number")).toBeNull();
  });
});
