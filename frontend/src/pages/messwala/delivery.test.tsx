import type { DelayView, DeliveryPartnerView, TripSummary, TripView } from "@aaharvatika/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mapLog, resetMapFake } from "../../test/maplibre-fake";
import { fail, membership, MESS_A, ok, signedIn, student } from "../../test/fake-api";
import { renderApp } from "../../test/render";

// jsdom has no WebGL: the street map stand-in "cannot start" here, so these tests see the simple map (the live map has its own tests).
vi.mock("maplibre-gl", () => import("../../test/maplibre-fake").then((m) => m.maplibreFake));
vi.mock("maplibre-gl/dist/maplibre-gl.css", () => ({}));

const D = `/messes/${MESS_A}/delivery`;
const TRIP = "0190dddd-1111-7000-8000-000000000001";
const STOP1 = "0190dddd-2222-7000-8000-000000000001";
const STOP2 = "0190dddd-2222-7000-8000-000000000002";
const PARTNER = "0190dddd-3333-7000-8000-000000000001";
const RAVI = "0190dddd-4444-7000-8000-000000000001";
const TOKEN = "L".repeat(43);

const summary = (o: Partial<TripSummary> = {}): TripSummary => ({ id: TRIP, partnerMemberId: PARTNER, partnerName: "Sunil", mealTypeId: null, serviceDate: "2026-12-23", status: "ACTIVE", startedAt: "2026-12-23T05:00:00.000Z", endedAt: null, completionReason: null, lastLocation: { latitude: 18.52, longitude: 73.85, accuracyM: 10, at: "2026-12-23T05:10:00.000Z", ageSeconds: 5, stale: false }, stopCount: 2, confirmedCount: 0, ...o });
const trip = (o: Partial<TripView> = {}): TripView => {
  const { stopCount: _a, confirmedCount: _b, ...base } = summary();
  return {
    ...base,
    stops: [
      { id: STOP1, studentId: RAVI, studentName: "Ravi Kumar", sequence: 1, status: "DELIVERED", address: "B-12, Kothrud, Pune", latitude: 18.53, longitude: 73.86, instructions: "Call at the gate", deliveredAt: "2026-12-23T05:20:00.000Z", confirmedAt: null, confirmedBy: null },
      { id: STOP2, studentId: "x2", studentName: "Priya Nair", sequence: 2, status: "ASSIGNED", address: "C-4, Aundh, Pune", latitude: null, longitude: null, instructions: null, deliveredAt: null, confirmedAt: null, confirmedBy: null },
    ],
    ...o,
  };
};
const partner: DeliveryPartnerView = { memberId: PARTNER, name: "Sunil", email: "sunil@example.com", active: true };
const delay: DelayView = { id: "d1", tripId: TRIP, stopId: null, reason: "TRAFFIC", note: "Bridge closed", reportedBy: "Sunil", createdAt: "2026-12-23T05:30:00.000Z" };

const ROUTE = { from: "POSITION", position: { latitude: 18.52, longitude: 73.85, ageSeconds: 5 }, route: { coordinates: [[73.85, 18.52], [73.855, 18.525]], distanceM: 3200, durationS: 600 }, stops: [{ stopId: STOP2, sequence: 2, etaMinutes: 14, legDistanceM: 3200 }], truncated: false };

function setup(role: "MESSWALA" | "KITCHEN_STAFF" = "MESSWALA") {
  const api = signedIn([membership({ role })]);
  api.on("GET", `${D}/trips`, ok({ items: [summary(), summary({ id: "t2", status: "COMPLETED", partnerName: "Anil", confirmedCount: 2, serviceDate: "2026-12-22" })] }));
  api.on("GET", `${D}/partners`, ok({ items: [partner] }));
  api.on("GET", new RegExp(`^${D}/trips/[^/]+/delays$`), ok({ items: [delay] }));
  api.on("GET", `${D}/trips/${TRIP}`, ok(trip()));
  api.on("GET", `${D}/trips/${TRIP}/route`, ok(ROUTE));
  return api;
}

describe("the Delivery page", () => {
  it("lists live and other trips, delays and partners", async () => {
    setup();
    renderApp(`/m/${MESS_A}/delivery`);
    const live = await screen.findByRole("region", { name: "On the road now" });
    expect(within(within(live).getByRole("list", { name: "Trips" })).getByText("Sunil")).toBeTruthy();
    expect(within(live).getByText("Location live")).toBeTruthy();
    expect(within(live).getByText("0 of 2 received")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Other trips" })).getByText("Anil")).toBeTruthy();
    expect((await screen.findAllByText("Bridge closed")).length).toBeGreaterThan(0);
    expect(within(screen.getByRole("list", { name: "Delivery partners" })).getByText("sunil@example.com")).toBeTruthy();
    // No live-update stream in this browser: said plainly, not hidden.
    expect(screen.getByText(/re-reads every 30 seconds/)).toBeTruthy();
  });

  it("puts every partner who is out on one map, and says when a position is old", async () => {
    const api = setup();
    const at = { latitude: 18.51, longitude: 73.84, accuracyM: 10, at: "2026-12-23T04:00:00.000Z", ageSeconds: 4000, stale: true };
    api.on("GET", `${D}/trips`, ok({ items: [summary(), summary({ id: "t3", partnerName: "Meena", lastLocation: at })] }));
    renderApp(`/m/${MESS_A}/delivery`);
    const map = await screen.findByRole("img", { name: "Delivery partners on the road" });
    expect(within(map).getByText("Sunil")).toBeTruthy();
    expect(within(map).getByText("Meena (last seen)")).toBeTruthy();
  });

  it("shows an empty state", async () => {
    const api = setup();
    api.on("GET", `${D}/trips`, ok({ items: [] }));
    renderApp(`/m/${MESS_A}/delivery`);
    expect(await screen.findByText("No delivery trips yet")).toBeTruthy();
  });

  it("shows an error with a retry", async () => {
    const failing = setup();
    failing.on("GET", `${D}/trips`, fail(500, "INTERNAL"));
    const { user } = renderApp(`/m/${MESS_A}/delivery`, { realRetries: false });
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(failing.callsTo("GET", `${D}/trips`).length).toBeGreaterThan(1));
  });

  it("plans a trip: partner, day, students in order, then opens it", async () => {
    const api = setup();
    api.on("GET", `/messes/${MESS_A}/students`, ok({ items: [student({ id: RAVI, name: "Ravi Kumar" }), student({ id: "x2", name: "Priya Nair" })], total: 2, limit: 100, offset: 0 }));
    api.on("POST", `${D}/trips`, ok(trip({ status: "PLANNED" }), 201));
    const { user } = renderApp(`/m/${MESS_A}/delivery`);
    await user.click(await screen.findByRole("button", { name: "Plan a trip" }));
    const form = await screen.findByRole("dialog");
    await user.click(within(form).getByRole("button", { name: "Create trip" }));
    expect(await within(form).findByText("Choose a delivery partner.")).toBeTruthy();

    await user.selectOptions(within(form).getByLabelText("Delivery partner"), PARTNER);
    const add = await within(form).findByRole("list", { name: "Students to add" });
    await user.click(within(add).getAllByRole("button", { name: "Add" })[1]!); // Priya first
    await user.click(within(within(form).getByRole("list", { name: "Students to add" })).getByRole("button", { name: "Add" }));
    await user.click(within(form).getByRole("button", { name: "Move Ravi Kumar up" }));
    await user.click(within(form).getByRole("button", { name: "Create trip" }));
    await waitFor(() => expect(api.callsTo("POST", `${D}/trips`)).toHaveLength(1));
    expect(api.callsTo("POST", `${D}/trips`)[0]!.body).toMatchObject({ partnerMemberId: PARTNER, studentIds: [RAVI, "x2"], mealTypeId: null });
    expect(await screen.findByRole("list", { name: "Stops" })).toBeTruthy();
  });

  it("shows the server's reason when a student cannot be added", async () => {
    const api = setup();
    api.on("GET", `/messes/${MESS_A}/students`, ok({ items: [student({ id: RAVI, name: "Ravi Kumar" })], total: 1, limit: 100, offset: 0 }));
    api.on("POST", `${D}/trips`, { status: 400, body: { error: { code: "BAD_REQUEST", message: "Ravi Kumar has not chosen home delivery", requestId: "req-9" } } });
    const { user } = renderApp(`/m/${MESS_A}/delivery`);
    await user.click(await screen.findByRole("button", { name: "Plan a trip" }));
    const form = await screen.findByRole("dialog");
    await user.selectOptions(within(form).getByLabelText("Delivery partner"), PARTNER);
    await user.click(await within(form).findByRole("button", { name: "Add" }));
    await user.click(within(form).getByRole("button", { name: "Create trip" }));
    expect(await within(form).findByText("Ravi Kumar has not chosen home delivery")).toBeTruthy();
  });

  it("invites a delivery partner with the partner role", async () => {
    const api = setup();
    api.on("POST", `/messes/${MESS_A}/staff-invitations`, ok({ id: "i1", token: TOKEN, expiresAt: "2026-12-30T05:00:00.000Z" }, 201));
    api.on("GET", `/messes/${MESS_A}/staff-invitations`, ok({ items: [] }));
    const { user } = renderApp(`/m/${MESS_A}/delivery`);
    await user.click(await screen.findByRole("button", { name: "Invite delivery partner" }));
    const form = await screen.findByRole("dialog");
    await user.type(within(form).getByLabelText("Name"), "Sunil Pawar");
    await user.type(within(form).getByLabelText("WhatsApp number"), "98123 45678");
    await user.click(within(form).getByRole("button", { name: "Create invitation" }));
    expect(((await screen.findByLabelText("Invitation link")) as HTMLInputElement).value).toBe(`${window.location.origin}/join-staff/${TOKEN}`);
    expect(api.callsTo("POST", `/messes/${MESS_A}/staff-invitations`)[0]!.body).toEqual({ name: "Sunil Pawar", phone: "+919812345678", role: "DELIVERY_PARTNER" });
    expect(decodeURIComponent(screen.getByRole("link", { name: "Send on WhatsApp" }).getAttribute("href") ?? "")).toContain("delivery partner");
  });

  it("kitchen staff never see Delivery or load its data", async () => {
    const api = setup("KITCHEN_STAFF");
    renderApp(`/m/${MESS_A}/delivery`);
    await waitFor(() => expect(api.callsTo("GET", "/auth/me").length).toBeGreaterThan(0));
    expect(screen.queryByRole("button", { name: "Plan a trip" })).toBeNull();
    expect(api.callsTo("GET", `${D}/trips`)).toHaveLength(0);
    expect(api.callsTo("GET", `${D}/partners`)).toHaveLength(0);
  });
});

describe("a trip", () => {
  beforeEach(() => { resetMapFake(); mapLog.mode = "throws"; });

  it("shows the road time for a stop still to go, from the server's route", async () => {
    setup();
    renderApp(`/m/${MESS_A}/delivery/${TRIP}`);
    expect(await screen.findByText("About 14 min by road (estimate)")).toBeTruthy();
  });

  it("shows no time at all when the server has no route", async () => {
    const api = setup();
    api.on("GET", `${D}/trips/${TRIP}/route`, ok({ ...ROUTE, from: "FIRST_STOP", position: null, route: null, stops: [{ stopId: STOP2, sequence: 2, etaMinutes: null, legDistanceM: null }] }));
    renderApp(`/m/${MESS_A}/delivery/${TRIP}`);
    await screen.findByRole("list", { name: "Stops" });
    expect(screen.queryByText(/by road \(estimate\)/)).toBeNull();
  });

  it("shows the stops, the map, issues a tracking link once, and withdraws it", async () => {
    const api = setup();
    api.on("POST", `${D}/trips/${TRIP}/stops/${STOP1}/tracking-link`, ok({ token: TOKEN, path: `/track/${TOKEN}`, expiresAt: "2026-12-24T05:00:00.000Z" }, 201));
    api.on("GET", `/messes/${MESS_A}/students/${RAVI}`, ok({ ...student({ id: RAVI, name: "Ravi Kumar", phone: "+919876543210" }), history: [] }));
    api.on("POST", `${D}/trips/${TRIP}/stops/${STOP1}/tracking-link/revoke`, ok({}, 204));
    const { user } = renderApp(`/m/${MESS_A}/delivery/${TRIP}`);
    const stops = await screen.findByRole("list", { name: "Stops" });
    expect(within(stops).getByText("Ravi Kumar")).toBeTruthy();
    expect(within(stops).getByText("Delivered, not confirmed")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Delivery partner and stops" })).toBeTruthy();
    expect(screen.getByText(/1 stop has no map location/)).toBeTruthy();
    expect(screen.getByText(/Live: updated just now/)).toBeTruthy();

    await user.click(within(stops).getAllByRole("button", { name: "Tracking link" })[0]!);
    const shown = (await screen.findByLabelText("Link")) as HTMLInputElement;
    expect(shown.value).toBe(`${window.location.origin}/track/${TOKEN}`);
    expect((screen.getByRole("link", { name: "Share on WhatsApp" }).getAttribute("href") ?? "").startsWith("https://wa.me/919876543210?text=")).toBe(true);
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByLabelText("Link")).toBeNull();
    expect(document.body.textContent).not.toContain(TOKEN);

    await user.click(within(stops).getAllByRole("button", { name: "Withdraw link" })[0]!);
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Withdraw link" }));
    await waitFor(() => expect(api.callsTo("POST", `${D}/trips/${TRIP}/stops/${STOP1}/tracking-link/revoke`)).toHaveLength(1));
  });

  it("marks a delivered stop received on the messwala's word, and says so", async () => {
    const api = setup();
    api.on("POST", `${D}/trips/${TRIP}/stops/${STOP1}/confirm`, ok(trip()));
    const { user } = renderApp(`/m/${MESS_A}/delivery/${TRIP}`);
    await user.click(await screen.findByRole("button", { name: "Mark received" }));
    expect(within(await screen.findByRole("dialog")).getByText(/recorded as confirmed by you/)).toBeTruthy();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Mark received" }));
    await waitFor(() => expect(api.callsTo("POST", `${D}/trips/${TRIP}/stops/${STOP1}/confirm`)).toHaveLength(1));
  });

  it("does not call a stale position live", async () => {
    const api = setup();
    api.on("GET", `${D}/trips/${TRIP}`, ok(trip({ lastLocation: { latitude: 18.52, longitude: 73.85, accuracyM: 10, at: "2026-12-23T05:00:00.000Z", ageSeconds: 900, stale: true } })));
    renderApp(`/m/${MESS_A}/delivery/${TRIP}`);
    expect(await screen.findByText(/Not live: the partner's phone last reported/)).toBeTruthy();
    expect(screen.queryByText(/Live: updated/)).toBeNull();
  });

  it("says a trip ended by timeout can be reopened, and reopens it", async () => {
    const api = setup();
    api.on("GET", `${D}/trips/${TRIP}`, ok(trip({ status: "COMPLETED", completionReason: "TIMEOUT" })));
    api.on("POST", `${D}/trips/${TRIP}/reopen`, ok(trip()));
    const { user } = renderApp(`/m/${MESS_A}/delivery/${TRIP}`);
    expect(await screen.findByText(/ended automatically because it ran too long/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Reopen" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Reopen trip" }));
    await waitFor(() => expect(api.callsTo("POST", `${D}/trips/${TRIP}/reopen`)).toHaveLength(1));
  });

  it("a trip from another mess is simply not found", async () => {
    const api = setup();
    api.on("GET", `${D}/trips/${TRIP}`, fail(404, "NOT_FOUND"));
    renderApp(`/m/${MESS_A}/delivery/${TRIP}`);
    expect(await screen.findByText("This trip does not exist in this mess.")).toBeTruthy();
  });
});

describe("live updates", () => {
  class FakeSource {
    static all: FakeSource[] = [];
    static CLOSED = 2;
    readyState = 0;
    listeners = new Map<string, Array<() => void>>();
    constructor(public url: string) {
      FakeSource.all.push(this);
    }
    addEventListener(type: string, fn: () => void) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
    }
    emit(type: string) {
      for (const fn of this.listeners.get(type) ?? []) fn();
    }
    close() {
      this.readyState = 2;
    }
  }
  afterEach(() => {
    vi.unstubAllGlobals();
    FakeSource.all = [];
  });

  it("re-reads on a delivery event, shows reconnecting on a drop, and re-reads on return", async () => {
    vi.stubGlobal("EventSource", FakeSource);
    const api = setup();
    renderApp(`/m/${MESS_A}/delivery`);
    await screen.findByRole("region", { name: "On the road now" });
    // The top-bar bell opens a stream too; the Delivery screen's is the one that listens for `delivery`.
    const source = FakeSource.all.find((s) => s.listeners.has("delivery"))!;
    expect(source).toBeTruthy();
    act(() => (source.readyState = 1, source.emit("open")));
    expect(await screen.findByText("Live")).toBeTruthy();

    const before = api.callsTo("GET", `${D}/trips`).length;
    act(() => source.emit("delivery"));
    await waitFor(() => expect(api.callsTo("GET", `${D}/trips`).length).toBeGreaterThan(before));

    act(() => (source.readyState = 0, source.emit("error")));
    expect(await screen.findByText("Reconnecting…")).toBeTruthy();
    const mid = api.callsTo("GET", `${D}/trips`).length;
    act(() => (source.readyState = 1, source.emit("open")));
    await waitFor(() => expect(api.callsTo("GET", `${D}/trips`).length).toBeGreaterThan(mid));
    expect(await screen.findByText("Live")).toBeTruthy();
  });
});

describe("a stream the browser gave up on", () => {
  it("is reopened by the page itself, and the trips are re-read when it is back", async () => {
    const sources: Array<{ url: string; listeners: Map<string, Array<() => void>>; readyState: number }> = [];
    class Src {
      readyState = 0;
      listeners = new Map<string, Array<() => void>>();
      static CLOSED = 2;
      constructor(public url: string) {
        sources.push(this);
      }
      addEventListener(t: string, fn: () => void) {
        this.listeners.set(t, [...(this.listeners.get(t) ?? []), fn]);
      }
      close() {
        this.readyState = 2;
      }
    }
    vi.stubGlobal("EventSource", Src);
    const api = setup();
    renderApp(`/m/${MESS_A}/delivery`);
    await screen.findByRole("region", { name: "On the road now" });
    const first = sources.find((s) => s.listeners.has("delivery"))!;
    act(() => (first.readyState = 1, first.listeners.get("open")?.forEach((f) => f())));
    expect(await screen.findByText("Live")).toBeTruthy();
    // A proxy answers 502 while the backend restarts: the browser closes the stream for good.
    act(() => (first.readyState = 2, first.listeners.get("error")?.forEach((f) => f())));
    expect(await screen.findByText("Reconnecting…")).toBeTruthy();
    await waitFor(() => expect(sources.filter((s) => s.listeners.has("delivery")).length).toBe(2), { timeout: 6000 });
    const second = sources.filter((s) => s.listeners.has("delivery"))[1]!;
    const before = api.callsTo("GET", `${D}/trips`).length;
    act(() => (second.readyState = 1, second.listeners.get("open")?.forEach((f) => f())));
    expect(await screen.findByText("Live")).toBeTruthy();
    await waitFor(() => expect(api.callsTo("GET", `${D}/trips`).length).toBeGreaterThan(before));
    vi.unstubAllGlobals();
  });
});

describe("a student's delivery address, on their page", () => {
  const addr = { studentId: RAVI, saved: true, updatedAt: "2026-12-20T00:00:00.000Z", preference: "HOME_DELIVERY", line1: "B-12", area: "Kothrud", landmark: null, city: "Pune", pinCode: "411038", latitude: null, longitude: null, instructions: null };

  it("shows the address, saves an edit, and issues a separate address link", async () => {
    const api = setup();
    api.on("GET", `/messes/${MESS_A}/students/${RAVI}`, ok({ ...student({ id: RAVI, name: "Ravi Kumar", phone: "+919876543210" }), history: [] }));
    api.on("GET", `/messes/${MESS_A}/students/${RAVI}/delivery-address`, ok(addr));
    api.on("PUT", `/messes/${MESS_A}/students/${RAVI}/delivery-address`, (call) => ok({ ...addr, ...(call.body as object) }));
    api.on("POST", `/messes/${MESS_A}/students/${RAVI}/delivery-address-link`, ok({ token: TOKEN, path: `/delivery-address/${TOKEN}`, expiresAt: "2026-12-25T05:00:00.000Z" }, 201));
    const { user } = renderApp(`/m/${MESS_A}/students/${RAVI}`);
    expect(await screen.findByText("B-12, Kothrud, Pune, 411038")).toBeTruthy();
    expect(screen.getByText(/No map location/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Edit address" }));
    const form = await screen.findByRole("dialog");
    const line = within(form).getByLabelText("Room, flat or address line");
    await user.clear(line);
    await user.type(line, "B-14");
    await user.click(within(form).getByRole("button", { name: "Save address" }));
    await waitFor(() => expect(api.callsTo("PUT", `/messes/${MESS_A}/students/${RAVI}/delivery-address`)).toHaveLength(1));
    expect(api.callsTo("PUT", `/messes/${MESS_A}/students/${RAVI}/delivery-address`)[0]!.body).toMatchObject({ line1: "B-14", preference: "HOME_DELIVERY" });

    await user.click(screen.getByRole("button", { name: "Send address link" }));
    expect(((await screen.findByLabelText("Link")) as HTMLInputElement).value).toBe(`${window.location.origin}/delivery-address/${TOKEN}`);
  });
});

describe("delivery partners on the web", () => {
  const INVITE = "P".repeat(43);

  it("the invitation page speaks to a delivery partner and sends them to the phone app after joining", async () => {
    const api = signedIn([membership({ role: "DELIVERY_PARTNER" })]);
    api.on("GET", `/public/staff-invitations/${INVITE}`, ok({ messName: "Annapurna Mess", role: "DELIVERY_PARTNER", inviteeName: "Sunil", expiresAt: "2026-12-30T05:00:00.000Z" }));
    api.on("POST", `/staff-invitations/${INVITE}/accept`, ok({ messId: MESS_A, messName: "Annapurna Mess", role: "DELIVERY_PARTNER" }));
    const { user } = renderApp(`/join-staff/${INVITE}`);
    expect(await screen.findByText("Delivery partner invitation")).toBeTruthy();
    expect(screen.getByText(/only the trips assigned to you/)).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: "Join Annapurna Mess" }));
    expect(await screen.findByText("You are a delivery partner")).toBeTruthy();
  });

  it("the messwala's sidebar links to Delivery", async () => {
    setup();
    renderApp(`/m/${MESS_A}/delivery`);
    await screen.findByRole("button", { name: "Plan a trip" });
    expect(within(screen.getAllByRole("navigation", { name: "Main" })[0]!).getByRole("link", { name: "Delivery" }).getAttribute("href")).toBe(`/m/${MESS_A}/delivery`);
  });
});
