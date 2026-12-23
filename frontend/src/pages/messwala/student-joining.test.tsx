import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MESS_A, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const TOKEN = "AbCdEfGhIjKlMnOpQrStUv";

describe("the student joining page", () => {
  it("creates the QR code, then approves a confirmed student and reports the welcome", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/join-link`, ok({ enabled: false, token: null, expiresAt: null, whatsappNumber: "+91 90000 00000" }));
    api.on("POST", `/messes/${MESS_A}/join-link`, ok({ enabled: true, token: TOKEN, expiresAt: "2027-12-20T00:00:00.000Z", whatsappNumber: "+91 90000 00000" }));
    api.on("GET", `/messes/${MESS_A}/join-requests`, ok({ items: [{ id: "r1", name: "Neha Patil", phone: "+919812345678", verifiedAt: "2026-12-20T10:00:00.000Z", expiresAt: "2026-12-27T10:00:00.000Z" }], unverified: 1 }));
    api.on("POST", `/messes/${MESS_A}/join-requests/r1/approve`, ok({ studentId: "s1", welcome: "TEMPLATE_REQUIRED" }));
    const { user } = renderApp(`/m/${MESS_A}/join`);

    await user.click(await screen.findByRole("button", { name: "Create the QR code" }));
    expect(await screen.findByRole("img", { name: /QR code to join/ })).toBeTruthy();
    const link = screen.getByLabelText("Joining link") as HTMLInputElement;
    expect(link.value).toBe(`${window.location.origin}/join/${TOKEN}`);

    await user.click(await screen.findByRole("button", { name: "Approve" }));
    expect(await screen.findByText(/approved template/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Reject…" }));
    expect(within(await screen.findByRole("dialog")).getByRole("button", { name: "Reject request" })).toBeTruthy();
  });
});

describe("the public join page", () => {
  it("names the mess, checks the number, and hands over the WhatsApp message", async () => {
    const api = signedIn();
    api.on("GET", `/public/join/${TOKEN}`, ok({ messName: "Annapurna Mess", city: "Pune", whatsappReady: true }));
    api.on("POST", `/public/join/${TOKEN}`, ok({ message: "VERIFY ABCD-EFGH", whatsappUrl: "https://wa.me/919000000000?text=VERIFY%20ABCD-EFGH", whatsappNumber: "+91 90000 00000", expiresAt: "2026-12-20T10:30:00.000Z" }));
    const { user } = renderApp(`/join/${TOKEN}`);

    await user.type(await screen.findByLabelText("Your name"), "Neha");
    await user.type(screen.getByLabelText("WhatsApp number"), "123");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText(/Enter a 10-digit/)).toBeTruthy();

    await user.clear(screen.getByLabelText("WhatsApp number"));
    await user.type(screen.getByLabelText("WhatsApp number"), "98123 45678");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getByRole("link", { name: "Open WhatsApp" }).getAttribute("href")).toContain("wa.me/919000000000"));
    expect(screen.getByText("VERIFY ABCD-EFGH")).toBeTruthy();
    expect(screen.getByText(/not a member until/)).toBeTruthy();
  });
});
