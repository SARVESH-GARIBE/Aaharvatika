import type { PublicAddressView, PublicTrackingView } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, mockApi, ok } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const TOKEN = "T".repeat(43);
const TRACK = `/public/delivery/track/${TOKEN}`;
const ADDRESS = `/public/delivery/address/${TOKEN}`;
const signedOut = () => mockApi([{ method: "GET", path: "/auth/me", respond: () => fail(401, "UNAUTHENTICATED") }]);

const view = (o: Partial<PublicTrackingView> = {}): PublicTrackingView => ({
  messName: "Annapurna Mess",
  studentFirstName: "Ravi",
  serviceDate: "2026-12-23",
  status: "ON_THE_WAY",
  stopsAhead: 1,
  partnerLocation: { latitude: 18.52, longitude: 73.85, ageSeconds: 20 },
  destination: { latitude: 18.53, longitude: 73.86 },
  eta: { minutes: 12, approximate: true },
  etaUnavailableReason: null,
  canConfirm: false,
  confirmedAt: null,
  expiresAt: "2026-12-24T05:00:00.000Z",
  ...o,
});

describe("the student's tracking page", () => {
  it("shows the status, an approximate time, deliveries ahead and a map, with no sign-in", async () => {
    const api = signedOut();
    api.on("GET", TRACK, ok(view()));
    renderApp(`/track/${TOKEN}`);
    expect(await screen.findByText("Your food is on the way")).toBeTruthy();
    expect(screen.getByText("Hi Ravi")).toBeTruthy();
    expect(screen.getByText("Annapurna Mess")).toBeTruthy();
    expect(screen.getByText("About 12 min")).toBeTruthy();
    expect(screen.getByText(/estimate/)).toBeTruthy();
    expect(screen.getByText("1 delivery before yours.")).toBeTruthy();
    expect(screen.getByRole("img", { name: "You and the delivery partner" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Yes, received" })).toBeNull();
  });

  it("draws the road to this student's own address when the server has one, and says the time is by road", async () => {
    const api = signedOut();
    const road = { coordinates: [[73.85, 18.52], [73.855, 18.525], [73.86, 18.53]], distanceM: 2400 };
    api.on("GET", TRACK, ok({ ...view({ eta: { minutes: 9, approximate: true, method: "ROAD" } }), route: road }));
    renderApp(`/track/${TOKEN}`);
    expect(await screen.findByText("About 9 min")).toBeTruthy();
    expect(screen.getByText(/estimate by road/)).toBeTruthy();
    expect(document.querySelector('polyline[aria-label="Road route"]')).not.toBeNull();
    expect(screen.getByText(/road route and positions are drawn to scale/)).toBeTruthy();
  });

  it("draws no road line when the server sent none", async () => {
    const api = signedOut();
    api.on("GET", TRACK, ok({ ...view(), route: null }));
    renderApp(`/track/${TOKEN}`);
    await screen.findByText("About 12 min");
    expect(document.querySelector('polyline[aria-label="Road route"]')).toBeNull();
  });

  it("says why there is no time instead of guessing, and draws no map without the partner's position", async () => {
    const api = signedOut();
    api.on("GET", TRACK, ok(view({ eta: null, etaUnavailableReason: "STALE_LOCATION", partnerLocation: null })));
    renderApp(`/track/${TOKEN}`);
    expect(await screen.findByText(/not updated recently/)).toBeTruthy();
    expect(screen.queryByText(/About/)).toBeNull();
    expect(screen.queryByRole("img", { name: /delivery partner/ })).toBeNull();
    expect(screen.getByText(/live location is not available/)).toBeTruthy();
  });

  it("confirms receipt once the food is delivered, then shows thanks", async () => {
    const api = signedOut();
    api.on("GET", TRACK, ok(view({ status: "DELIVERED", canConfirm: true, eta: null, etaUnavailableReason: "NOT_ON_THE_WAY", partnerLocation: null, stopsAhead: null })));
    api.on("POST", `${TRACK}/confirm`, ok({ confirmed: true, alreadyConfirmed: false, confirmedAt: "2026-12-23T06:00:00.000Z" }));
    const { user } = renderApp(`/track/${TOKEN}`);
    expect(await screen.findByText("Your food has been delivered")).toBeTruthy();
    api.on("GET", TRACK, ok(view({ status: "CONFIRMED", canConfirm: false, confirmedAt: "2026-12-23T06:00:00.000Z", eta: null, etaUnavailableReason: "NOT_ON_THE_WAY", partnerLocation: null, stopsAhead: null })));
    await user.click(screen.getByRole("button", { name: "Yes, received" }));
    expect(await screen.findByText("Thank you, you have received it")).toBeTruthy();
    expect(api.callsTo("POST", `${TRACK}/confirm`)).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Yes, received" })).toBeNull();
  });

  it.each([
    [404, "NOT_FOUND", "This link is not valid"],
    [410, "LINK_EXPIRED", "This link has expired"],
    [429, "TOO_MANY_REQUESTS", "Too many tries"],
  ])("handles a %s link without a crash or a sign-in redirect", async (status, code, title) => {
    const api = signedOut();
    api.on("GET", TRACK, fail(status, code));
    renderApp(`/track/${TOKEN}`);
    expect(await screen.findByText(title)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Yes, received" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("offers a retry on a passing failure", async () => {
    const api = signedOut();
    api.on("GET", TRACK, fail(500, "INTERNAL"));
    renderApp(`/track/${TOKEN}`, { realRetries: false });
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("never shows phone numbers, other students, partner identity or delay notes", async () => {
    const api = signedOut();
    api.on("GET", TRACK, ok(view()));
    renderApp(`/track/${TOKEN}`);
    await screen.findByText("Your food is on the way");
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/\+91|\d{10}/);
    expect(text).not.toMatch(/partner name|vehicle|unreachable|\+91/i);
  });
});

const address = (o: Partial<PublicAddressView> = {}): PublicAddressView => ({
  messName: "Annapurna Mess",
  studentFirstName: "Ravi",
  saved: false,
  address: { preference: "MESS_PICKUP", line1: null, area: null, landmark: null, city: null, pinCode: null, latitude: null, longitude: null, instructions: null },
  expiresAt: "2026-12-25T05:00:00.000Z",
  ...o,
});

describe("the student's address page", () => {
  it("checks the address before sending, then saves it and shows what the server kept", async () => {
    const api = signedOut();
    api.on("GET", ADDRESS, ok(address()));
    const { user } = renderApp(`/delivery-address/${TOKEN}`);
    await user.click(await screen.findByRole("radio", { name: /Deliver to my address/ }));
    await user.click(screen.getByRole("button", { name: "Save address" }));
    expect(await screen.findByText("Address line, room or flat is required for home delivery")).toBeTruthy();
    expect(api.callsTo("PUT", ADDRESS)).toHaveLength(0);

    await user.type(screen.getByLabelText("Room, flat or address line"), "B-12 Sai Residency");
    await user.type(screen.getByLabelText("Area"), "Kothrud");
    await user.type(screen.getByLabelText("City"), "Pune");
    await user.type(screen.getByLabelText("PIN code"), "411038");
    api.on("PUT", ADDRESS, (call) => ok(address({ saved: true, address: { ...(call.body as PublicAddressView["address"]) } })));
    await user.click(screen.getByRole("button", { name: "Save address" }));
    await waitFor(() => expect(api.callsTo("PUT", ADDRESS)).toHaveLength(1));
    expect(api.callsTo("PUT", ADDRESS)[0]!.body).toMatchObject({ preference: "HOME_DELIVERY", line1: "B-12 Sai Residency", area: "Kothrud", city: "Pune", pinCode: "411038", latitude: null, longitude: null });
    expect(await screen.findByText("Saved.")).toBeTruthy();
  });

  it("asks for the device location only when the button is tapped", async () => {
    const api = signedOut();
    api.on("GET", ADDRESS, ok(address({ saved: true, address: { preference: "HOME_DELIVERY", line1: "B-12", area: "Kothrud", landmark: null, city: "Pune", pinCode: "411038", latitude: null, longitude: null, instructions: null } })));
    const calls: number[] = [];
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: { getCurrentPosition: (ok2: (p: unknown) => void) => (calls.push(1), ok2({ coords: { latitude: 18.5204, longitude: 73.8567 } })) },
    });
    const { user } = renderApp(`/delivery-address/${TOKEN}`);
    await screen.findByLabelText("Room, flat or address line");
    expect(calls).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Use my current location" }));
    expect(await screen.findByText(/Pinned at 18.520400, 73.856700/)).toBeTruthy();
    expect(calls).toHaveLength(1);
  });

  it("handles revoked or expired links gracefully", async () => {
    const api = signedOut();
    api.on("GET", ADDRESS, fail(410, "LINK_EXPIRED"));
    renderApp(`/delivery-address/${TOKEN}`);
    expect(await screen.findByText("This link has expired")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save address" })).toBeNull();
  });

  it("a tracking page never offers address editing (separate links)", async () => {
    const api = signedOut();
    api.on("GET", TRACK, ok(view()));
    renderApp(`/track/${TOKEN}`);
    await screen.findByText("Your food is on the way");
    expect(within(document.body).queryByRole("button", { name: "Save address" })).toBeNull();
    expect(api.callsTo("GET", ADDRESS)).toHaveLength(0);
  });
});
