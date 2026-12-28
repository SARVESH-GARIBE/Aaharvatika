import AsyncStorage from "@react-native-async-storage/async-storage";
import { installFakeApi } from "../test/fake-api";
import { flushQueue, recordFixes, setNativeStop } from "./tracking-core";
import { newSession, readRevoked, readSession, writeSession } from "./tracking-store";
import type { RawFix } from "./location-queue";

const TRIP = "11111111-1111-4111-8111-111111111111";
const MESS = "22222222-2222-4222-8222-222222222222";
const PATH = `POST /messes/${MESS}/delivery/my/trips/${TRIP}/locations`;
const now = Date.now();
const raw = (secondsAgo: number): RawFix => ({ latitude: 18.5, longitude: 73.8, accuracy: 10, speed: 4, heading: null, timestamp: now - secondsAgo * 1000 });
const err = (status: number, code = "X") => ({ status, body: { error: { code, message: "m" } } });

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});
beforeEach(async () => {
  await AsyncStorage.clear();
  await writeSession(newSession(MESS, TRIP));
});

describe("recording fixes", () => {
  it("ignores fixes when no trip is being tracked", async () => {
    await AsyncStorage.clear();
    expect(await recordFixes([raw(1)])).toBe(false);
  });
  it("queues them, remembers the newest position and survives a restart (it is read back from storage)", async () => {
    await recordFixes([raw(30), raw(10)]);
    const s = await readSession();
    expect(s?.queue.points).toHaveLength(2);
    expect(s?.lastPosition).toEqual({ latitude: 18.5, longitude: 73.8 });
  });
});

describe("uploading", () => {
  it("sends oldest first in batches of at most 100 and empties the queue", async () => {
    await recordFixes(Array.from({ length: 230 }, (_, i) => raw(300 - i)));
    const sizes: number[] = [];
    installFakeApi({ [PATH]: ({ init }) => (sizes.push(JSON.parse(String(init.body)).points.length), { body: { accepted: 1, duplicates: 0 } }) });
    const r = await flushQueue({ force: true });
    expect(sizes).toEqual([100, 100, 30]);
    expect(r).toMatchObject({ sent: 230, pending: 0, outcome: "ok" });
    expect((await readSession())?.queue.points).toHaveLength(0);
  });

  it("keeps everything when offline, and sends it after the connection returns, with the same clientSeq values", async () => {
    await recordFixes([raw(20), raw(10)]);
    const seqs: number[][] = [];
    globalThis.fetch = jest.fn(async () => {
      throw new TypeError("Network request failed");
    }) as never;
    expect(await flushQueue({ force: true })).toMatchObject({ outcome: "retry-later", pending: 2 });
    expect((await readSession())?.failures).toBe(1);
    installFakeApi({ [PATH]: ({ init }) => (seqs.push(JSON.parse(String(init.body)).points.map((p: { clientSeq: number }) => p.clientSeq)), { body: { accepted: 2, duplicates: 0 } }) });
    expect(await flushQueue({ force: true })).toMatchObject({ outcome: "ok", pending: 0 });
    expect(seqs).toEqual([[0, 1]]);
    expect((await readSession())?.failures).toBe(0);
  });

  it("waits out the backoff instead of hammering a server that is down", async () => {
    await recordFixes([raw(10)]);
    installFakeApi({ [PATH]: err(503) });
    await flushQueue({ force: true });
    const { fake } = installFakeApi({ [PATH]: { body: {} } });
    expect(await flushQueue()).toMatchObject({ outcome: "retry-later" });
    expect(fake).not.toHaveBeenCalled();
  });

  it("drops only a batch the server will never accept (400) so it cannot block later fixes", async () => {
    await recordFixes([raw(10)]);
    installFakeApi({ [PATH]: err(400, "BAD_REQUEST") });
    expect(await flushQueue({ force: true })).toMatchObject({ pending: 0 });
    expect((await readSession())?.queue.points).toHaveLength(0);
  });

  it("stops tracking when the trip is no longer running (409)", async () => {
    await recordFixes([raw(10)]);
    installFakeApi({ [PATH]: err(409, "DELIVERY_STATE") });
    const onStopped = jest.fn(async () => undefined);
    expect(await flushQueue({ force: true, onStopped })).toMatchObject({ outcome: "stopped" });
    expect(onStopped).toHaveBeenCalledWith("trip-ended");
    expect(await readSession()).toBeNull(); // a finished trip leaves nothing queued behind
    expect(await readRevoked()).toBeNull(); // and it is not a refusal
  });

  it("a repeated upload is harmless: the server reports duplicates and the queue still empties", async () => {
    await recordFixes([raw(10)]);
    installFakeApi({ [PATH]: { body: { accepted: 0, duplicates: 1 } } });
    expect(await flushQueue({ force: true })).toMatchObject({ pending: 0 });
  });
});

describe("when the server refuses this account (403)", () => {
  const nativeStop = jest.fn(async () => undefined);
  beforeEach(() => {
    nativeStop.mockClear();
    setNativeStop(nativeStop);
  });

  it.each([403])("%s stops tracking at once, discards the whole queue and never sends it again", async (status) => {
    await recordFixes([raw(30), raw(20), raw(10)]);
    const { fake } = installFakeApi({ [PATH]: err(status, "NOPE") });
    expect(await flushQueue({ force: true })).toMatchObject({ outcome: "unauthorized", pending: 0 });
    expect(fake).toHaveBeenCalledTimes(1); // one refused attempt, no retry, no replay
    expect(nativeStop).toHaveBeenCalledTimes(1); // the phone stops collecting, whoever asked for the flush
    expect(await readSession()).toBeNull(); // queue and position are gone with the session
    expect(await readRevoked()).toMatchObject({ tripId: TRIP });
    // Nothing recorded afterwards is kept, and a later flush has nothing to send.
    expect(await recordFixes([raw(1)])).toBe(false);
    fake.mockClear();
    expect(await flushQueue({ force: true })).toMatchObject({ outcome: "idle" });
    expect(fake).not.toHaveBeenCalled();
  });

  it("a refusal after some batches were already accepted still discards the rest", async () => {
    await recordFixes(Array.from({ length: 150 }, (_, i) => raw(500 - i)));
    let calls = 0;
    installFakeApi({ [PATH]: () => (++calls === 1 ? { body: { accepted: 100, duplicates: 0 } } : err(403)) });
    expect(await flushQueue({ force: true })).toMatchObject({ outcome: "unauthorized", sent: 100, pending: 0 });
    expect(await readSession()).toBeNull();
  });

  it.each([500, 503, 429, 408])("status %s is temporary: tracking continues and the queue is kept", async (status) => {
    await recordFixes([raw(10)]);
    installFakeApi({ [PATH]: err(status) });
    expect(await flushQueue({ force: true })).toMatchObject({ outcome: "retry-later", pending: 1 });
    expect((await readSession())?.queue.points).toHaveLength(1);
    expect(nativeStop).not.toHaveBeenCalled();
    expect(await readRevoked()).toBeNull();
  });

  it("no network is temporary: tracking continues and the queue is kept", async () => {
    await recordFixes([raw(10)]);
    globalThis.fetch = jest.fn(async () => {
      throw new TypeError("Network request failed");
    }) as unknown as typeof fetch;
    expect(await flushQueue({ force: true })).toMatchObject({ outcome: "retry-later", pending: 1 });
    expect((await readSession())?.queue.points).toHaveLength(1);
    expect(nativeStop).not.toHaveBeenCalled();
    expect(await readRevoked()).toBeNull();
  });

  it("a request that times out is temporary: tracking continues and the queue is kept", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
    try {
      await recordFixes([raw(10)]);
      // A server that never answers: the request only ends when the client's own 30 s timer aborts it.
      globalThis.fetch = jest.fn((_url: unknown, init?: RequestInit) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))))) as unknown as typeof fetch;
      const flushing = flushQueue({ force: true });
      await jest.advanceTimersByTimeAsync(31_000);
      expect(await flushing).toMatchObject({ outcome: "retry-later", pending: 1 });
      expect((await readSession())?.queue.points).toHaveLength(1);
      expect(nativeStop).not.toHaveBeenCalled();
      expect(await readRevoked()).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("a long time offline", () => {
  it("keeps the newest positions in order, sends each clientSeq once, and a repeated batch changes nothing", async () => {
    // Three hours of fixes every 10 s: far more than the phone keeps. The newest MAX_QUEUED stay; the oldest go first.
    const fixes = Array.from({ length: 1_080 * 2 }, (_, i) => raw((1_080 * 2 - i) * 5));
    for (let i = 0; i < fixes.length; i += 100) await recordFixes(fixes.slice(i, i + 100));
    const queued = (await readSession())!.queue.points;
    expect(queued.length).toBeLessThanOrEqual(2_000);
    expect(queued.map((p) => p.recordedAt)).toEqual([...queued.map((p) => p.recordedAt)].sort());
    expect(new Set(queued.map((p) => p.clientSeq)).size).toBe(queued.length);
    expect(queued[queued.length - 1]!.recordedAt).toBe(new Date(fixes[fixes.length - 1]!.timestamp).toISOString());

    // The network comes back but the server drops the connection part-way through: nothing is lost or doubled.
    const received = new Map<number, number>();
    let calls = 0;
    globalThis.fetch = jest.fn(async (_url: unknown, init?: { body?: unknown }) => {
      calls += 1;
      if (calls === 4) throw new TypeError("Network request failed");
      for (const p of JSON.parse(String(init?.body)).points as { clientSeq: number }[]) received.set(p.clientSeq, (received.get(p.clientSeq) ?? 0) + 1);
      return { ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), json: async () => ({ accepted: 100, duplicates: 0 }), text: async () => "{}" } as never;
    }) as never;
    const first = await flushQueue({ force: true });
    expect(first.outcome).toBe("retry-later");
    const pending = (await readSession())!.queue.points.length;
    expect(pending).toBe(queued.length - 300);
    const second = await flushQueue({ force: true });
    expect(second).toMatchObject({ outcome: "ok", pending: 0 });
    expect(received.size).toBe(queued.length);
    expect([...received.values()].every((n) => n === 1)).toBe(true);
  });
});
