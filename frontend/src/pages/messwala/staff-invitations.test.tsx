import type { MemberResponse } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, membership, MESS_A, MESS_K, mockApi, ok, signedIn } from "../../test/fake-api";
import { currentUrl, renderApp } from "../../test/render";

const TOKEN = "A".repeat(43);
const BASE = `/messes/${MESS_A}/staff-invitations`;
const boss: MemberResponse = { id: "m1", name: "Asha", email: "asha@example.com", phone: null, role: "MESSWALA", createdAt: "2026-12-01T00:00:00.000Z", deactivatedAt: null, wrongNumberAt: null, replacesMemberId: null };
const waiting = { id: "i1", name: "Sunita Rao", phoneMasked: "•••••••78", status: "PENDING", createdAt: "2026-12-21T05:00:00.000Z", expiresAt: "2026-12-28T05:00:00.000Z" };

describe("inviting kitchen staff", () => {
  it("makes a one-time link, shows it once, and lists the waiting invitation", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/members`, ok([boss]));
    api.on("GET", BASE, ok({ items: [] }));
    api.on("POST", BASE, ok({ id: "i1", token: TOKEN, expiresAt: "2026-12-28T05:00:00.000Z" }, 201));
    const { user } = renderApp(`/m/${MESS_A}/staff`);

    await user.click(await screen.findByRole("button", { name: "Invite Kitchen Staff" }));
    const form = await screen.findByRole("dialog");
    await user.click(within(form).getByRole("button", { name: "Create invitation" }));
    expect(await within(form).findByText("Name is required")).toBeTruthy();
    expect(api.callsTo("POST", BASE)).toHaveLength(0);

    await user.type(within(form).getByLabelText("Name"), "Sunita Rao");
    await user.type(within(form).getByLabelText("WhatsApp number"), "98123 45678");
    api.on("GET", BASE, ok({ items: [waiting] }));
    await user.click(within(form).getByRole("button", { name: "Create invitation" }));

    const shown = (await screen.findByLabelText("Invitation link")) as HTMLInputElement;
    expect(shown.value).toBe(`${window.location.origin}/join-staff/${TOKEN}`);
    expect(api.callsTo("POST", BASE)[0]!.body).toEqual({ name: "Sunita Rao", phone: "+919812345678" });
    const whatsapp = screen.getByRole("link", { name: "Send on WhatsApp" }).getAttribute("href") ?? "";
    expect(whatsapp.startsWith("https://wa.me/919812345678?text=")).toBe(true);

    await user.click(screen.getByRole("button", { name: "Done" }));
    const list = await screen.findByRole("list", { name: "Pending invitations" });
    expect(within(list).getByText("Sunita Rao")).toBeTruthy();
    expect(within(list).getByText("Waiting")).toBeTruthy();
    // Only a masked phone, and never the link, is shown again.
    expect(document.body.textContent).not.toContain("9812345678");
    expect(document.body.textContent).not.toContain(TOKEN);
  });

  it("cancels a waiting invitation after confirming", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/members`, ok([boss]));
    api.on("GET", BASE, ok({ items: [waiting] }));
    api.on("POST", `${BASE}/i1/revoke`, ok({}, 204));
    const { user } = renderApp(`/m/${MESS_A}/staff`);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    api.on("GET", BASE, ok({ items: [] }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel invitation" }));
    await waitFor(() => expect(api.callsTo("POST", `${BASE}/i1/revoke`)).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole("list", { name: "Pending invitations" })).toBeNull());
  });

  it("kitchen staff never see the Staff page or ask for invitations", async () => {
    const api = signedIn([membership({ role: "KITCHEN_STAFF" })]);
    renderApp(`/m/${MESS_A}/staff`);
    await waitFor(() => expect(api.callsTo("GET", "/auth/me").length).toBeGreaterThan(0));
    expect(screen.queryByRole("button", { name: "Invite Kitchen Staff" })).toBeNull();
    expect(api.callsTo("GET", BASE)).toHaveLength(0);
    expect(api.callsTo("POST", BASE)).toHaveLength(0);
  });
});

describe("the invitation page", () => {
  const info = { messName: "Annapurna Mess", inviteeName: "Sunita Rao", expiresAt: "2026-12-28T05:00:00.000Z" };

  it("someone not signed in is sent to sign in or sign up, and told they come back", async () => {
    const api = mockApi([{ method: "GET", path: "/auth/me", respond: () => fail(401, "UNAUTHENTICATED") }]);
    api.on("GET", `/public/staff-invitations/${TOKEN}`, ok(info));
    renderApp(`/join-staff/${TOKEN}`);
    expect(await screen.findByText(/has invited you to join as/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Hi Sunita Rao" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Sign in to join" }).getAttribute("href")).toBe("/login");
    expect(screen.getByRole("link", { name: "Create an account" }).getAttribute("href")).toBe("/signup");
    expect(api.callsTo("POST", `/staff-invitations/${TOKEN}/accept`)).toHaveLength(0);
  });

  it("a signed-in person accepts and lands on Kitchen Today", async () => {
    const api = signedIn();
    api.on("GET", `/public/staff-invitations/${TOKEN}`, ok(info));
    api.on("POST", `/staff-invitations/${TOKEN}/accept`, () => {
      // From now on the account is kitchen staff of the mess.
      api.on("GET", "/auth/me", ok({ user: { id: "u1", email: "asha@example.com", name: "Asha" }, memberships: [membership({ messId: MESS_K, messName: "Annapurna Mess", role: "KITCHEN_STAFF" })] }));
      return ok({ messId: MESS_K, messName: "Annapurna Mess", role: "KITCHEN_STAFF" });
    });
    api.on("GET", "/kitchen/attendance", ok({ date: "2026-12-21", today: null, month: { month: "2026-12", present: 0, absent: 0, onLeave: 0, records: [] } }));
    api.on("GET", "/whatsapp/owner-link", ok({ linked: false, phoneMasked: null, linkedAt: null, lastUsedAt: null, deliveryEnabled: true }));
    const { user } = renderApp(`/join-staff/${TOKEN}`);
    await user.click(await screen.findByRole("button", { name: "Join Annapurna Mess" }));
    await waitFor(() => expect(currentUrl()).toContain("/kitchen/today"));
    expect(api.callsTo("POST", `/staff-invitations/${TOKEN}/accept`)[0]!.body).toEqual({});
    expect(await screen.findByRole("button", { name: "Create link code" })).toBeTruthy();
  });

  it("says why an account cannot join, and stays on the page", async () => {
    const api = signedIn();
    api.on("GET", `/public/staff-invitations/${TOKEN}`, ok(info));
    api.on("POST", `/staff-invitations/${TOKEN}/accept`, fail(409, "KITCHEN_MEMBERSHIP_EXISTS"));
    const { user } = renderApp(`/join-staff/${TOKEN}`);
    await user.click(await screen.findByRole("button", { name: "Join Annapurna Mess" }));
    expect(await screen.findByText(/already works in another kitchen/)).toBeTruthy();
    expect(currentUrl()).toContain("/join-staff/");
  });

  it.each([
    [404, "This invitation is not valid"],
    [409, "This invitation has already been used"],
    [410, "This invitation has expired"],
  ])("a link that answers %s explains itself and offers no way to join", async (status, title) => {
    const api = signedIn();
    api.on("GET", `/public/staff-invitations/${TOKEN}`, fail(status, "X"));
    renderApp(`/join-staff/${TOKEN}`);
    expect(await screen.findByText(title)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Join/ })).toBeNull();
    expect(api.callsTo("POST", `/staff-invitations/${TOKEN}/accept`)).toHaveLength(0);
  });
});
