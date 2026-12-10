import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { membership, MESS_A, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const T1 = "AbCdEfGhIjKlMnOpQrStUv";
const T2 = "ZyXwVuTsRqPoNmLkJiHgFe";

describe("the student menu link page", () => {
  it("turns the link on, shows it to copy, replaces it after confirming, and turns it off", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/menu-share`, ok({ enabled: false, token: null }));
    api.on("POST", `/messes/${MESS_A}/menu-share`, ok({ enabled: true, token: T1 }));
    api.on("DELETE", `/messes/${MESS_A}/menu-share`, ok({ enabled: false, token: null }));
    const { user } = renderApp(`/m/${MESS_A}/menus/share`);
    await user.click(await screen.findByRole("button", { name: "Turn on the link" }));
    const link = (await screen.findByLabelText("Link")) as HTMLInputElement;
    expect(link.value).toBe(`${window.location.origin}/menu/${T1}`);
    expect(link.value).not.toContain(MESS_A);

    api.on("POST", `/messes/${MESS_A}/menu-share`, ok({ enabled: true, token: T2 }));
    await user.click(screen.getByRole("button", { name: "Replace link…" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("stops working at once");
    await user.click(within(dialog).getByRole("button", { name: "Replace link" }));
    await waitFor(() => expect((screen.getByLabelText("Link") as HTMLInputElement).value).toContain(T2));

    await user.click(screen.getByRole("button", { name: "Turn off…" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Turn off" }));
    expect(await screen.findByRole("button", { name: "Turn on the link" })).toBeTruthy();
    expect(api.callsTo("POST", `/messes/${MESS_A}/menu-share`)).toHaveLength(2);
    expect(api.callsTo("DELETE", `/messes/${MESS_A}/menu-share`)).toHaveLength(1);
  });

  it("kitchen staff cannot open it, and nothing is requested", async () => {
    const api = signedIn([membership({ role: "KITCHEN_STAFF" })]);
    renderApp(`/m/${MESS_A}/menus/share`);
    await waitFor(() => expect(api.callsTo("GET", "/auth/me").length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(api.callsTo("GET", `/messes/${MESS_A}/menu-share`)).toHaveLength(0);
  });
});
