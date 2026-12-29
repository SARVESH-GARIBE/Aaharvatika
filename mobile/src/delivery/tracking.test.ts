import AsyncStorage from "@react-native-async-storage/async-storage";
import { installFakeApi } from "../test/fake-api";
import { location, resetLocationMocks } from "../test/native-mocks";
import { describeMode, handleLocations, isStaleFix, LOCATION_TASK, readTrackingStatus, startTracking, stopTracking } from "./tracking";
import { readSession } from "./tracking-store";

const TRIP = "t1";
const MESS = "m1";
const fix = (secondsAgo = 0) => ({ coords: { latitude: 18.5, longitude: 73.8, accuracy: 8, speed: 3, heading: 10, altitude: 0, altitudeAccuracy: 0 }, timestamp: Date.now() - secondsAgo * 1000 });

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});
beforeEach(async () => {
  await AsyncStorage.clear();
  resetLocationMocks();
});

describe("starting tracking", () => {
  it("uses the location foreground service (with its notification) on 'while using the app' alone, and never touches background permission", async () => {
    expect(await startTracking(MESS, TRIP)).toBe("background");
    const [task, options] = location.startLocationUpdatesAsync.mock.calls[0] as unknown as [string, { foregroundService: { notificationTitle: string } }];
    expect(task).toBe(LOCATION_TASK);
    expect(options.foregroundService.notificationTitle).toBeTruthy();
    expect(location.watchPositionAsync).not.toHaveBeenCalled();
    // The manifest has no ACCESS_BACKGROUND_LOCATION, so expo-location would throw if these were called.
    expect(location.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
    expect(location.getBackgroundPermissionsAsync).not.toHaveBeenCalled();
  });
  it("starts the foreground service even when a background grant would have been refused (it is never asked for)", async () => {
    location.getBackgroundPermissionsAsync.mockImplementation(async () => ({ granted: false }));
    location.requestBackgroundPermissionsAsync.mockImplementation(async () => ({ granted: false }));
    expect(await startTracking(MESS, TRIP)).toBe("background");
    expect(location.startLocationUpdatesAsync).toHaveBeenCalled();
  });
  it("asks for 'while using the app' only", async () => {
    location.getForegroundPermissionsAsync.mockImplementation(async () => ({ granted: false, canAskAgain: true }));
    await startTracking(MESS, TRIP);
    expect(location.requestForegroundPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(location.requestBackgroundPermissionsAsync).not.toHaveBeenCalled();
  });
  it("falls back to foreground-only when the system refuses to start the background service", async () => {
    location.startLocationUpdatesAsync.mockRejectedValueOnce(new Error("not allowed") as never);
    expect(await startTracking(MESS, TRIP)).toBe("foreground-only");
  });
  it("reports denied when the partner refuses location, and tracks nothing", async () => {
    location.getForegroundPermissionsAsync.mockImplementation(async () => ({ granted: false, canAskAgain: true }));
    location.requestForegroundPermissionsAsync.mockImplementation(async () => ({ granted: false, canAskAgain: false }));
    expect(await startTracking(MESS, TRIP)).toBe("denied");
    expect(await readSession()).toBeNull();
  });
  it("reports services-off when GPS is switched off", async () => {
    location.hasServicesEnabledAsync.mockImplementation(async () => false);
    expect(await startTracking(MESS, TRIP)).toBe("services-off");
  });
  it("keeps the queue of the same trip across a restart, and starts clean for another trip", async () => {
    await startTracking(MESS, TRIP);
    installFakeApi({ [`POST /messes/${MESS}/delivery/my/trips/${TRIP}/locations`]: { status: 503, body: { error: { code: "X", message: "down" } } } });
    await handleLocations([fix(5)] as never);
    expect((await readSession())?.queue.points.length).toBeGreaterThan(0);
    await startTracking(MESS, TRIP);
    expect((await readSession())?.queue.nextSeq).toBe(1);
    await startTracking(MESS, "other");
    expect((await readSession())?.queue.nextSeq).toBe(0);
  });
});

describe("while tracking", () => {
  it("queues a fix and uploads it", async () => {
    await startTracking(MESS, TRIP);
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
    await startTracking(MESS, TRIP);
    location.getForegroundPermissionsAsync.mockImplementation(async () => ({ granted: false, canAskAgain: true }));
    expect((await readTrackingStatus(TRIP)).mode).toBe("denied");
  });
  it("reports 'background' only when the system really has the task running", async () => {
    await startTracking(MESS, TRIP);
    expect((await readTrackingStatus(TRIP)).mode).toBe("foreground-only");
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => true);
    expect((await readTrackingStatus(TRIP)).mode).toBe("background");
  });
  it("is off for a trip other than the tracked one", async () => {
    await startTracking(MESS, TRIP);
    expect((await readTrackingStatus("other")).mode).toBe("off");
  });
  it("stopping clears the session", async () => {
    await startTracking(MESS, TRIP);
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

describe("the one-time notification question (Android 13+)", () => {
  const rn = jest.requireActual("react-native") as { Platform: { OS: string; Version: number | string }; PermissionsAndroid: { check: jest.Mock; request: jest.Mock } };
  const Platform = rn.Platform;
  const original = { os: Platform.OS, version: Platform.Version };
  afterEach(() => {
    Platform.OS = original.os;
    Platform.Version = original.version;
    jest.restoreAllMocks();
  });
  const stub = (granted: boolean) => {
    Platform.OS = "android";
    Platform.Version = 34;
    const check = jest.spyOn(rn.PermissionsAndroid, "check").mockResolvedValue(granted);
    const request = jest.spyOn(rn.PermissionsAndroid, "request").mockResolvedValue("denied" as never);
    return { check, request };
  };

  it("is asked when the partner starts sharing, once, and a refusal does not stop tracking", async () => {
    const { request } = stub(false);
    expect(await startTracking(MESS, TRIP, { fresh: true })).toBe("background");
    expect(request).toHaveBeenCalledWith("android.permission.POST_NOTIFICATIONS");
  });
  it("is not asked again when already allowed", async () => {
    const { request } = stub(true);
    await startTracking(MESS, TRIP, { fresh: true });
    expect(request).not.toHaveBeenCalled();
  });
  it("is never asked on an automatic restart", async () => {
    const { check, request } = stub(false);
    await startTracking(MESS, TRIP);
    expect(check).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });
});
