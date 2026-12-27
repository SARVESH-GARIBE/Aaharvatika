import { ack, emptyQueue, enqueue, MAX_AGE_MS, MAX_QUEUED, nextBatch, retryDelayMs, toFix, verdictFor, type RawFix } from "./location-queue";

const NOW = Date.parse("2027-01-15T10:00:00.000Z");
const raw = (secondsAgo: number, extra: Partial<RawFix> = {}): RawFix => ({ latitude: 18.5, longitude: 73.8, accuracy: 10, speed: 4, heading: 90, timestamp: NOW - secondsAgo * 1000, ...extra });

describe("toFix", () => {
  it("maps a good fix", () => expect(toFix(raw(0), 3)).toEqual({ clientSeq: 3, latitude: 18.5, longitude: 73.8, accuracyM: 10, speedMps: 4, headingDeg: 90, recordedAt: "2027-01-15T10:00:00.000Z" }));
  it("turns unknown speed/heading (-1) into null instead of sending an invalid value", () => {
    expect(toFix(raw(0, { speed: -1, heading: -1 }), 0)).toMatchObject({ speedMps: null, headingDeg: null });
  });
  it("refuses impossible coordinates, NaN and fixes the server would refuse for accuracy", () => {
    expect(toFix(raw(0, { latitude: 91 }), 0)).toBeNull();
    expect(toFix(raw(0, { longitude: NaN }), 0)).toBeNull();
    expect(toFix(raw(0, { accuracy: 501 }), 0)).toBeNull();
    expect(toFix(raw(0, { timestamp: NaN }), 0)).toBeNull();
  });
  it("keeps a fix with unknown accuracy", () => expect(toFix(raw(0, { accuracy: null }), 0)?.accuracyM).toBeNull());
});

describe("enqueue", () => {
  it("numbers fixes upward and orders them by time even if delivered out of order", () => {
    const q = enqueue(emptyQueue(), [raw(5), raw(20), raw(10)], NOW);
    expect(q.points.map((p) => p.recordedAt)).toEqual(["2027-01-15T09:59:40.000Z", "2027-01-15T09:59:50.000Z", "2027-01-15T09:59:55.000Z"]);
    expect(q.nextSeq).toBe(3);
    expect(new Set(q.points.map((p) => p.clientSeq)).size).toBe(3);
  });
  it("drops a fix the OS delivered twice, also across calls", () => {
    let q = enqueue(emptyQueue(), [raw(5), raw(5)], NOW);
    expect(q.points).toHaveLength(1);
    q = enqueue(q, [raw(5)], NOW);
    expect(q.points).toHaveLength(1);
    expect(q.nextSeq).toBe(1);
  });
  it("does not change the state it was given", () => {
    const q0 = emptyQueue();
    enqueue(q0, [raw(1)], NOW);
    expect(q0).toEqual({ nextSeq: 0, points: [] });
  });
  it("forgets fixes older than the age limit", () => {
    const q = enqueue(emptyQueue(), [raw(MAX_AGE_MS / 1000 + 60), raw(1)], NOW);
    expect(q.points).toHaveLength(1);
  });
  it("keeps the newest when the queue is full", () => {
    const many = Array.from({ length: MAX_QUEUED + 50 }, (_, i) => raw(MAX_QUEUED + 50 - i));
    const q = enqueue(emptyQueue(), many, NOW);
    expect(q.points).toHaveLength(MAX_QUEUED);
    expect(q.points.at(-1)?.recordedAt).toBe(new Date(NOW - 1000).toISOString());
  });
});

describe("batches", () => {
  const q = enqueue(emptyQueue(), Array.from({ length: 250 }, (_, i) => raw(300 - i)), NOW);
  it("sends at most 100, oldest first", () => {
    const b = nextBatch(q);
    expect(b).toHaveLength(100);
    expect((b[0]?.recordedAt ?? "") < (b[99]?.recordedAt ?? "")).toBe(true);
  });
  it("removes only what was acknowledged", () => {
    const left = ack(q, nextBatch(q));
    expect(left.points).toHaveLength(150);
    expect(left.nextSeq).toBe(250);
  });
});

describe("retry", () => {
  it("backs off 5s, 10s, 20s ... up to 2 minutes", () => {
    expect([1, 2, 3, 4, 5, 6, 20].map(retryDelayMs)).toEqual([5000, 10000, 20000, 40000, 80000, 120000, 120000]);
  });
  it.each([
    [null, "retry"],
    [500, "retry"],
    [503, "retry"],
    [429, "retry"],
    [408, "retry"],
    [401, "session-expired"],
    [403, "unauthorized"],
    [409, "stop-tracking"],
    [400, "drop-batch"],
    [422, "drop-batch"],
  ])("status %s -> %s", (status, verdict) => expect(verdictFor(status)).toBe(verdict));
});
