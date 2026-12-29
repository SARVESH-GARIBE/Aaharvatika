import { ApiError, api, READ_PHOTO_TIMEOUT_MS, REQUEST_TIMEOUT_MS } from "../api/client";
import { scanReceipt } from "../expenses/expenses.api";
import { scanFailure } from "../expenses/view";
import { JPEG_QUALITY, MAX_EDGE, prepareImage, targetSize } from "../ocr/prepare";
import { manipulator, resetCameraMocks, shot } from "../test/native-mocks";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});
beforeEach(() => resetCameraMocks());

describe("shrinking a photo before it is sent", () => {
  it("scales the long edge to 2000 pixels, whichever way the phone is held", () => {
    expect(targetSize(4000, 3000)).toEqual({ width: MAX_EDGE });
    expect(targetSize(3000, 4000)).toEqual({ height: MAX_EDGE });
    expect(targetSize(8000, 6000)).toEqual({ width: MAX_EDGE });
  });
  it("never enlarges a photo that is already small enough, and ignores sizes it cannot trust", () => {
    expect(targetSize(1600, 1200)).toBeNull();
    expect(targetSize(2000, 2000)).toBeNull();
    expect(targetSize(0, 3000)).toBeNull();
    expect(targetSize(Number.NaN, 3000)).toBeNull();
  });
  it("resizes, compresses to JPEG at 0.8 and returns the text to send", async () => {
    const photo = shot("U0hSSU5L");
    let clock = 1000;
    const prepared = await prepareImage(photo, () => (clock += 250));
    expect(manipulator.calls).toEqual([{ uri: photo.uri, resize: { width: 2000 }, compress: JPEG_QUALITY }]);
    expect(prepared.data).toBe("U0hSSU5L");
    expect(prepared.ms).toBe(250);
  });
  it("leaves the size alone for a small photo but still re-encodes it", async () => {
    await prepareImage(shot("QQ==", 1500, 1000));
    expect(manipulator.calls[0]!.resize).toBeNull();
    expect(manipulator.calls[0]!.compress).toBe(JPEG_QUALITY);
  });
  it("fails loudly when the photo cannot be decoded, rather than sending nothing", async () => {
    manipulator.fail = true;
    await expect(prepareImage(shot("QQ=="))).rejects.toThrow();
  });
});

describe("how long a photo reading may take", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  const hang = () => {
    globalThis.fetch = jest.fn((_url: unknown, init?: RequestInit) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))))) as never;
  };

  it("is longer than the server's own 45 second reading limit (the old 30 seconds gave up on work still being done)", () => {
    expect(READ_PHOTO_TIMEOUT_MS).toBeGreaterThan(45_000);
    expect(REQUEST_TIMEOUT_MS).toBe(30_000);
  });
  it("keeps waiting for a receipt past 30 seconds, and gives up with a clear timeout only at the reading limit", async () => {
    hang();
    let outcome: unknown = "pending";
    void scanReceipt("m1", { mimeType: "image/jpeg", data: "AAAA" }).then(() => (outcome = "ok"), (e) => (outcome = e));
    await jest.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 5_000);
    expect(outcome).toBe("pending");
    await jest.advanceTimersByTimeAsync(READ_PHOTO_TIMEOUT_MS);
    expect(outcome).toBeInstanceOf(ApiError);
    expect((outcome as ApiError).code).toBe("TIMEOUT");
  });
  it("leaves every other request on the ordinary 30 seconds", async () => {
    hang();
    let outcome: unknown = "pending";
    void api("/anything").then(() => (outcome = "ok"), (e) => (outcome = e));
    await jest.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 100);
    expect((outcome as ApiError).code).toBe("TIMEOUT");
  });
});

describe("telling the person why a photo was not read", () => {
  const e = (status: number, code: string) => new ApiError(status, code, "server words");
  it.each([
    [e(0, "TIMEOUT"), /took too long.*Send the same photo again/],
    [e(0, "NETWORK_ERROR"), /could not reach the server.*same photo again/],
    [e(413, "IMAGE_TOO_LARGE"), /too large/],
    [e(400, "INVALID_IMAGE"), /JPEG, PNG, WebP or HEIC/],
    [e(503, "OCR_BUSY"), /busy reading other receipts.*same photo again/],
  ])("%#", (error, message) => expect(scanFailure(error)).toMatch(message));
  it("falls back to the general wording for anything else", () => {
    expect(scanFailure(e(500, "INTERNAL_ERROR"))).toBe("Something went wrong on the server. Please try again.");
    expect(scanFailure(new Error("boom"))).toBeTruthy();
  });
});
