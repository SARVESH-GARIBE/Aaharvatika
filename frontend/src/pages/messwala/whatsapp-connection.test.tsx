import type { WhatsAppConnectionResponse } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fail, MESS_A, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const CONNECTION = `/messes/${MESS_A}/whatsapp/connection`;
const signup = { appId: "999999", configId: "888888", graphVersion: "v23.0" };
const connected = { status: "CONNECTED" as const, displayPhoneNumber: "+91 90000 00001", problem: null };

function page(initial: WhatsAppConnectionResponse) {
  const api = signedIn();
  let current = initial;
  api.on("GET", CONNECTION, () => ok(current));
  api.on("GET", `/messes/${MESS_A}/whatsapp/messages`, ok({ deliveryEnabled: true, summary: { QUEUED: 0, SENDING: 0, SENT: 0, DELIVERED: 0, READ: 0, FAILED: 0, CANCELLED: 0 }, messages: [] }));
  api.on("GET", "/whatsapp/owner-link", ok({ linked: false, phoneMasked: null, linkedAt: null, lastUsedAt: null, deliveryEnabled: true }));
  return { api, set: (next: WhatsAppConnectionResponse) => (current = next) };
}
const card = async () => screen.findByRole("region", { name: "Your mess's WhatsApp number" });

/** Stands in for Meta's SDK: the popup reports the account through a window message and returns a code. */
function fakeMeta(origin = "https://www.facebook.com") {
  const login = vi.fn((callback: (r: { authResponse: { code: string } }) => void) => {
    window.dispatchEvent(new MessageEvent("message", { origin, data: JSON.stringify({ type: "WA_EMBEDDED_SIGNUP", event: "FINISH", data: { waba_id: "1111111", phone_number_id: "5551111" } }) }));
    callback({ authResponse: { code: "one-time-code" } });
  });
  window.FB = { init: vi.fn(), login };
  return login;
}

afterEach(() => {
  delete window.FB;
});

describe("connecting the mess's own WhatsApp number", () => {
  it("connects with one tap: only the code and ids go to the server, and nothing technical is shown", async () => {
    const { api, set } = page({ signup, connection: null });
    api.on("POST", CONNECTION, () => {
      set({ signup, connection: connected });
      return ok({ signup, connection: connected }, 201);
    });
    const login = fakeMeta();
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    const go = await within(region).findByRole("button", { name: "Connect WhatsApp" });
    expect(within(region).queryByRole("textbox")).toBeNull();
    await user.click(go);
    await waitFor(() => expect(api.callsTo("POST", CONNECTION)).toHaveLength(1));
    expect(api.callsTo("POST", CONNECTION)[0]?.body).toEqual({ code: "one-time-code", wabaId: "1111111", phoneNumberId: "5551111" });
    expect(login.mock.calls[0]).toContainEqual(expect.objectContaining({ config_id: "888888", response_type: "code" }));
    expect(await within(region).findByText("+91 90000 00001")).toBeTruthy();
    expect(region.textContent).not.toMatch(/1111111|5551111|token|webhook|API/i);
  });

  it("asks for the PIN only when the number already has one", async () => {
    const { api } = page({ signup, connection: null });
    api.on("POST", CONNECTION, () => fail(502, "META_PIN_MISMATCH"));
    fakeMeta();
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    await user.click(await within(region).findByRole("button", { name: "Connect WhatsApp" }));
    await user.type(await within(region).findByLabelText("Your number's 6-digit WhatsApp PIN"), "987654");
    await user.click(within(region).getByRole("button", { name: "Connect WhatsApp" }));
    await waitFor(() => expect(api.callsTo("POST", CONNECTION)).toHaveLength(2));
    expect(api.callsTo("POST", CONNECTION)[1]?.body).toMatchObject({ pin: "987654" });
  });

  it("ignores a message that does not come from facebook.com", async () => {
    const { api } = page({ signup, connection: null });
    fakeMeta("https://facebook.com.evil.example");
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    await user.click(await within(region).findByRole("button", { name: "Connect WhatsApp" }));
    expect(api.callsTo("POST", CONNECTION)).toHaveLength(0);
  });

  it("changes the number only after confirmation", async () => {
    const { api } = page({ signup, connection: connected });
    api.on("POST", CONNECTION, ok({ signup, connection: connected }, 201));
    const login = fakeMeta();
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    await user.click(await within(region).findByRole("button", { name: "Change number" }));
    expect(login).not.toHaveBeenCalled();
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(api.callsTo("POST", CONNECTION)).toHaveLength(1));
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
    expect(within(region).getByRole("button", { name: "Reconnect" })).toBeTruthy();
    await user.click(within(region).getByRole("button", { name: "Disconnect" }));
    expect(api.callsTo("POST", `${CONNECTION}/disconnect`)).toHaveLength(0);
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Disconnect" }));
    expect(await within(region).findByText("Not connected")).toBeTruthy();
  });

  it("says so when the server has no sign-up configured", async () => {
    page({ signup: null, connection: null });
    renderApp(`/m/${MESS_A}/whatsapp`);
    const region = await card();
    expect(await within(region).findByText(/isn't available yet/)).toBeTruthy();
    expect(within(region).queryByRole("button", { name: "Connect WhatsApp" })).toBeNull();
  });
});
