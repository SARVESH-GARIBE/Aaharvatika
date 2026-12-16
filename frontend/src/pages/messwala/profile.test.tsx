import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MESS_A, me, membership, mockApi, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const page = `/m/${MESS_A}/profile`;
const details = { name: "Asha", email: "asha@example.com", phone: null, createdAt: "2026-01-01T00:00:00.000Z" };
const mess = { id: MESS_A, name: "Annapurna Mess", status: "ACTIVE", timeZone: "Asia/Kolkata", city: "Pune", createdAt: "2026-01-01T00:00:00.000Z" };

function setup() {
  const api = signedIn();
  api.on("GET", "/auth/profile", ok(details));
  api.on("GET", `/messes/${MESS_A}`, ok(mess));
  return api;
}

describe("Profile & Settings", () => {
  it("shows the saved details and saves a new name, after validating it", async () => {
    const api = setup();
    api.on("PATCH", "/auth/profile", ok({ ...details, name: "Asha Rao" }));
    const { user } = renderApp(page);
    const name = await screen.findByLabelText("Name");
    expect((name as HTMLInputElement).value).toBe("Asha");
    expect(await screen.findByText("Annapurna Mess", { selector: "dd" })).toBeTruthy();

    await user.clear(name);
    await user.click(screen.getByRole("button", { name: "Save name" }));
    expect(screen.getByText("Name is required")).toBeTruthy();
    expect(api.callsTo("PATCH", "/auth/profile")).toHaveLength(0);
    await user.type(name, "Asha Rao");
    await user.click(screen.getByRole("button", { name: "Save name" }));
    await waitFor(() => expect(api.callsTo("PATCH", "/auth/profile")[0]?.body).toEqual({ name: "Asha Rao" }));
    expect(await screen.findByText("Your name was saved.")).toBeTruthy();
  });

  it("shows the profile header and marks what cannot be edited", async () => {
    setup();
    renderApp(page);
    await screen.findByLabelText("Name");
    expect(screen.getByText("Messwala", { selector: "main span" })).toBeTruthy();
    expect(screen.getAllByText("Read only").length).toBe(2);
  });

  it("changes the password only when the two new entries match", async () => {
    const api = setup();
    api.on("POST", "/auth/password", { status: 204 } as never);
    const { user } = renderApp(page);
    const security = within(await screen.findByRole("region", { name: "Security" }));
    await user.type(security.getByLabelText("Current password"), "old password here");
    await user.type(security.getByLabelText("New password"), "new password here");
    await user.type(security.getByLabelText("Repeat new password"), "something else!");
    await user.click(security.getByRole("button", { name: "Change password" }));
    expect(security.getByText("The two new passwords do not match")).toBeTruthy();
    expect(api.callsTo("POST", "/auth/password")).toHaveLength(0);
  });

  it("is reachable from the account block, and is read-only for the demo account", async () => {
    const api = mockApi([{ method: "GET", path: "/auth/me", respond: () => ok({ ...me([membership()]), demo: true }) }]);
    api.on("GET", "/auth/profile", ok(details));
    api.on("GET", `/messes/${MESS_A}`, ok(mess));
    renderApp(page);
    expect(await screen.findByText("DEMO · read-only")).toBeTruthy();
    expect(((await screen.findByLabelText("Name")) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Change password" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("link", { name: /^Profile & Settings for / }).getAttribute("href")).toBe(page);
  });
});
