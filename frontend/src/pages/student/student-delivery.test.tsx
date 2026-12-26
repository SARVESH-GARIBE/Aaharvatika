import type { StudentDeliveryResponse, StudentSessionResponse } from "@aaharvatika/shared";
import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, mockApi, ok } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const ME: StudentSessionResponse = { memberships: [{ membershipId: "m1", messId: "a1", messName: "Annapurna Mess", displayName: "Ravi K" }] };
const TWO: StudentSessionResponse = { memberships: [...ME.memberships, { membershipId: "m2", messId: "b1", messName: "Bhojan Mess", displayName: "Ravi Kumar" }] };
const DELIVERY = "/student/messes/a1/delivery";

const delivery = (over: Partial<NonNullable<StudentDeliveryResponse["delivery"]>> = {}): StudentDeliveryResponse => ({
  delivery: {
    stopId: "stop-1",
    messName: "Annapurna Mess",
    studentFirstName: "Ravi",
    serviceDate: "2026-12-26",
    status: "ON_THE_WAY",
    stopsAhead: 1,
    partnerLocation: { latitude: 18.52, longitude: 73.85, ageSeconds: 45 },
    destination: { latitude: 18.53, longitude: 73.86 },
    eta: { minutes: 12, approximate: true, method: "ROAD" },
    etaUnavailableReason: null,
    canConfirm: false,
    confirmedAt: null,
    ...over,
  },
});

function signedIn(me: StudentSessionResponse = ME) {
  const api = mockApi();
  api.on("GET", "/student/me", () => ok(me));
  return api;
}

describe("the signed-in student's delivery", () => {
  it("shows the status, an estimate, deliveries ahead, a map and when the position was last updated", async () => {
    const api = signedIn();
    api.on("GET", DELIVERY, ok(delivery()));
    renderApp("/student");
    expect(await screen.findByText("Your food is on the way")).toBeTruthy();
    expect(screen.getByText("About 12 min")).toBeTruthy();
    expect(screen.getByText(/estimate/)).toBeTruthy();
    expect(screen.getByText("1 delivery before yours.")).toBeTruthy();
    expect(screen.getByText("Location updated 45 seconds ago.")).toBeTruthy();
    expect(screen.getByRole("img", { name: "You and the delivery partner" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Yes, received" })).toBeNull();
  });

  it("says why there is no estimate instead of inventing one", async () => {
    const api = signedIn();
    api.on("GET", DELIVERY, ok(delivery({ eta: null, etaUnavailableReason: "STALE_LOCATION", partnerLocation: null })));
    renderApp("/student");
    expect(await screen.findByText(/not updated recently/)).toBeTruthy();
    expect(screen.queryByText(/About \d+ min/)).toBeNull();
    expect(screen.getByText("The partner's live location is not available right now.")).toBeTruthy();
  });

  it("says when nothing is planned", async () => {
    const api = signedIn();
    api.on("GET", DELIVERY, ok({ delivery: null }));
    renderApp("/student");
    expect(await screen.findByText("No delivery is planned for you right now.")).toBeTruthy();
  });

  it("confirms receipt for the stop the server named, then shows it as done", async () => {
    let done = false;
    const api = signedIn();
    api.on("GET", DELIVERY, () => ok(done ? delivery({ status: "CONFIRMED", canConfirm: false, confirmedAt: "2026-12-26T06:30:00.000Z", partnerLocation: null, eta: null }) : delivery({ status: "DELIVERED", canConfirm: true, partnerLocation: null, eta: null })));
    api.on("POST", `${DELIVERY}/stop-1/received`, () => {
      done = true;
      return ok({ confirmed: true, alreadyConfirmed: false, confirmedAt: "2026-12-26T06:30:00.000Z" });
    });
    const { user } = renderApp("/student");
    await user.click(await screen.findByRole("button", { name: "Yes, received" }));
    await waitFor(() => expect(api.calls.some((c) => c.method === "POST" && c.path === `${DELIVERY}/stop-1/received`)).toBe(true));
    expect(await screen.findByText("Thank you, you have received it")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Yes, received" })).toBeNull();
  });

  it("shows the server's reason when receipt is refused", async () => {
    const api = signedIn();
    api.on("GET", DELIVERY, ok(delivery({ status: "DELIVERED", canConfirm: true, partnerLocation: null, eta: null })));
    api.on("POST", `${DELIVERY}/stop-1/received`, () => fail(409, "DELIVERY_STATE", undefined));
    const { user } = renderApp("/student");
    await user.click(await screen.findByRole("button", { name: "Yes, received" }));
    expect(await screen.findByText(/has not been marked as delivered yet/)).toBeTruthy();
  });

  it("reports a failed load with a retry, not an empty page", async () => {
    let up = false;
    const api = signedIn();
    api.on("GET", DELIVERY, () => (up ? ok(delivery({ status: "NOT_STARTED", partnerLocation: null, eta: null })) : fail(500, "INTERNAL")));
    const { user } = renderApp("/student");
    expect(await screen.findByText("Your delivery could not be loaded")).toBeTruthy();
    up = true;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Your delivery is planned")).toBeTruthy();
  });

  it("asks for a mess first when the student has two, and only then loads that mess's delivery", async () => {
    const api = signedIn(TWO);
    api.on("GET", DELIVERY, ok(delivery()));
    renderApp("/student");
    await screen.findByText("Choose your mess");
    expect(api.calls.some((c) => c.path.includes("/delivery"))).toBe(false);
  });
});
