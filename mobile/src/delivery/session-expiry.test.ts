import AsyncStorage from "@react-native-async-storage/async-storage";
import { installFakeApi } from "../test/fake-api";
import { location, resetLocationMocks } from "../test/native-mocks";
import { EXPIRED_COLLECT_MS, EXPIRED_PROBE_MS, type RawFix } from "./location-queue";
import { describeMode, handleLocations, prepareForSignIn, readTrackingStatus, startTracking, stopForSignOut } from "./tracking";
import { flushQueue, recordFixes, resumeAfterSignIn, setNativeStop } from "./tracking-core";
import { newSession, readRevoked, readSession, writeSession } from "./tracking-store";

/**
 * A session that ends while a trip runs (401) must cost the partner nothing: the saved positions stay on the phone, say
 * so on screen, and go up in their original order once THE SAME account signs in again. These run in jest with a fake
 * server and fake location module. They prove the logic, NOT how Android behaves with the screen off.
 */
const TRIP = "t1";
const MESS = "m1";
const USER = "u1";
const PATH = `POST /messes/${MESS}/delivery/my/trips/${TRIP}/locations`;
const now = Date.now();
const raw = (secondsAgo: number): RawFix => ({ latitude: 18.5, longitude: 73.8, accuracy: 10, speed: 4, heading: null, timestamp: now - secondsAgo * 1000 });
const gone = { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "Sign in" } } };
const nativeStop = jest.fn(async () => undefined);
const fixAt = (secondsAgo = 0) => ({ coords: { latitude: 18.5, longitude: 73.8, accuracy: 8, speed: 3, heading: 10, altitude: 0, altitudeAccuracy: 0 }, timestamp: Date.now() - secondsAgo * 1000 }) as never;

/** The clientSeq of every point a fake server received, in the order received. */
function recordingServer(answer: () => unknown = () => ({ body: { accepted: 1, duplicates: 0 } })) {
  const seqs: number[] = [];
  const api = installFakeApi({
    [PATH]: ({ init }: { init: { body?: unknown } }) => {
      const r = answer() as { status?: number } | undefined;
      if (!r || !r.status || r.status < 400) for (const p of JSON.parse(String(init.body)).points) seqs.push(p.clientSeq);
      return r as never;
    },
  });
  return { seqs, ...api };
}

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});
beforeEach(async () => {
  await AsyncStorage.clear();
  resetLocationMocks();
  nativeStop.mockClear();
  setNativeStop(nativeStop);
  await writeSession(newSession(MESS, TRIP, USER));
});

describe("a 401 while uploading", () => {
  it("keeps every queued position, marks the session expired, and does not stop the phone collecting", async () => {
    await recordFixes([raw(30), raw(20), raw(10)]);
    installFakeApi({ [PATH]: gone });
    expect(await flushQueue({ force: true })).toMatchObject({ outcome: "session-expired", pending: 3 });
    const s = await readSession();
    expect(s?.queue.points.map((p) => p.clientSeq)).toEqual([0, 1, 2]);
    expect(s?.authExpiredAt).toEqual(expect.any(Number));
    expect(nativeStop).not.toHaveBeenCalled();
    expect(await readRevoked()).toBeNull(); // not a refusal: nothing is "revoked"
  });

  it("a 403 still discards everything (a different case: this account may not share)", async () => {
    await recordFixes([raw(10)]);
    installFakeApi({ [PATH]: { status: 403, body: { error: { code: "FORBIDDEN", message: "no" } } } });
    expect(await flushQueue({ force: true })).toMatchObject({ outcome: "unauthorized", pending: 0 });
    expect(await readSession()).toBeNull();
  });

  it("a 401 after some batches were accepted keeps only the part that was not sent", async () => {
    await recordFixes(Array.from({ length: 150 }, (_, i) => raw(500 - i)));
    let calls = 0;
    installFakeApi({ [PATH]: () => (++calls === 1 ? { body: { accepted: 100, duplicates: 0 } } : gone) });
    expect(await flushQueue({ force: true })).toMatchObject({ outcome: "session-expired", sent: 100, pending: 50 });
    expect((await readSession())?.queue.points[0]?.clientSeq).toBe(100);
  });

  it("keeps collecting while expired, and new positions join the queue in order with fresh sequence numbers", async () => {
    await recordFixes([raw(30), raw(20)]);
    installFakeApi({ [PATH]: gone });
    await flushQueue({ force: true });
    await recordFixes([raw(10), raw(5)]);
    expect((await readSession())?.queue.points.map((p) => p.clientSeq)).toEqual([0, 1, 2, 3]);
  });
});

describe("while expired, the phone does not hammer the server", () => {
  it("makes no request on ordinary fixes until the probe interval has passed, then one quiet attempt", async () => {
    await recordFixes([raw(30)]);
    const { fake } = installFakeApi({ [PATH]: gone });
    const t0 = Date.now();
    await flushQueue({ force: true, now: () => t0 });
    expect(fake).toHaveBeenCalledTimes(1);
    await recordFixes([raw(5)]);
    expect(await flushQueue({ now: () => t0 + 60_000 })).toMatchObject({ outcome: "session-expired" });
    expect(fake).toHaveBeenCalledTimes(1); // nothing sent for a minute
    await flushQueue({ now: () => t0 + EXPIRED_PROBE_MS + 1 });
    expect(fake).toHaveBeenCalledTimes(2); // one probe
  });

  it("a probe that succeeds (the session was fine after all) uploads the queue and lifts the mark by itself", async () => {
    await recordFixes([raw(30), raw(20)]);
    installFakeApi({ [PATH]: gone });
    const t0 = Date.now();
    await flushQueue({ force: true, now: () => t0 });
    const server = recordingServer();
    expect(await flushQueue({ now: () => t0 + EXPIRED_PROBE_MS + 1 })).toMatchObject({ outcome: "ok", pending: 0 });
    expect(server.seqs).toEqual([0, 1]);
    expect((await readSession())?.authExpiredAt).toBeNull();
  });
});

describe("signing in again", () => {
  it("the same account: the saved positions go up once each, oldest first, then nothing is left", async () => {
    await recordFixes([raw(40), raw(30), raw(20)]);
    installFakeApi({ [PATH]: gone });
    await flushQueue({ force: true });
    await recordFixes([raw(10)]);

    const server = recordingServer();
    await prepareForSignIn(USER);
    await waitForQueueEmpty();
    expect(server.seqs).toEqual([0, 1, 2, 3]); // in order, none twice
    const s = await readSession();
    expect(s?.authExpiredAt).toBeNull();
    expect(s?.queue.points).toEqual([]);
    expect(s?.queue.nextSeq).toBe(4); // the counter carries on: a later fix never reuses a number
  });

  it("a position retried after a lost answer is not stored twice (the server de-duplicates by clientSeq)", async () => {
    await recordFixes([raw(20), raw(10)]);
    let calls = 0;
    // The first attempt is accepted by the server but the answer is lost: the phone retries the same batch.
    const received: number[] = [];
    installFakeApi({
      [PATH]: ({ init }: { init: { body?: unknown } }) => {
        for (const p of JSON.parse(String(init.body)).points) received.push(p.clientSeq);
        return ++calls === 1 ? { status: 503, body: { error: { code: "X", message: "m" } } } : { body: { accepted: 0, duplicates: 2 } };
      },
    } as never);
    await flushQueue({ force: true });
    await flushQueue({ force: true });
    expect(received).toEqual([0, 1, 0, 1]); // the same numbers both times: that is what makes the retry harmless
    expect((await readSession())?.queue.points).toEqual([]);
  });

  it("a different account never uploads the saved positions: the session is discarded, nothing is sent", async () => {
    await recordFixes([raw(20), raw(10)]);
    installFakeApi({ [PATH]: gone });
    await flushQueue({ force: true });
    const { fake } = installFakeApi({ [PATH]: { body: { accepted: 2, duplicates: 0 } } });
    await prepareForSignIn("someone-else");
    await new Promise((r) => setTimeout(r, 20));
    expect(await readSession()).toBeNull();
    expect(fake).not.toHaveBeenCalled();
  });

  it("resumeAfterSignIn lifts the mark only for the account the queue belongs to", async () => {
    await recordFixes([raw(10)]);
    installFakeApi({ [PATH]: gone });
    await flushQueue({ force: true });
    expect(await resumeAfterSignIn("someone-else")).toBe(false);
    expect((await readSession())?.authExpiredAt).toEqual(expect.any(Number));
    expect(await resumeAfterSignIn(USER)).toBe(true);
    expect((await readSession())?.authExpiredAt).toBeNull();
    expect((await readSession())?.queue.points).toHaveLength(1);
  });

  it("the partner pressing 'Share my location' on a running trip keeps the queue and lets the next upload test the session", async () => {
    await recordFixes([raw(10)]);
    installFakeApi({ [PATH]: gone });
    await flushQueue({ force: true });
    expect(await startTracking(MESS, TRIP, USER, { fresh: true })).toBe("background");
    const s = await readSession();
    expect(s?.authExpiredAt).toBeNull();
    expect(s?.queue.points).toHaveLength(1);
  });
});

describe("signing out and switching accounts", () => {
  it("signing out while expired discards the queue and the session for good (one bounded attempt, no retry loop)", async () => {
    await recordFixes([raw(20), raw(10)]);
    installFakeApi({ [PATH]: gone });
    await flushQueue({ force: true });
    await stopForSignOut(50);
    expect(await readSession()).toBeNull();
    expect(await readRevoked()).toBeNull();
  });

  it("a new session for another account on the same trip starts empty, not with the expired queue", async () => {
    await recordFixes([raw(10)]);
    installFakeApi({ [PATH]: gone });
    await flushQueue({ force: true });
    await startTracking(MESS, TRIP, "someone-else");
    const s = await readSession();
    expect(s?.userId).toBe("someone-else");
    expect(s?.queue).toEqual({ nextSeq: 0, points: [] });
    expect(s?.authExpiredAt ?? null).toBeNull();
  });
});

describe("what the partner is told, and how long the phone keeps collecting", () => {
  it("through the background task: tracking keeps running and the screen says to sign in again", async () => {
    await startTracking(MESS, TRIP, USER);
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => true);
    installFakeApi({ [PATH]: gone });
    await handleLocations([fixAt(2)]);
    expect(location.stopLocationUpdatesAsync).not.toHaveBeenCalled();
    const status = await readTrackingStatus(TRIP);
    expect(status).toMatchObject({ mode: "session-expired", pending: 1 });
    expect(describeMode("session-expired")).toMatchObject({ tone: "danger", text: expect.stringMatching(/sign in again/i) });
  });

  it("after the collection limit the phone stops collecting but still keeps what it has", async () => {
    await startTracking(MESS, TRIP, USER);
    location.hasStartedLocationUpdatesAsync.mockImplementation(async () => true);
    installFakeApi({ [PATH]: gone });
    await handleLocations([fixAt(2)]);
    const s = (await readSession())!;
    await writeSession({ ...s, authExpiredAt: Date.now() - EXPIRED_COLLECT_MS - 1000 });
    await handleLocations([fixAt(1)]);
    expect(location.stopLocationUpdatesAsync).toHaveBeenCalled();
    expect((await readSession())?.queue.points.length).toBeGreaterThan(0);
  });
});

async function waitForQueueEmpty() {
  for (let i = 0; i < 100; i++) {
    const s = await readSession();
    if (s && s.queue.points.length === 0 && !s.authExpiredAt) return;
    await new Promise((r) => setTimeout(r, 10));
  }
}
