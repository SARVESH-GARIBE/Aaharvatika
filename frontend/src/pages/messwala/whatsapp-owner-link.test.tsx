import type { WhatsAppOwnerLinkStatusResponse } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, MESS_A, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const LINK = "/whatsapp/owner-link";
const MESSAGES = `/messes/${MESS_A}/whatsapp/messages`;
const empty = { deliveryEnabled: true, summary: { QUEUED: 0, SENDING: 0, SENT: 0, DELIVERED: 0, READ: 0, FAILED: 0, CANCELLED: 0 }, messages: [] };
const status = (o: Partial<WhatsAppOwnerLinkStatusResponse> = {}): WhatsAppOwnerLinkStatusResponse => ({
  linked: false,
  phoneMasked: null,
  linkedAt: null,
  lastUsedAt: null,
  deliveryEnabled: true,
  ...o,
});

function page(initial: WhatsAppOwnerLinkStatusResponse) {
  const api = signedIn();
  api.on("GET", MESSAGES, ok(empty));
  let current = initial;
  api.on("GET", LINK, () => ok(current));
  return { api, set: (s: WhatsAppOwnerLinkStatusResponse) => (current = s) };
}

describe("the messwala's own WhatsApp assistant card", () => {
  it("creates a one-time link code, shows it once, and never shows a full number", async () => {
    const { api, set } = page(status());
    api.on("POST", `${LINK}/code`, () => {
      set(status());
      return ok({ code: "ABCD-EFGH", expiresAt: "2026-12-10T10:15:00.000Z", instruction: "LINK ABCD-EFGH" }, 201);
    });
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const card = await screen.findByRole("region", { name: "Your WhatsApp assistant" });
    expect(await within(card).findByText("Not linked")).toBeTruthy();
    expect(within(card).getByText(/nothing changes until you reply YES/)).toBeTruthy();
    await user.click(within(card).getByRole("button", { name: "Create link code" }));
    expect((await within(card).findByLabelText("Link message")).textContent).toBe("LINK ABCD-EFGH");
    expect(within(card).getByText(/shown only once/)).toBeTruthy();
    expect(api.callsTo("POST", `${LINK}/code`)).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/9876500101/);
  });

  it("shows the masked number once linked, and unlinks after a confirmation", async () => {
    const { api, set } = page(status({ linked: true, phoneMasked: "+91•••••••101", linkedAt: "2026-12-10T09:00:00.000Z", lastUsedAt: "2026-12-10T09:30:00.000Z" }));
    api.on("POST", `${LINK}/unlink`, () => {
      set(status());
      return ok(status());
    });
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const card = await screen.findByRole("region", { name: "Your WhatsApp assistant" });
    expect(await within(card).findByText("Linked")).toBeTruthy();
    expect(within(card).getByText("+91•••••••101")).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Link a different number" })).toBeTruthy();

    await user.click(within(card).getByRole("button", { name: "Unlink this number" }));
    expect(api.callsTo("POST", `${LINK}/unlink`)).toHaveLength(0); // nothing until confirmed
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Unlink" }));
    await waitFor(() => expect(api.callsTo("POST", `${LINK}/unlink`)).toHaveLength(1));
    expect(await within(card).findByText("Not linked")).toBeTruthy();
  });

  it("says so when the server refuses the code (too many, or not allowed)", async () => {
    const { api } = page(status());
    api.on("POST", `${LINK}/code`, () => fail(429, "TOO_MANY_REQUESTS"));
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const card = await screen.findByRole("region", { name: "Your WhatsApp assistant" });
    await user.click(await within(card).findByRole("button", { name: "Create link code" }));
    expect(await within(card).findByText(/server says TOO_MANY_REQUESTS|too many|try again/i)).toBeTruthy();
    expect(within(card).queryByLabelText("Link message")).toBeNull();
  });

  it("says the assistant is paused when a linked phone has no connected business number", async () => {
    page(status({ linked: true, phoneMasked: "+91 ••••• ••001", linkedAt: "2026-12-20T05:00:00Z", deliveryEnabled: false }));
    renderApp(`/m/${MESS_A}/whatsapp`);
    const card = await screen.findByRole("region", { name: "Your WhatsApp assistant" });
    expect(await within(card).findByText("Your assistant is paused")).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Link a different number" }).hasAttribute("disabled")).toBe(true);
  });

  it("is locked, with the reason, until the mess's WhatsApp Business number is connected", async () => {
    const { api } = page(status({ deliveryEnabled: false }));
    renderApp(`/m/${MESS_A}/whatsapp`);
    const card = await screen.findByRole("region", { name: "Your WhatsApp assistant" });
    expect(await within(card).findByText("Connect your WhatsApp Business number first")).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Create link code" }).hasAttribute("disabled")).toBe(true);
    expect(api.callsTo("POST", "/whatsapp/owner-link/code")).toHaveLength(0);
  });
});
