import { describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/shared/errors/app-error.js";
import type { OcrEngine } from "../../src/modules/expenses/receipt-ocr.js";
import { createFallbackOcr, createGoogleVisionOcr, readingFromVision, VisionError } from "../../src/modules/expenses/receipt-ocr-google.js";

const KEY = "AIzaFAKE-test-key-0000000000000000000";
const sym = (text: string, brk?: string) => ({ text, ...(brk ? { property: { detectedBreak: { type: brk } } } : {}) });
const word = (letters: string[], x: number, y: number, confidence: number, brk: string) => ({
  confidence,
  boundingBox: { vertices: [{ x, y }, { x: x + 40, y }, { x: x + 40, y: y + 12 }, { x, y: y + 12 }] },
  symbols: letters.map((l, i) => sym(l, i === letters.length - 1 ? brk : undefined)),
});
const body = {
  responses: [
    {
      fullTextAnnotation: {
        text: "Total 120\nThank you\n",
        pages: [{ blocks: [{ paragraphs: [{ words: [word(["T", "o", "t", "a", "l"], 10, 10, 0.98, "SPACE"), word(["1", "2", "0"], 60, 10, 0.91, "EOL_SURE_SPACE"), word(["T", "h", "a", "n", "k"], 10, 30, 0.5, "SPACE"), word(["y", "o", "u"], 60, 30, 0.7, "LINE_BREAK")] }] }] }],
      },
    },
  ],
};
const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

describe("readingFromVision", () => {
  it("builds text, lines, words with boxes and a 0-100 confidence", () => {
    const r = readingFromVision(body);
    expect(r.text).toBe("Total 120\nThank you");
    expect(r.lines?.map((l) => l.words.map((w) => w.text))).toEqual([["Total", "120"], ["Thank", "you"]]);
    expect(r.words?.[1]).toMatchObject({ text: "120", confidence: 91, x0: 60, y0: 10, x1: 100, y1: 22 });
    expect(r.confidence).toBe(Math.round((98 + 91 + 50 + 70) / 4));
  });
  it("joins an item and its price that Google put in different blocks into one row", () => {
    const w = (t: string, x: number, y: number) => word([...t], x, y, 0.95, "SPACE");
    const r = readingFromVision({ responses: [{ fullTextAnnotation: { text: "", pages: [{ blocks: [{ paragraphs: [{ words: [w("Rice", 10, 100), w("Dal", 10, 150)] }] }, { paragraphs: [{ words: [w("1250.00", 400, 102), w("1100.00", 400, 149)] }] }] }] } }] });
    expect(r.text).toBe("Rice 1250.00\nDal 1100.00");
    expect(r.lines).toHaveLength(2);
  });
  it("treats a photo with no text as an empty reading", () => {
    expect(readingFromVision({ responses: [{}] })).toEqual({ text: "", confidence: 0, lines: [], words: [] });
  });
});

describe("Google Vision engine", () => {
  it("sends the key only as a header, never in the URL, and asks for document text", async () => {
    const f = vi.fn(async () => ok(body));
    await createGoogleVisionOcr({ apiKey: KEY, fetchImpl: f as never }).recognize(Buffer.from("img"));
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).not.toContain("key=");
    expect(url).not.toContain(KEY);
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe(KEY);
    expect(JSON.parse(init.body as string).requests[0].features[0].type).toBe("DOCUMENT_TEXT_DETECTION");
  });
  it("asks Google once for repeated reads of the same photo, but not for a different one", async () => {
    const f = vi.fn(async () => ok(body));
    const e = createGoogleVisionOcr({ apiKey: KEY, fetchImpl: f as never });
    await e.recognize(Buffer.from("a"), { pageMode: "auto" });
    await e.recognize(Buffer.from("a"), { pageMode: "sparse", keepSpaces: true });
    await e.recognize(Buffer.from("b"));
    expect(f).toHaveBeenCalledTimes(2);
  });
  it("does not remember a failure", async () => {
    const f = vi.fn().mockResolvedValueOnce(new Response("{}", { status: 503 })).mockResolvedValueOnce(ok(body));
    const e = createGoogleVisionOcr({ apiKey: KEY, fetchImpl: f as never });
    await expect(e.recognize(Buffer.from("a"))).rejects.toBeInstanceOf(VisionError);
    expect((await e.recognize(Buffer.from("a"))).text).toContain("Total");
  });
  it("reports Google's status word but never the response body or the key", async () => {
    const f = async () => new Response(JSON.stringify({ error: { status: "PERMISSION_DENIED", message: `key ${KEY} bad` } }), { status: 403 });
    const err = await createGoogleVisionOcr({ apiKey: KEY, fetchImpl: f as never }).recognize(Buffer.from("a")).catch((e: Error) => e);
    expect((err as Error).message).toBe("Google Vision request failed with status 403 (PERMISSION_DENIED)");
    expect((err as Error).message).not.toContain(KEY);
  });
  it("refuses a photo over the size limit without calling Google", async () => {
    const f = vi.fn();
    await expect(createGoogleVisionOcr({ apiKey: KEY, fetchImpl: f as never }).recognize(Buffer.alloc(10 * 1024 * 1024 + 1))).rejects.toThrow(/too large/);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("fallback to the local reader", () => {
  const local: OcrEngine = { recognize: vi.fn(async () => ({ text: "local", confidence: 80 })) };
  const failing = (e: unknown): OcrEngine => ({ recognize: vi.fn(async () => { throw e; }) });

  it("uses Google when it answers, and an empty answer is not retried locally", async () => {
    const google: OcrEngine = { recognize: vi.fn(async () => ({ text: "", confidence: 0 })) };
    const r = await createFallbackOcr(google, local).recognize(Buffer.from("a"));
    expect(r.text).toBe("");
  });
  it("falls back when Google fails, and backs off after a persistent refusal", async () => {
    let t = 0;
    const google = failing(new VisionError(403, "PERMISSION_DENIED"));
    const e = createFallbackOcr(google, local, { now: () => t, pauseMs: 1000 });
    expect((await e.recognize(Buffer.from("a"))).text).toBe("local");
    await e.recognize(Buffer.from("a"));
    expect(google.recognize).toHaveBeenCalledTimes(1);
    t = 2000;
    await e.recognize(Buffer.from("a"));
    expect(google.recognize).toHaveBeenCalledTimes(2);
  });
  it("keeps trying Google after a one-off failure", async () => {
    const google = failing(new VisionError(503));
    const e = createFallbackOcr(google, local);
    await e.recognize(Buffer.from("a"));
    await e.recognize(Buffer.from("a"));
    expect(google.recognize).toHaveBeenCalledTimes(2);
  });
  it("passes a deliberate refusal (too many reads) through instead of hiding it", async () => {
    await expect(createFallbackOcr(failing(new AppError(503, "OCR_BUSY", "busy")), local).recognize(Buffer.from("a"))).rejects.toMatchObject({ code: "OCR_BUSY" });
  });
});
