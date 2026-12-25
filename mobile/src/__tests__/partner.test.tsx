import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { resetLocationMocks } from "../test/native-mocks";
import { installFakeApi, kitchenMe, messwalaMe } from "../test/fake-api";
import { tree } from "../test/tree";
import { readSession } from "../delivery/tracking-store";

const MESS = "m1";
const partnerMe = { user: { id: "u9", email: "rider@test.dev", name: "Ravi Rider" }, memberships: [{ messId: MESS, messName: "Annapurna", messStatus: "ACTIVE", role: "DELIVERY_PARTNER" }] };
const stop = (n: number, status = "ASSIGNED") => ({ id: `s${n}`, studentName: `Student ${n}`, sequence: n, status, address: `${n} Rose Road, Pune`, latitude: 18.5 + n / 1000, longitude: 73.8, instructions: n === 1 ? "Ring twice" : null });
const trip = (status: string, stops = [stop(1), stop(2)]) => ({ id: "t1", serviceDate: "2027-01-15", status, startedAt: status === "ACTIVE" ? "2027-01-15T10:00:00.000Z" : null, endedAt: null, stops });
const T = `/messes/${MESS}/delivery/my/trips`;

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});
beforeEach(async () => {
  await AsyncStorage.clear();
  resetLocationMocks();
});

describe("roles", () => {
  it("sends a delivery partner to their trips, not the Messwala Today", async () => {
    installFakeApi({ "GET /auth/me": { body: partnerMe }, [`GET ${T}`]: { body: { items: [] } } });
    await renderRouter(tree, { initialUrl: "/" });
    await waitFor(() => expect(screen).toHavePathname("/trips"));
    await screen.findByText("No trips yet");
  });
  it("keeps a partner out of the Messwala screens", async () => {
    installFakeApi({ "GET /auth/me": { body: partnerMe }, [`GET ${T}`]: { body: { items: [] } } });
    await renderRouter(tree, { initialUrl: "/today" });
    await waitFor(() => expect(screen).toHavePathname("/trips"));
  });
  it("keeps the Messwala on Today and Kitchen Staff unsupported (unchanged)", async () => {
    installFakeApi({ "GET /auth/me": { body: messwalaMe } });
    await renderRouter(tree, { initialUrl: "/" });
    await waitFor(() => expect(screen).toHavePathname("/today"));
    installFakeApi({ "GET /auth/me": { body: kitchenMe } });
    await renderRouter(tree, { initialUrl: "/trips" });
    await waitFor(() => expect(screen).toHavePathname("/kitchen-today"));
  });
  it("keeps a Messwala out of the partner screens", async () => {
    installFakeApi({ "GET /auth/me": { body: messwalaMe } });
    await renderRouter(tree, { initialUrl: "/trips" });
    await waitFor(() => expect(screen).toHavePathname("/today"));
  });
});

describe("trip list", () => {
  it("shows the running trip first with its stop count", async () => {
    installFakeApi({ "GET /auth/me": { body: partnerMe }, [`GET ${T}`]: { body: { items: [{ ...trip("COMPLETED"), id: "t0" }, trip("ACTIVE")] } } });
    await renderRouter(tree, { initialUrl: "/trips" });
    await screen.findByText("On the way");
    expect(screen.getAllByText(/2 stops/).length).toBe(2);
  });
});

describe("trip screen", () => {
  const open = async (routes: Parameters<typeof installFakeApi>[0]) => {
    const api = installFakeApi({ "GET /auth/me": { body: partnerMe }, ...routes });
    await renderRouter(tree, { initialUrl: `/trip/t1?messId=${MESS}` });
    return api;
  };

  it("shows ordered stops, the address and instructions, and the map with its attribution", async () => {
    await open({ [`GET ${T}/t1`]: { body: trip("PLANNED") } });
    await screen.findByText("1. Student 1");
    expect(screen.getByText("1 Rose Road, Pune")).toBeTruthy();
    expect(screen.getByText("Note: Ring twice")).toBeTruthy();
    expect(screen.getByTestId("trip-map").props.accessibilityHint).toContain("openfreemap");
    expect(screen.getByText(/OpenStreetMap contributors/)).toBeTruthy();
    expect(screen.getByText(/Straight-line guide/)).toBeTruthy();
    expect(screen.getByText("Start trip")).toBeTruthy();
  });

  it("starts the trip, then shares the location and says exactly how", async () => {
    let started = false;
    await open({
      [`GET ${T}/t1`]: () => ({ body: trip(started ? "ACTIVE" : "PLANNED") }),
      [`POST ${T}/t1/start`]: () => ((started = true), { body: trip("ACTIVE") }),
    });
    await fireEvent.press(await screen.findByText("Start trip"));
    await screen.findByText("Next: stop 1");
    await waitFor(async () => expect((await readSession())?.tripId).toBe("t1"));
    // Background tracking is only attempted; the jest mock cannot prove it works on a phone.
    await screen.findByText(/Sharing only while this screen is open|Sharing your location/);
  });

  it("explains a refused location permission and offers phone settings, without blocking the trip", async () => {
    const { location } = require("../test/native-mocks");
    location.getForegroundPermissionsAsync.mockImplementation(async () => ({ granted: false, canAskAgain: false }));
    location.requestForegroundPermissionsAsync.mockImplementation(async () => ({ granted: false, canAskAgain: false }));
    let started = false;
    await open({
      [`GET ${T}/t1`]: () => ({ body: trip(started ? "ACTIVE" : "PLANNED") }),
      [`POST ${T}/t1/start`]: () => ((started = true), { body: trip("ACTIVE") }),
    });
    await fireEvent.press(await screen.findByText("Start trip"));
    await screen.findByText(/Location is not allowed/);
    expect(screen.getByText("Open phone settings")).toBeTruthy();
    expect(screen.getByText("Next: stop 1")).toBeTruthy();
  });

  it("marks a stop delivered and re-reads the trip", async () => {
    let delivered = false;
    const { calls } = await open({
      [`GET ${T}/t1`]: () => ({ body: trip("ACTIVE", [stop(1, delivered ? "DELIVERED" : "ASSIGNED"), stop(2)]) }),
      [`POST ${T}/t1/stops/s1/delivered`]: () => ((delivered = true), { body: stop(1, "DELIVERED") }),
    });
    await fireEvent.press(await screen.findByText("Mark delivered"));
    await screen.findByText("Next: stop 2");
    expect(calls.some((c) => c.key === `POST ${T}/t1/stops/s1/delivered`)).toBe(true);
  });

  it("shows the server's reason when a delivery is refused", async () => {
    await open({
      [`GET ${T}/t1`]: { body: trip("ACTIVE") },
      [`POST ${T}/t1/stops/s1/delivered`]: { status: 409, body: { error: { code: "DELIVERY_STATE", message: "Start the trip before marking a delivery" } } },
    });
    await fireEvent.press(await screen.findByText("Mark delivered"));
    await screen.findByText("Start the trip before marking a delivery");
  });

  it("reports a delay with a reason and a note", async () => {
    const { calls } = await open({ [`GET ${T}/t1`]: { body: trip("ACTIVE") }, [`POST ${T}/t1/delays`]: { status: 201, body: { id: "d1" } } });
    await fireEvent.press(await screen.findByText("Report a delay"));
    await fireEvent.press(await screen.findByText("Traffic"));
    await fireEvent.changeText(screen.getByLabelText("Note (optional)"), "Road closed");
    await fireEvent.press(screen.getByText("Send report"));
    await waitFor(() => expect(calls.some((c) => c.key === `POST ${T}/t1/delays`)).toBe(true));
    expect(JSON.parse(String(calls.find((c) => c.key === `POST ${T}/t1/delays`)?.init.body))).toEqual({ reason: "TRAFFIC", note: "Road closed", stopId: null });
  });

  it("ends the trip after confirmation and stops tracking", async () => {
    let ended = false;
    const { calls } = await open({
      [`GET ${T}/t1`]: () => ({ body: trip(ended ? "COMPLETED" : "ACTIVE") }),
      [`POST ${T}/t1/end`]: () => ((ended = true), { body: trip("COMPLETED") }),
    });
    await fireEvent.press(await screen.findByText("End trip"));
    await screen.findByText(/2 stops not marked delivered/);
    await fireEvent.press(screen.getAllByText("End trip").at(-1)!);
    await screen.findByText("This trip is finished. Thank you.");
    expect(calls.some((c) => c.key === `POST ${T}/t1/end`)).toBe(true);
    expect(await readSession()).toBeNull();
  });
});
