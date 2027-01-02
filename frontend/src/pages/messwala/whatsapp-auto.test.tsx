import type { AutoMessagesResponse } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MESS_A, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const AUTO = `/messes/${MESS_A}/whatsapp/auto-messages`;
const off = { dailyMenu: false, closures: false, menuChanges: false, feeReminders: false };
const response = (o: Partial<AutoMessagesResponse["settings"]> = {}): AutoMessagesResponse => ({ settings: { ...off, ...o }, students: 10, reachable: 4 });

describe("automatic WhatsApp messages", () => {
  it("are off until switched on one at a time, and say how many students can be reached", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/whatsapp/messages`, ok({ deliveryEnabled: true, summary: { QUEUED: 0, SENDING: 0, SENT: 0, DELIVERED: 0, READ: 0, FAILED: 0, UNCERTAIN: 0, CANCELLED: 0 }, messages: [] }));
    api.on("GET", AUTO, ok(response()));
    api.on("PUT", AUTO, () => ok(response({ dailyMenu: true })));
    const { user } = renderApp(`/m/${MESS_A}/whatsapp`);
    const card = await screen.findByRole("region", { name: "Automatic messages" });
    const toggle = await within(card).findByRole("switch", { name: "Daily menu" });
    expect(within(card).getAllByRole("switch").map((s) => s.getAttribute("aria-checked"))).toEqual(["false", "false", "false", "false"]);
    expect(card.textContent).toContain("4 of 10 students can be reached now");
    expect(card.textContent).toContain("the other 6 are skipped");
    await user.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(api.callsTo("PUT", AUTO).map((c) => c.body)).toEqual([{ ...off, dailyMenu: true }]);
  });
});
