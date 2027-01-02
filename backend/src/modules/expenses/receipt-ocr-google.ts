/**
 * Google Cloud Vision text reading (DOCUMENT_TEXT_DETECTION) behind the same OcrEngine interface as the local
 * Tesseract engine, so receipts, payment proofs and register photos all use it with no other change.
 *
 * - The key is sent only as the `x-goog-api-key` header (never in a URL, so it cannot reach a log) and is never
 *   returned or logged. Errors carry Google's status word (for example PERMISSION_DENIED), never a response body.
 * - The photo itself is sent to Google. The server keeps using the local engine when this one is off or failing.
 * - Vision has no page-segmentation modes, so the register reader's repeated attempts at one image would be billed
 *   again for an identical answer: a small, short-lived cache keyed by the image's hash answers those from memory.
 */
import { createHash } from "node:crypto";
import type { Logger } from "pino";
import { AppError } from "../../shared/errors/app-error.js";
import type { OcrLine } from "./receipt-checks.js";
import type { OcrBox, OcrEngine, OcrReading } from "./receipt-ocr.js";

const ENDPOINT = "https://vision.googleapis.com/v1/images:annotate";
/** Vision refuses a request body over 20 MB (the image is sent base64, a third larger than the file). */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

interface Vertex {
  x?: number;
  y?: number;
}
interface VisionWord {
  confidence?: number;
  boundingBox?: { vertices?: Vertex[] };
  symbols?: { text?: string; property?: { detectedBreak?: { type?: string } } }[];
}
interface VisionResponse {
  responses?: { fullTextAnnotation?: { text?: string; pages?: { blocks?: { paragraphs?: { words?: VisionWord[] }[] }[] }[] }; error?: { code?: number; status?: string } }[];
  error?: { code?: number; status?: string };
}

const clamp = (n: number) => Math.max(0, Math.min(100, n));

/**
 * Google's reading, in the shape the receipt, payment and register code already understands. Exported for tests.
 * Google groups text into blocks, so the name of an item and its price (a column apart) often arrive as separate
 * paragraphs. The receipt rules read "name  price" on one line, so the rows are rebuilt from where each word sits:
 * words whose middles are on the same horizontal band are one row, read left to right.
 */
export function readingFromVision(body: VisionResponse): OcrReading {
  const full = body.responses?.[0]?.fullTextAnnotation;
  if (!full?.pages?.length) return { text: "", confidence: 0, lines: [], words: [] };
  const all: OcrBox[] = [];
  for (const page of full.pages) {
    for (const block of page.blocks ?? []) {
      for (const paragraph of block.paragraphs ?? []) {
        for (const w of paragraph.words ?? []) {
          const text = (w.symbols ?? []).map((sy) => sy.text ?? "").join("");
          if (!text) continue;
          const xs = (w.boundingBox?.vertices ?? []).map((v) => v.x ?? 0);
          const ys = (w.boundingBox?.vertices ?? []).map((v) => v.y ?? 0);
          all.push({ text, confidence: clamp(Math.round((w.confidence ?? 0) * 100)), x0: xs.length ? Math.min(...xs) : 0, y0: ys.length ? Math.min(...ys) : 0, x1: xs.length ? Math.max(...xs) : 0, y1: ys.length ? Math.max(...ys) : 0 });
        }
      }
    }
  }
  if (all.length === 0) return { text: "", confidence: 0, lines: [], words: [] };
  const middle = (w: OcrBox) => (w.y0 + w.y1) / 2;
  const height = (w: OcrBox) => Math.max(1, w.y1 - w.y0);
  const rows: { mid: number; h: number; words: OcrBox[] }[] = [];
  for (const w of [...all].sort((p, q) => middle(p) - middle(q))) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(middle(w) - row.mid) <= 0.5 * Math.min(height(w), row.h)) {
      row.words.push(w);
      row.mid = row.words.reduce((n, x) => n + middle(x), 0) / row.words.length;
      row.h = Math.min(row.h, height(w));
    } else rows.push({ mid: middle(w), h: height(w), words: [w] });
  }
  const ordered = rows.map((r) => r.words.sort((p, q) => p.x0 - q.x0));
  const words = ordered.flat();
  return {
    text: ordered.map((r) => r.map((w) => w.text).join(" ")).join("\n"),
    confidence: Math.round(words.reduce((n, w) => n + w.confidence, 0) / words.length),
    lines: ordered.map((r) => ({ words: r.map((w) => ({ text: w.text, confidence: w.confidence })) })),
    words,
  };
}

export function createGoogleVisionOcr(options: { apiKey: string; timeoutMs?: number; fetchImpl?: typeof fetch; cacheSize?: number; cacheMs?: number; now?: () => number }): OcrEngine {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const doFetch = options.fetchImpl ?? fetch;
  const cacheSize = options.cacheSize ?? 8;
  const cacheMs = options.cacheMs ?? 60_000;
  const now = options.now ?? Date.now;
  const cache = new Map<string, { at: number; reading: Promise<OcrReading> }>();

  async function ask(image: Buffer): Promise<OcrReading> {
    if (image.length > MAX_IMAGE_BYTES) throw new Error("The photo is too large for Google Vision");
    const response = await doFetch(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": options.apiKey },
      body: JSON.stringify({ requests: [{ image: { content: image.toString("base64") }, features: [{ type: "DOCUMENT_TEXT_DETECTION" }] }] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      // Google's own status word says why (API not enabled, billing off, key restricted, quota); the body is never kept.
      const status = await response
        .json()
        .then((b: VisionResponse) => b.error?.status)
        .catch(() => undefined);
      throw new VisionError(response.status, status);
    }
    const body = (await response.json()) as VisionResponse;
    const failure = body.responses?.[0]?.error;
    if (failure) throw new VisionError(failure.code ?? 400, failure.status);
    return readingFromVision(body);
  }

  return {
    recognize(image) {
      const key = createHash("sha256").update(image).digest("hex");
      const t = now();
      for (const [k, v] of cache) if (t - v.at > cacheMs) cache.delete(k);
      const hit = cache.get(key);
      if (hit) return hit.reading;
      const reading = ask(image);
      cache.set(key, { at: t, reading });
      // A failure is never remembered: the next call tries again.
      reading.catch(() => cache.delete(key));
      while (cache.size > cacheSize) cache.delete(cache.keys().next().value as string);
      return reading;
    },
  };
}

/** A refusal or failure from Google. Carries the HTTP status and Google's status word only. */
export class VisionError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly googleStatus?: string,
  ) {
    super(`Google Vision request failed with status ${httpStatus}${googleStatus ? ` (${googleStatus})` : ""}`);
  }
  /** The key, the project or the quota is the problem: retrying at once will not help, so the caller backs off. */
  get persistent() {
    return [401, 403, 429].includes(this.httpStatus);
  }
}

/**
 * Google first, the local engine when Google cannot answer (a bad key, billing off, quota, a timeout, no network).
 * A persistent refusal pauses Google for a few minutes so each scan does not wait on a call that will fail.
 * An empty reading from Google is a real answer (a photo with no text) and is not retried locally.
 */
export function createFallbackOcr(primary: OcrEngine, fallback: OcrEngine, options: { logger?: Logger; pauseMs?: number; now?: () => number } = {}): OcrEngine {
  const pauseMs = options.pauseMs ?? 5 * 60_000;
  const now = options.now ?? Date.now;
  let pausedUntil = 0;
  return {
    async recognize(image, opts) {
      if (now() >= pausedUntil) {
        try {
          return await primary.recognize(image, opts);
        } catch (err) {
          if (err instanceof AppError) throw err;
          if (err instanceof VisionError && err.persistent) pausedUntil = now() + pauseMs;
          options.logger?.warn({ status: err instanceof VisionError ? err.httpStatus : undefined, reason: err instanceof VisionError ? err.googleStatus : undefined, paused: pausedUntil > now() }, "Google Vision could not read the photo; using the local reader");
        }
      }
      return fallback.recognize(image, opts);
    },
  };
}
