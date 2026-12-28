import { act, fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { location, resetLocationMocks } from "../test/native-mocks";
import { installFakeApi, kitchenMe, messwalaMe } from "../test/fake-api";
import { tree } from "../test/tree";
import { handleLocations } from "../delivery/tracking";
import { newSession, readSession, writeSession } from "../delivery/tracking-store";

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

const open0 = async (routes: Parameters<typeof installFakeApi>[0]) => {
  const api = installFakeApi({ "GET /auth/me": { body: partnerMe }, ...routes });
  await renderRouter(tree, { initialUrl: `/trip/t1?messId=${MESS}` });
  return api;
};

/** The backend's answer to "what is the remaining road?" (it runs the routing server; the phone never talks to one). */
const road = (over: Record<string, unknown> = {}) => ({
  from: "POSITION",
  position: { latitude: 18.5, longitude: 73.8, ageSeconds: 3 },
  route: { coordinates: [[73.8, 18.5], [73.8, 18.501], [73.8, 18.502]], distanceM: 1200, durationS: 490 },
  stops: [{ stopId: "s1", sequence: 1, etaMinutes: 5, legDistanceM: 800 }, { stopId: "s2", sequence: 2, etaMinutes: 9, legDistanceM: 400 }],
  truncated: false,
  ...over,
});
const ROUTE = `GET ${T}/t1/route`;

describe("a refused account on a running trip", () => {
  it("says sharing stopped, does not restart by itself, and starts fresh only when the partner asks", async () => {
    const { location } = require("../test/native-mocks");
    // A real phone reports the task as started once it has been started (otherwise the screen would, rightly, restart it).
    location.startLocationUpdatesAsync.mockImplementationOnce(async () => void location.hasStartedLocationUpdatesAsync.mockImplementation(async () => true));
    await open0({
      [`GET ${T}/t1`]: { body: trip("ACTIVE") },
      [`POST ${T}/t1/locations`]: { status: 403, body: { error: { code: "FORBIDDEN", message: "no" } } },
    });
    // The screen resumes sharing for the signed-in partner by itself.
    await waitFor(async () => expect((await readSession())?.userId).toBe("u9"), { timeout: 4000 });
    expect(location.startLocationUpdatesAsync).toHaveBeenCalledTimes(1);
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => true);

    // The server refuses the first upload: everything stops and the queue is gone.
    await handleLocations([{ coords: { latitude: 18.5, longitude: 73.8, accuracy: 8, speed: 3, heading: 10, altitude: 0, altitudeAccuracy: 0 }, timestamp: Date.now() }] as never);
    expect(await readSession()).toBeNull();
    expect(location.stopLocationUpdatesAsync).toHaveBeenCalled();
    await screen.findByText(/Sharing stopped: this account is not allowed/, undefined, { timeout: 8000 });
    expect(screen.getByText(/nothing is kept on the phone/)).toBeTruthy();

    // It stays stopped: no automatic restart.
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => false);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(7000); // more than one full status poll
    });
    expect(location.startLocationUpdatesAsync).toHaveBeenCalledTimes(1);
    expect(await readSession()).toBeNull();

    // The partner asks again: a fresh session with an empty queue. (The restarted task reports itself as running.)
    location.startLocationUpdatesAsync.mockImplementationOnce(async () => void location.hasStartedLocationUpdatesAsync.mockImplementation(async () => true));
    await fireEvent.press(screen.getByText("Try sharing again"));
    await waitFor(async () => expect((await readSession())?.queue).toEqual({ nextSeq: 0, points: [] }));
    expect(location.startLocationUpdatesAsync).toHaveBeenCalledTimes(2);
  }, 20_000);
});

describe("signing out while a trip is being tracked", () => {
  it("uploads what is queued, then stops the location service and forgets the session, before the sign-out", async () => {
    const { location } = require("../test/native-mocks");
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => true);
    const fix = { clientSeq: 0, latitude: 18.5, longitude: 73.8, accuracyM: 5, speedMps: null, headingDeg: null, recordedAt: new Date().toISOString() };
    await writeSession({ ...newSession(MESS, "t1", "u9"), queue: { nextSeq: 1, points: [fix] } });
    const { calls } = installFakeApi({
      "GET /auth/me": { body: partnerMe },
      [`GET ${T}`]: { body: { items: [] } },
      [`POST ${T}/t1/locations`]: { body: { accepted: 1, duplicates: 0 } },
      "POST /auth/logout": { status: 204 },
    });
    await renderRouter(tree, { initialUrl: "/trips" });
    await fireEvent.press(await screen.findByText("Sign out"));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /auth/logout")).toBe(true));
    const order = calls.map((c) => c.key);
    expect(order.indexOf(`POST ${T}/t1/locations`)).toBeGreaterThanOrEqual(0);
    expect(order.indexOf(`POST ${T}/t1/locations`)).toBeLessThan(order.indexOf("POST /auth/logout"));
    expect(location.stopLocationUpdatesAsync).toHaveBeenCalled();
    expect(await readSession()).toBeNull();
  });
  it("still signs out, and still stops tracking, when the upload cannot be made (offline)", async () => {
    const { location } = require("../test/native-mocks");
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => true);
    const fix = { clientSeq: 0, latitude: 18.5, longitude: 73.8, accuracyM: 5, speedMps: null, headingDeg: null, recordedAt: new Date().toISOString() };
    await writeSession({ ...newSession(MESS, "t1", "u9"), queue: { nextSeq: 1, points: [fix] } });
    const { calls } = installFakeApi({
      "GET /auth/me": { body: partnerMe },
      [`GET ${T}`]: { body: { items: [] } },
      [`POST ${T}/t1/locations`]: { status: 503, body: { error: { code: "DOWN", message: "down" } } },
      "POST /auth/logout": { status: 204 },
    });
    await renderRouter(tree, { initialUrl: "/trips" });
    await fireEvent.press(await screen.findByText("Sign out"));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /auth/logout")).toBe(true));
    expect(location.stopLocationUpdatesAsync).toHaveBeenCalled();
    expect(await readSession()).toBeNull();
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
    // Unless a test says otherwise, the backend has no road route to give (no routing server): a straight guide.
    const api = installFakeApi({ "GET /auth/me": { body: partnerMe }, [ROUTE]: { body: road({ route: null, from: "FIRST_STOP", position: null, stops: [] }) }, ...routes });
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
    await screen.findByText(/Road route unavailable right now/);
    expect(screen.getByText("Start trip")).toBeTruthy();
  });

  it("shows where to pick the meals up, using the mess the partner delivers for", async () => {
    await open({ [`GET ${T}/t1`]: { body: trip("PLANNED") } });
    await screen.findByText("Pick up from");
    expect(screen.getByText("Annapurna")).toBeTruthy();
  });

  it("draws the road route before the trip starts but gives no time: it does not know where the partner is yet", async () => {
    await open({
      [`GET ${T}/t1`]: { body: trip("PLANNED") },
      [ROUTE]: { body: road({ from: "FIRST_STOP", position: null, stops: [{ stopId: "s1", sequence: 1, etaMinutes: null, legDistanceM: null }, { stopId: "s2", sequence: 2, etaMinutes: null, legDistanceM: 400 }] }) },
    });
    await screen.findByText("Road route about 1.2 km");
    expect(screen.queryByText(/for all stops by road/)).toBeNull();
    expect(screen.queryByText(/away by road/)).toBeNull();
  });

  it("falls back to a straight-line guide with no invented time when the routing server has no answer", async () => {
    await open({ [`GET ${T}/t1`]: { body: trip("PLANNED") }, [ROUTE]: { body: road({ route: null, from: "FIRST_STOP", position: null }) } });
    await screen.findByText(/Road route unavailable right now/);
    expect(screen.queryByText(/for all stops by road/)).toBeNull();
    expect(screen.getByText("Start trip")).toBeTruthy();
  });

  it("falls back the same way when the route request itself fails", async () => {
    await open({ [`GET ${T}/t1`]: { body: trip("PLANNED") }, [ROUTE]: { status: 503, body: { error: { code: "X", message: "down" } } } });
    await screen.findByText(/Road route unavailable right now/);
    expect(screen.getByText("Start trip")).toBeTruthy();
  });

  it("on a running trip shows the server's time to the next stop and for the whole run, and when the last position was taken", async () => {
    await writeSession({ ...newSession(MESS, "t1", "u9"), lastPosition: { latitude: 18.5, longitude: 73.8 }, lastFixAt: Date.now() - 30_000 });
    const { calls } = await open({ [`GET ${T}/t1`]: { body: trip("ACTIVE") }, [ROUTE]: { body: road() } });
    await screen.findByText("About 5 min away by road (estimate, no traffic)");
    expect(screen.getByText(/About 9 min for all stops by road \(estimate, no traffic\)/)).toBeTruthy();
    expect(screen.getByText(/Last position taken 30 sec ago/)).toBeTruthy();
    // The phone tells the server where it is; it never talks to a routing server itself.
    const asked = calls.find((c: { key: string }) => c.key === ROUTE);
    expect(asked?.url).toContain("lat=18.5");
    expect(asked?.url).toContain("lng=73.8");
    expect(calls.every((c: { url: string }) => c.url.startsWith("http://t.local/"))).toBe(true);
  });

  it("does not send an old position of its own, and shows only the times the server could stand behind", async () => {
    await writeSession({ ...newSession(MESS, "t1", "u9"), lastPosition: { latitude: 18.5, longitude: 73.8 }, lastFixAt: Date.now() - 10 * 60_000 });
    const { calls } = await open({
      [`GET ${T}/t1`]: { body: trip("ACTIVE") },
      [ROUTE]: { body: road({ from: "FIRST_STOP", position: null, stops: [{ stopId: "s1", sequence: 1, etaMinutes: null, legDistanceM: null }, { stopId: "s2", sequence: 2, etaMinutes: null, legDistanceM: 400 }] }) },
    });
    await screen.findByText("Road route about 1.2 km");
    expect(screen.queryByText(/away by road/)).toBeNull();
    expect(screen.queryByText(/for all stops by road/)).toBeNull();
    expect(calls.find((c: { key: string }) => c.key === ROUTE)?.url).not.toContain("lat=");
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
    // Let the road route (asked once the trip is running) land before the test ends, so nothing is left in flight.
    await screen.findByText(/Road route unavailable right now/);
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
    await fireEvent.press(await screen.findByText("Continue")); // the explanation comes first, then Android's own prompt
    await screen.findByText(/Location is not allowed/);
    expect(screen.getByText("Open phone settings")).toBeTruthy();
    expect(screen.getByText("Next: stop 1")).toBeTruthy();
  });

  it("explains location BEFORE Android asks, and 'Not now' asks for nothing and starts nothing", async () => {
    const { location } = require("../test/native-mocks");
    location.getBackgroundPermissionsAsync.mockImplementation(async () => ({ granted: false }));
    const { calls } = await open({ [`GET ${T}/t1`]: () => ({ body: trip("PLANNED") }), [`POST ${T}/t1/start`]: () => ({ body: trip("ACTIVE") }) });
    await fireEvent.press(await screen.findByText("Start trip"));
    await screen.findByText("Share your location during deliveries");
    for (const heading of ["Why background location", "When it is collected", "Who can see it", "When it stops", "How to stop it"]) expect(screen.getByText(heading)).toBeTruthy();
    expect(screen.getAllByText(/Allow all the time/).length).toBeGreaterThan(0);
    expect(location.requestForegroundPermissionsAsync).not.toHaveBeenCalled(); // nothing asked yet
    await fireEvent.press(screen.getByText("Not now"));
    expect(screen.queryByText("Share your location during deliveries")).toBeNull();
    expect(location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(calls.some((c: { key: string }) => c.key === `POST ${T}/t1/start`)).toBe(false);
    expect(await readSession()).toBeNull();
  });

  it("Continue shows Android's permission prompts, starts the trip, and does not show the explanation again", async () => {
    const { location } = require("../test/native-mocks");
    location.getBackgroundPermissionsAsync.mockImplementation(async () => ({ granted: false }));
    let started = false;
    await open({
      [`GET ${T}/t1`]: () => ({ body: trip(started ? "ACTIVE" : "PLANNED") }),
      [`POST ${T}/t1/start`]: () => ((started = true), { body: trip("ACTIVE") }),
    });
    await fireEvent.press(await screen.findByText("Start trip"));
    await fireEvent.press(await screen.findByText("Continue"));
    await screen.findByText("Next: stop 1");
    expect(location.requestForegroundPermissionsAsync).toHaveBeenCalled();
    expect(location.requestBackgroundPermissionsAsync).toHaveBeenCalled();
    expect(screen.queryByText("Share your location during deliveries")).toBeNull();
  });

  it("tells a partner whose sign-in ended that their positions are kept, and offers 'Stop sharing'", async () => {
    await open({ [`GET ${T}/t1`]: { body: trip("ACTIVE") }, [`POST ${T}/t1/locations`]: { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "Sign in" } } } });
    await waitFor(async () => expect((await readSession())?.userId).toBe("u9"), { timeout: 4000 });
    await handleLocations([{ coords: { latitude: 18.5, longitude: 73.8, accuracy: 8, speed: 3, heading: 10, altitude: 0, altitudeAccuracy: 0 }, timestamp: Date.now() }] as never);
    expect((await readSession())?.queue.points).toHaveLength(1); // kept, not discarded
    await screen.findByText(/Your sign-in ended\. Sign in again to send your saved positions/, undefined, { timeout: 8000 });
    expect(screen.getByText(/positions saved on this phone are kept/)).toBeTruthy();
    expect(screen.getByText("Stop sharing")).toBeTruthy();
  }, 20_000);

  it("keeps battery help one tap away on a running trip, for this phone's maker, and changes nothing by itself", async () => {
    await open({ [`GET ${T}/t1`]: { body: trip("ACTIVE") } });
    await fireEvent.press(await screen.findByText("Phone keeps stopping sharing?"));
    await screen.findByText("Keep location sharing on");
    expect(screen.getByText(/Keep it working on/)).toBeTruthy();
    expect(screen.getByText(/Unrestricted/)).toBeTruthy();
    expect(screen.getByText("Open phone settings")).toBeTruthy();
    await fireEvent.press(screen.getByText("Close"));
    await waitFor(() => expect(screen.queryByText("Keep location sharing on")).toBeNull());
  });

  it("offers no battery help before the trip runs", async () => {
    await open({ [`GET ${T}/t1`]: { body: trip("PLANNED") } });
    await screen.findByText("Location sharing");
    expect(screen.queryByText("Phone keeps stopping sharing?")).toBeNull();
  });

  it("starts collecting again by itself when Android ended the location task but the queue is still there", async () => {
    await writeSession({ ...newSession(MESS, "t1", "u9"), lastFixAt: Date.now() - 60_000 });
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => false);
    installFakeApi({ [`POST ${T}/t1/locations`]: { body: { accepted: 0, duplicates: 0 } } });
    await open({ [`GET ${T}/t1`]: { body: trip("ACTIVE") } });
    await waitFor(() => expect(location.startLocationUpdatesAsync).toHaveBeenCalledTimes(1), { timeout: 8000 });
    // The queue (and the account it belongs to) survived.
    expect((await readSession())?.userId).toBe("u9");
  }, 20_000);

  it("does not restart collecting for a partner who pressed Stop sharing", async () => {
    location.startLocationUpdatesAsync.mockImplementationOnce(async () => void location.hasStartedLocationUpdatesAsync.mockImplementation(async () => true));
    await open({ [`GET ${T}/t1`]: { body: trip("ACTIVE") } });
    await waitFor(() => expect(location.startLocationUpdatesAsync).toHaveBeenCalledTimes(1), { timeout: 8000 });
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => false);
    await fireEvent.press(await screen.findByText("Stop sharing"));
    await screen.findByText("Share my location");
    await act(async () => {
      await jest.advanceTimersByTimeAsync(40_000); // several status polls, and longer than the 30 s recovery throttle
    });
    expect(location.startLocationUpdatesAsync).toHaveBeenCalledTimes(1);
  }, 20_000);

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
