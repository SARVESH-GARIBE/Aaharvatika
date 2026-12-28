import AsyncStorage from "@react-native-async-storage/async-storage";
import { installFakeApi } from "../test/fake-api";
import { location, resetLocationMocks } from "../test/native-mocks";
import { describeMode, handleLocations, isStaleFix, LOCATION_TASK, prepareForSignIn, readTrackingStatus, startTracking, stopForSignOut, stopTracking } from "./tracking";
import { newSession, readRevoked, readSession, writeSession } from "./tracking-store";

const TRIP = "t1";
const MESS = "m1";
const USER = "u1";
const LOCATIONS = `POST /messes/${MESS}/delivery/my/trips/${TRIP}/locations`;
const refuse = (status: number) => ({ status, body: { error: { code: "X", message: "m" } } });
const fix = (secondsAgo = 0) => ({ coords: { latitude: 18.5, longitude: 73.8, accuracy: 8, speed: 3, heading: 10, altitude: 0, altitudeAccuracy: 0 }, timestamp: Date.now() - secondsAgo * 1000 });

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});
beforeEach(async () => {
  await AsyncStorage.clear();
  resetLocationMocks();
});

describe("starting tracking", () => {
  it("uses the background task with a foreground-service notification when 'all the time' is allowed", async () => {
    expect(await startTracking(MESS, TRIP, USER)).toBe("background");
    const [task, options] = location.startLocationUpdatesAsync.mock.calls[0] as unknown as [string, { foregroundService: { notificationTitle: string } }];
    expect(task).toBe(LOCATION_TASK);
    expect(options.foregroundService.notificationTitle).toBeTruthy();
    expect(location.watchPositionAsync).not.toHaveBeenCalled();
  });
  it("falls back to foreground-only, and says so, when background location is refused", async () => {
    location.getBackgroundPermissionsAsync.mockImplementation(async () => ({ granted: false }));
    expect(await startTracking(MESS, TRIP, USER)).toBe("foreground-only");
    expect(location.startLocationUpdatesAsync).not.toHaveBeenCalled();
    expect(location.watchPositionAsync).toHaveBeenCalled();
  });
  it("falls back to foreground-only when the system refuses to start the background service", async () => {
    location.startLocationUpdatesAsync.mockRejectedValueOnce(new Error("not allowed") as never);
    expect(await startTracking(MESS, TRIP, USER)).toBe("foreground-only");
  });
  it("reports denied when the partner refuses location, and tracks nothing", async () => {
    location.getForegroundPermissionsAsync.mockImplementation(async () => ({ granted: false, canAskAgain: true }));
    location.requestForegroundPermissionsAsync.mockImplementation(async () => ({ granted: false, canAskAgain: false }));
    expect(await startTracking(MESS, TRIP, USER)).toBe("denied");
    expect(await readSession()).toBeNull();
  });
  it("reports services-off when GPS is switched off", async () => {
    location.hasServicesEnabledAsync.mockImplementation(async () => false);
    expect(await startTracking(MESS, TRIP, USER)).toBe("services-off");
  });
  it("keeps the queue of the same trip across a restart, and starts clean for another trip", async () => {
    await startTracking(MESS, TRIP, USER);
    installFakeApi({ [`POST /messes/${MESS}/delivery/my/trips/${TRIP}/locations`]: { status: 503, body: { error: { code: "X", message: "down" } } } });
    await handleLocations([fix(5)] as never);
    expect((await readSession())?.queue.points.length).toBeGreaterThan(0);
    await startTracking(MESS, TRIP, USER);
    expect((await readSession())?.queue.nextSeq).toBe(1);
    await startTracking(MESS, "other", USER);
    expect((await readSession())?.queue.nextSeq).toBe(0);
  });
});

describe("while tracking", () => {
  it("queues a fix and uploads it", async () => {
    await startTracking(MESS, TRIP, USER);
    const { calls } = installFakeApi({ [`POST /messes/${MESS}/delivery/my/trips/${TRIP}/locations`]: { body: { accepted: 1, duplicates: 0 } } });
    await handleLocations([fix(2)] as never);
    expect(calls).toHaveLength(1);
    expect((await readSession())?.queue.points).toHaveLength(0);
    expect((await readSession())?.lastUploadAt).not.toBeNull();
  });
  it("does nothing for fixes that arrive when no trip is tracked", async () => {
    const { calls } = installFakeApi({});
    await handleLocations([fix()] as never);
    expect(calls).toHaveLength(0);
  });
  it("notices a permission taken back in phone settings", async () => {
    await startTracking(MESS, TRIP, USER);
    location.getForegroundPermissionsAsync.mockImplementation(async () => ({ granted: false, canAskAgain: true }));
    expect((await readTrackingStatus(TRIP)).mode).toBe("denied");
  });
  it("reports 'background' only when the system really has the task running", async () => {
    await startTracking(MESS, TRIP, USER);
    expect((await readTrackingStatus(TRIP)).mode).toBe("foreground-only");
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => true);
    expect((await readTrackingStatus(TRIP)).mode).toBe("background");
  });
  it("is off for a trip other than the tracked one", async () => {
    await startTracking(MESS, TRIP, USER);
    expect((await readTrackingStatus("other")).mode).toBe("off");
  });
  it("stopping clears the session", async () => {
    await startTracking(MESS, TRIP, USER);
    await stopTracking();
    expect(await readSession()).toBeNull();
    expect((await readTrackingStatus(TRIP)).mode).toBe("off");
  });
});

describe("wording and staleness", () => {
  it("never says 'sharing' unless it is", () => {
    expect(describeMode("off").tone).toBe("neutral");
    expect(describeMode("denied").tone).toBe("danger");
    expect(describeMode("foreground-only").text).toMatch(/only while this screen is open/i);
  });
  it("a fix older than two minutes is stale", () => {
    const now = 1_000_000;
    expect(isStaleFix(null, now)).toBe(true);
    expect(isStaleFix(now - 119_000, now)).toBe(false);
    expect(isStaleFix(now - 121_000, now)).toBe(true);
  });
});

describe("a refused account stops collecting positions", () => {
  const fixAt = () => fix(1);
  const startBackground = async () => {
    expect(await startTracking(MESS, TRIP, USER)).toBe("background");
    // The system really has the task running from here on.
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => true);
  };

  it.each([403])("%s: the background task is stopped, the queue is gone and the screen is told why", async (status) => {
    await startBackground();
    installFakeApi({ [LOCATIONS]: refuse(status) });
    await handleLocations([fixAt()]);
    expect(location.stopLocationUpdatesAsync).toHaveBeenCalledWith(LOCATION_TASK);
    expect(await readSession()).toBeNull();
    expect((await readTrackingStatus(TRIP)).mode).toBe("unauthorized");
    expect(describeMode("unauthorized").tone).toBe("danger");
  });

  it("the foreground watcher is removed too when the phone only tracks while the app is open", async () => {
    location.getBackgroundPermissionsAsync.mockImplementation(async () => ({ granted: false }));
    const remove = jest.fn();
    location.watchPositionAsync.mockImplementation((async () => ({ remove })) as never);
    expect(await startTracking(MESS, TRIP, USER)).toBe("foreground-only");
    installFakeApi({ [LOCATIONS]: refuse(403) });
    await handleLocations([fixAt()]);
    expect(remove).toHaveBeenCalled();
    expect(await readSession()).toBeNull();
  });

  it("a fix the system still delivers afterwards is not kept or sent, and shuts the orphaned task down", async () => {
    await startBackground();
    installFakeApi({ [LOCATIONS]: refuse(403) });
    await handleLocations([fixAt()]);
    location.stopLocationUpdatesAsync.mockClear();
    const { fake } = installFakeApi({ [LOCATIONS]: { body: { accepted: 1, duplicates: 0 } } });
    await handleLocations([fixAt()]); // the service was still running
    expect(fake).not.toHaveBeenCalled();
    expect(await readSession()).toBeNull();
    expect(location.stopLocationUpdatesAsync).toHaveBeenCalledWith(LOCATION_TASK);
  });

  it("a stop the system refuses once is tried again", async () => {
    await startBackground();
    location.stopLocationUpdatesAsync.mockRejectedValueOnce(new Error("busy") as never);
    await stopTracking();
    expect(location.stopLocationUpdatesAsync).toHaveBeenCalledTimes(2);
  });

  it("automatic restarts stay refused until the partner asks again, and then start clean", async () => {
    await startBackground();
    installFakeApi({ [LOCATIONS]: refuse(403) });
    await handleLocations([fixAt()]);
    location.startLocationUpdatesAsync.mockClear();
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => false);

    expect(await startTracking(MESS, TRIP, USER)).toBe("unauthorized"); // what the screen does by itself
    expect(location.startLocationUpdatesAsync).not.toHaveBeenCalled();
    expect(await readSession()).toBeNull();

    expect(await startTracking(MESS, TRIP, USER, { fresh: true })).toBe("background"); // the button
    const s = await readSession();
    expect(s?.queue.points).toHaveLength(0);
    expect(s?.queue.nextSeq).toBe(0); // nothing inherited from the refused session
    expect(await readRevoked()).toBeNull();
  });
});

describe("a new sign-in never inherits another session", () => {
  const queued = { clientSeq: 0, latitude: 18.5, longitude: 73.8, accuracyM: 5, speedMps: null, headingDeg: null, recordedAt: new Date().toISOString() };

  it("a different account starts a fresh session on the same trip, without the other's queue", async () => {
    await writeSession({ ...newSession(MESS, TRIP, "someone-else"), queue: { nextSeq: 7, points: [queued] } });
    expect(await startTracking(MESS, TRIP, USER)).toBe("background");
    const s = await readSession();
    expect(s?.userId).toBe(USER);
    expect(s?.queue).toEqual({ nextSeq: 0, points: [] });
  });

  it("the same account keeps its own queue across an app restart", async () => {
    await writeSession({ ...newSession(MESS, TRIP, USER), queue: { nextSeq: 7, points: [queued] } });
    await startTracking(MESS, TRIP, USER);
    expect((await readSession())?.queue.points).toHaveLength(1);
  });

  it("a session from an older app version (no account on it) is not inherited either", async () => {
    await writeSession({ ...newSession(MESS, TRIP), userId: undefined, queue: { nextSeq: 7, points: [queued] } });
    await startTracking(MESS, TRIP, USER);
    expect((await readSession())?.queue.points).toHaveLength(0);
  });

  it("signing in discards another account's session and any earlier refusal, so the new account starts clean", async () => {
    await writeSession({ ...newSession(MESS, TRIP, "someone-else"), queue: { nextSeq: 3, points: [queued] } });
    await prepareForSignIn(USER);
    expect(await readSession()).toBeNull();
    expect(location.stopLocationUpdatesAsync).not.toHaveBeenCalled(); // nothing was running in this fake
  });

  it("after a refusal, signing in again lets the same account start a fresh session without any button", async () => {
    await startTracking(MESS, TRIP, USER);
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => true);
    installFakeApi({ [LOCATIONS]: refuse(403) });
    await handleLocations([fix(1)]);
    expect(await readRevoked()).not.toBeNull();

    await prepareForSignIn(USER);
    expect(await readRevoked()).toBeNull();
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => false);
    expect(await startTracking(MESS, TRIP, USER)).toBe("background");
    expect((await readSession())?.queue).toEqual({ nextSeq: 0, points: [] });
  });

  it("keeps the same account's running session when it signs in again", async () => {
    await writeSession({ ...newSession(MESS, TRIP, USER), queue: { nextSeq: 2, points: [queued] } });
    await prepareForSignIn(USER);
    expect((await readSession())?.queue.points).toHaveLength(1);
  });

  it("signing out discards everything, including a refusal marker", async () => {
    await startTracking(MESS, TRIP, USER);
    installFakeApi({ [LOCATIONS]: refuse(403) });
    await handleLocations([fix(1)]);
    await stopForSignOut(50);
    expect(await readSession()).toBeNull();
    expect(await readRevoked()).toBeNull();
  });
});

describe("the pace changes with the partner", () => {
  const at = (ms: number, extra: Record<string, unknown> = {}) => ({ coords: { latitude: 18.5, longitude: 73.8, accuracy: 8, speed: 0, heading: 10, altitude: 0, altitudeAccuracy: 0, ...extra }, timestamp: Date.now() - 600_000 + ms });
  const paces = () => location.startLocationUpdatesAsync.mock.calls.map((c) => (c as unknown as [string, { timeInterval: number; distanceInterval: number }])[1]);

  it("starts fast with no distance filter, slows when the partner has been still, and speeds up when they move", async () => {
    installFakeApi({ [LOCATIONS]: { body: { accepted: 1, duplicates: 0 } } });
    expect(await startTracking(MESS, TRIP, USER)).toBe("background");
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => true);
    expect(paces()[0]).toMatchObject({ timeInterval: 10_000, distanceInterval: 0 });
    await handleLocations([at(0)] as never);
    await handleLocations([at(20_000)] as never);
    expect(location.startLocationUpdatesAsync).toHaveBeenCalledTimes(1);
    await handleLocations([at(60_000)] as never);
    expect(paces().map((p) => p.timeInterval)).toEqual([10_000, 30_000]);
    // Nothing more to change while it stays still.
    await handleLocations([at(90_000)] as never);
    expect(location.startLocationUpdatesAsync).toHaveBeenCalledTimes(2);
    await handleLocations([at(100_000, { speed: 6 })] as never);
    expect(paces().map((p) => p.timeInterval)).toEqual([10_000, 30_000, 10_000]);
  });

  it("keeps collecting at the old pace when the system refuses the change, and tries again on the next fix", async () => {
    installFakeApi({ [LOCATIONS]: { body: { accepted: 1, duplicates: 0 } } });
    await startTracking(MESS, TRIP, USER);
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => true);
    await handleLocations([at(0)] as never);
    location.startLocationUpdatesAsync.mockRejectedValueOnce(new Error("not allowed") as never);
    await handleLocations([at(60_000)] as never);
    expect((await readSession())?.sampling).toMatchObject({ profile: "stationary", applied: "moving" });
    await handleLocations([at(70_000)] as never);
    expect((await readSession())?.sampling).toMatchObject({ profile: "stationary", applied: "stationary" });
  });

  it("a restarted task asks at the pace the session had settled on", async () => {
    installFakeApi({ [LOCATIONS]: { body: { accepted: 1, duplicates: 0 } } });
    await startTracking(MESS, TRIP, USER);
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => true);
    await handleLocations([at(0)] as never);
    await handleLocations([at(60_000)] as never);
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => false);
    location.startLocationUpdatesAsync.mockClear();
    await startTracking(MESS, TRIP, USER);
    expect(paces()[0]!.timeInterval).toBe(30_000);
  });
});

describe("noticing that nothing is collecting", () => {
  it("says so when a session exists but Android ended the background task", async () => {
    await startTracking(MESS, TRIP, USER);
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => true);
    expect(await readTrackingStatus(TRIP)).toMatchObject({ mode: "background", collecting: true });
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => false);
    expect(await readTrackingStatus(TRIP)).toMatchObject({ mode: "foreground-only", collecting: false });
  });
  it("starting again restores the background task and keeps the queue", async () => {
    installFakeApi({ [LOCATIONS]: refuse(503) });
    await startTracking(MESS, TRIP, USER);
    await handleLocations([fix(5)] as never);
    const before = (await readSession())!.queue.points.length;
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => false);
    location.startLocationUpdatesAsync.mockClear();
    expect(await startTracking(MESS, TRIP, USER)).toBe("background");
    expect(location.startLocationUpdatesAsync).toHaveBeenCalledTimes(1);
    expect((await readSession())!.queue.points.length).toBe(before);
  });
});
