import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, MESS_A, MESS_K, membership, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const TOKEN = "AbCdEfGhIjKlMnOpQrStUv";
const NEXT = "ZyXwVuTsRqPoNmLkJiHgFe";
const view = (token: string | null) => ({ qr: token ? { id: "q", token, createdAt: "2026-12-07T00:00:00Z", url: `https://app.example.test/k/${token}`, matrix: null } : null });

describe("Kitchen QR page (messwala)", () => {
  it("creates the QR, shows its address, replaces it and turns it off", async () => {
    const api = signedIn();
    let token: string | null = null;
    api.on("GET", `/messes/${MESS_A}/kitchen-qr`, () => ok(view(token)));
    api.on("POST", `/messes/${MESS_A}/kitchen-qr`, () => ((token = token ? NEXT : TOKEN), ok(view(token))));
    api.on("DELETE", `/messes/${MESS_A}/kitchen-qr`, () => ((token = null), ok(view(null))));
    const { user } = renderApp(`/m/${MESS_A}/kitchen-qr`);

    await user.click(await screen.findByRole("button", { name: "Create Kitchen QR" }));
    expect(await screen.findByText(`https://app.example.test/k/${TOKEN}`)).toBeTruthy();
    expect(screen.getByRole("img", { name: /Kitchen QR code of Annapurna Mess/ })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Replace QR…" }));
    await user.click(await screen.findByRole("button", { name: "Replace QR" }));
    expect(await screen.findByText(`https://app.example.test/k/${NEXT}`)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Turn off…" }));
    await user.click(await screen.findByRole("button", { name: "Turn off" }));
    expect(await screen.findByRole("button", { name: "Create Kitchen QR" })).toBeTruthy();
    expect(api.callsTo("DELETE", `/messes/${MESS_A}/kitchen-qr`)).toHaveLength(1);
  });

  it("is not for kitchen staff: they only see it on their own page, read only", async () => {
    const api = signedIn([membership({ messId: MESS_K, messName: "Kitchen Mess", role: "KITCHEN_STAFF" })]);
    api.on("GET", "/kitchen/kitchen-qr", ok({ messName: "Annapurna Mess", ...view(TOKEN) }));
    renderApp("/kitchen/qr");
    expect(await screen.findByText(`https://app.example.test/k/${TOKEN}`)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Replace|Turn off|Create/ })).toBeNull();
  });

  it("shows a server refusal", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/kitchen-qr`, fail(500, "INTERNAL"));
    renderApp(`/m/${MESS_A}/kitchen-qr`);
    await waitFor(() => expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy());
  });
});
