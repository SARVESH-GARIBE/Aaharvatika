import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { membership, MESS_A, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const TRIPS = `/messes/${MESS_A}/delivery/my/trips`;
const T = "0190aaaa-0000-7000-8000-0000000000f1";
const trip = (status: "PLANNED" | "ACTIVE") => ({
  id: T,
  serviceDate: "2027-01-02",
  status,
  startedAt: status === "ACTIVE" ? new Date(Date.now() - 60_000).toISOString() : null,
  endedAt: null,
  stops: [{ id: "s1", studentName: "Ravi Kumar", sequence: 1, status: "ASSIGNED", address: "12 MG Road", latitude: null, longitude: null, instructions: null }],
});

describe("the delivery partner's website", () => {
  it("opens from the home address, starts a trip and sends the browser's position", async () => {
    const position = { coords: { latitude: 18.52, longitude: 73.85, accuracy: 10, speed: null, heading: null }, timestamp: Date.now() };
    const geolocation = { watchPosition: vi.fn((ok: (p: unknown) => void) => (ok(position), 1)), getCurrentPosition: vi.fn(), clearWatch: vi.fn() };
    Object.defineProperty(navigator, "geolocation", { configurable: true, value: geolocation });
    const api = signedIn([membership({ role: "DELIVERY_PARTNER" })]);
    api.on("GET", TRIPS, ok({ items: [trip("PLANNED")] }));
    api.on("POST", `${TRIPS}/${T}/start`, () => {
      api.on("GET", TRIPS, ok({ items: [trip("ACTIVE")] }));
      return ok(trip("ACTIVE"));
    });
    api.on("POST", `${TRIPS}/${T}/locations`, ok({ accepted: 1, duplicates: 0 }));
    const { user } = renderApp("/");
    const list = await screen.findByRole("list", { name: "Your trips" });
    expect(geolocation.watchPosition).not.toHaveBeenCalled();
    await user.click(within(list).getByRole("button"));
    await user.click(screen.getByRole("button", { name: "Start trip" }));
    await waitFor(() => expect(api.callsTo("POST", `${TRIPS}/${T}/locations`)).toHaveLength(1));
    expect(api.callsTo("POST", `${TRIPS}/${T}/locations`)[0]!.body).toMatchObject({ points: [{ latitude: 18.52, longitude: 73.85 }] });
    expect(screen.getByRole("button", { name: "Mark Ravi Kumar delivered" })).toBeTruthy();
  });
});
