import AsyncStorage from "@react-native-async-storage/async-storage";
import { installFakeApi } from "../test/fake-api";
import { flushQueue, recordFixes } from "./tracking-core";
import { newSession, readSession, writeSession } from "./tracking-store";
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

  it("keeps the queue and asks for a sign-in on 401", async () => {
    await recordFixes([raw(10)]);
    installFakeApi({ [PATH]: err(401, "UNAUTHENTICATED") });
    expect(await flushQueue({ force: true })).toMatchObject({ outcome: "needs-login", pending: 1 });
    expect((await readSession())?.needsLogin).toBe(true);
    installFakeApi({ [PATH]: { body: { accepted: 1, duplicates: 0 } } });
    expect(await flushQueue({ force: true })).toMatchObject({ outcome: "ok", pending: 0 });
    expect((await readSession())?.needsLogin).toBe(false);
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
    expect(onStopped).toHaveBeenCalled();
  });

  it("a repeated upload is harmless: the server reports duplicates and the queue still empties", async () => {
    await recordFixes([raw(10)]);
    installFakeApi({ [PATH]: { body: { accepted: 0, duplicates: 1 } } });
    expect(await flushQueue({ force: true })).toMatchObject({ pending: 0 });
  });
});
