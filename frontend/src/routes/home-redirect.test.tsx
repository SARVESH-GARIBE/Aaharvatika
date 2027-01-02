import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, membership, MESS_A, ok, signedIn } from "../test/fake-api";
import { currentUrl, renderApp } from "../test/render";

const STUDENT = { memberships: [{ membershipId: "m1", messId: MESS_A, messName: "Annapurna Mess", displayName: "Ravi" }] };

describe("the root address follows the role the SERVER reports", () => {
  it("a student session (no staff role, a student membership on the server) goes to /student", async () => {
    const api = signedIn([]);
    api.on("GET", "/student/me", () => ok(STUDENT));
    renderApp("/");
    expect(await screen.findByText("Welcome to Annapurna Mess")).toBeTruthy();
    expect(currentUrl()).toBe("/student");
  });

  it("a messwala goes to their mess, even if the account also has a student membership", async () => {
    const api = signedIn([membership()]);
    api.on("GET", "/student/me", () => ok(STUDENT));
    renderApp("/");
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/students`));
    expect(api.callsTo("GET", "/student/me")).toHaveLength(0);
  });

  it("a legacy PENDING mess opens like an active one (there is no approval step)", async () => {
    signedIn([membership({ messStatus: "PENDING" })]);
    renderApp("/");
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/students`));
  });

  it("kitchen staff go to the kitchen", async () => {
    const api = signedIn([membership({ role: "KITCHEN_STAFF" })]);
    api.on("GET", "/kitchen/published-menus", fail(500, "INTERNAL_ERROR"));
    renderApp("/");
    await waitFor(() => expect(currentUrl()).toBe("/kitchen/menu"));
    expect(api.callsTo("GET", "/student/me")).toHaveLength(0);
  });

  it("a delivery partner goes to their own trips, not to student or mess screens", async () => {
    const api = signedIn([membership({ role: "DELIVERY_PARTNER" })]);
    api.on("GET", `/messes/${MESS_A}/delivery/my/trips`, ok({ items: [] }));
    renderApp("/");
    expect(await screen.findByText("No trips yet")).toBeTruthy();
    expect(currentUrl()).toBe("/deliveries");
    expect(api.callsTo("GET", "/student/me")).toHaveLength(0);
  });

  it("an account with no role anywhere is offered to create a mess, not sent to /student", async () => {
    const api = signedIn([]);
    api.on("GET", "/student/me", () => ok({ memberships: [] }));
    renderApp("/");
    expect(await screen.findByText("No mess yet")).toBeTruthy();
    expect(currentUrl()).toBe("/");
  });

  it("nobody signed in goes to the staff sign-in page", async () => {
    const api = signedIn([]);
    api.on("GET", "/auth/me", () => fail(401, "UNAUTHENTICATED"));
    renderApp("/");
    await waitFor(() => expect(currentUrl()).toBe("/login"));
  });
});
