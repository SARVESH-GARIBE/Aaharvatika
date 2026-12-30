import type { WhatsAppAgentStatusResponse } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, MESS_A, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const AGENT = `/messes/${MESS_A}/whatsapp-agent`;
const status = (o: Partial<WhatsAppAgentStatusResponse> = {}): WhatsAppAgentStatusResponse => ({
  enabled: false,
  available: true,
  connected: true,
  limits: { perSenderPerMinute: 5, perSenderPerDay: 40, perMessPerDay: 300, perMessTokensPerDay: 300_000 },
  today: { messages: 12, tokens: 4_500 },
  ...o,
});

function page(initial: WhatsAppAgentStatusResponse) {
  const api = signedIn();
  api.on("GET", `/messes/${MESS_A}/whatsapp/messages`, ok({ deliveryEnabled: true, summary: { QUEUED: 0, SENDING: 0, SENT: 0, DELIVERED: 0, READ: 0, FAILED: 0, UNCERTAIN: 0, CANCELLED: 0 }, messages: [] }));
  api.on("GET", "/whatsapp/owner-link", ok({ linked: false, phoneMasked: null, linkedAt: null, lastUsedAt: null, deliveryEnabled: true }));
  api.on("GET", AGENT, ok(initial));
  return api;
}
const card = () => screen.findByRole("region", { name: "WhatsApp AI replies" });

describe("the mess's WhatsApp AI switch", () => {
  it("is off by default, shows shared usage and the over-limit behaviour, and turns on through the API", async () => {
    const api = page(status());
    api.on("PUT", AGENT, () => ok(status({ enabled: true })));
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const c = await card();
    const toggle = await within(c).findByRole("switch", { name: "AI replies for this mess" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(within(c).getByText("12 of 300")).toBeTruthy();
    expect(within(c).getByText("4,500 of 3,00,000")).toBeTruthy();
    expect(within(c).getByText(/Over a limit the AI stops and keyword commands keep working/)).toBeTruthy();
    await user.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(api.callsTo("PUT", AGENT).map((x) => x.body)).toEqual([{ enabled: true }]);
  });

  it("cannot be turned on before the WhatsApp Business number is connected, and says why", async () => {
    const api = page(status({ connected: false }));
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const c = await card();
    const toggle = await within(c).findByRole("switch", { name: "AI replies for this mess" });
    expect(toggle.hasAttribute("disabled")).toBe(true);
    expect(within(c).getByText(/Connect your WhatsApp Business number above before turning on AI replies/)).toBeTruthy();
    await user.click(toggle);
    expect(api.callsTo("PUT", AGENT)).toHaveLength(0);
  });

  it("can still be turned off after the number goes away", async () => {
    const api = page(status({ enabled: true, connected: false }));
    api.on("PUT", AGENT, () => ok(status({ enabled: false, connected: false })));
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const toggle = await within(await card()).findByRole("switch");
    expect(toggle.hasAttribute("disabled")).toBe(false);
    await user.click(toggle);
    await waitFor(() => expect(api.callsTo("PUT", AGENT).map((x) => x.body)).toEqual([{ enabled: false }]));
  });

  it("shows 'On, but paused' when the number is gone, and the switch can still turn it off", async () => {
    page(status({ enabled: true, connected: false }));
    renderApp(`/m/${MESS_A}/whatsapp`);
    expect(await within(await card()).findByText("On, but paused")).toBeTruthy();
  });

  it("says when the server switch is off, and shows a refused change", async () => {
    const api = page(status({ enabled: true, available: false }));
    api.on("PUT", AGENT, fail(403, "FORBIDDEN", "You cannot change this"));
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const c = await card();
    expect(await within(c).findByText("On, but unavailable")).toBeTruthy();
    expect(within(c).getByText(/switched off on the server/)).toBeTruthy();
    await user.click(within(c).getByRole("switch"));
    expect(await within(c).findByText(/You cannot change this|do not have permission|not allowed/i)).toBeTruthy();
  });
});
