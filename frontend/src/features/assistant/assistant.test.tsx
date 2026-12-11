import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { membership, MESS_A, MESS_K, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const URL = `/messes/${MESS_A}/assistant`;
afterEach(() => vi.unstubAllGlobals());

describe("assistant widget", () => {
  it("is hidden when the assistant is disabled", async () => {
    const api = signedIn();
    renderApp(`/m/${MESS_A}/today`);
    await vi.waitFor(() => expect(api.callsTo("GET", URL)).toHaveLength(1));
    expect(screen.queryByRole("button", { name: "Open assistant" })).toBeNull();
  });

  it("sends the conversation and shows the reply", async () => {
    const api = signedIn();
    api.on("GET", URL, ok({ enabled: true }));
    api.on("POST", URL, ok({ reply: "Open Menus, then Publish." }));
    const { user } = renderApp(`/m/${MESS_A}/today`);
    await user.click(await screen.findByRole("button", { name: "Open assistant" }));
    await user.type(screen.getByRole("textbox", { name: "Message" }), "How do I publish?");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Open Menus, then Publish.")).toBeTruthy();
    expect(api.callsTo("POST", URL)[0]?.body).toEqual({ messages: [{ role: "user", text: "How do I publish?" }] });
  });

  it("uses the kitchen path for kitchen staff (no mess id sent)", async () => {
    const api = signedIn([membership({ messId: MESS_K, role: "KITCHEN_STAFF" })]);
    api.on("GET", "/kitchen/assistant", ok({ enabled: true }));
    renderApp("/kitchen");
    expect(await screen.findByRole("button", { name: "Open assistant" })).toBeTruthy();
    expect(api.calls.some((c) => c.path.includes("/messes/") && c.path.endsWith("/assistant"))).toBe(false);
  });
});
