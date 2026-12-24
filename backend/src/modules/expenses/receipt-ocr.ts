/**
 * Free, local OCR (Tesseract, English data from node_modules): the receipt never leaves this server.
 * One worker, one image at a time, with a time limit; a stuck or broken worker is thrown away.
 */
import { createRequire } from "node:module";
import path from "node:path";
import type { Worker } from "tesseract.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { OcrLine } from "./receipt-checks.js";

/** One word with where it sits on the image (pixels, top-left origin) and the engine's 0-100 confidence in it. */
export interface OcrBox {
  text: string;
  confidence: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
/**
 * Tesseract page-segmentation modes worth choosing between for a list: "auto" is the engine's own layout analysis
 * (what receipts use), "column" assumes one column of lines of varying size, "block" one uniform block of text, and
 * "sparse" finds as much text as it can wherever it is, without assuming an order (best for ruled or spaced tables).
 */
export type OcrPageMode = "auto" | "column" | "block" | "sparse";
const PSM: Record<OcrPageMode, string> = { auto: "3", column: "4", block: "6", sparse: "11" };
export interface OcrOptions {
  /** Default "auto", which is exactly what receipts use. Any other mode applies to this one call only. */
  pageMode?: OcrPageMode;
  /** Keep the width of gaps between words (tables). Applies to this one call only. */
  keepSpaces?: boolean;
}

export interface OcrReading {
  text: string;
  /** The engine's average confidence over the whole page (0-100). */
  confidence: number;
  /** Line by line with each word's own confidence. Absent from an engine that does not report it. */
  lines?: OcrLine[];
  /** Every word with its position, in the engine's reading order. Absent from an engine that does not report it. */
  words?: OcrBox[];
}
export interface OcrEngine {
  recognize(image: Buffer, options?: OcrOptions): Promise<OcrReading>;
}

export function createTesseractOcr(options: { timeoutMs?: number; maxWaiting?: number } = {}): OcrEngine {
  const timeoutMs = options.timeoutMs ?? 45_000;
  const maxWaiting = options.maxWaiting ?? 4;
  // Receipts use the default worker and nothing else ever touches its settings; table reads (options) get their own.
  let worker: Promise<Worker> | undefined;
  let tableWorker: Promise<Worker> | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let waiting = 0;

  const start = async () => {
    const require = createRequire(import.meta.url);
    const { createWorker } = await import("tesseract.js");
    const langPath = path.join(path.dirname(require.resolve("@tesseract.js-data/eng/package.json")), "4.0.0_best_int");
    // Without errorHandler a bad image crashes the process from the worker thread.
    return createWorker("eng", 1, { langPath, gzip: true, cacheMethod: "none", errorHandler: () => undefined });
  };
  const discard = async (which: "default" | "table") => {
    const old = which === "table" ? tableWorker : worker;
    if (which === "table") tableWorker = undefined;
    else worker = undefined;
    await old?.then((w) => w.terminate()).catch(() => undefined);
  };

  async function run(image: Buffer, options: OcrOptions = {}) {
    let timer: NodeJS.Timeout | undefined;
    try {
      const custom = Boolean((options.pageMode && options.pageMode !== "auto") || options.keepSpaces);
      let active: Promise<Worker>;
      if (custom) {
        tableWorker ??= start();
        active = tableWorker;
      } else {
        worker ??= start();
        active = worker;
      }
      const result = await Promise.race([
        active.then(async (w) => {
          // Both settings are stated on every table call, so a call never inherits the previous one's.
          if (custom) await w.setParameters({ tessedit_pageseg_mode: PSM[options.pageMode ?? "auto"] as never, preserve_interword_spaces: options.keepSpaces ? "1" : "0", user_defined_dpi: "300" });
          return w.recognize(image, {}, { text: true, blocks: true });
        }),
        new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("OCR timed out")), timeoutMs))),
      ]);
      const lines: OcrLine[] = (result.data.blocks ?? []).flatMap((block) =>
        block.paragraphs.flatMap((paragraph) => paragraph.lines.map((line) => ({ words: line.words.map((w) => ({ text: w.text, confidence: w.confidence })) }))),
      );
      const words: OcrBox[] = (result.data.blocks ?? []).flatMap((block) =>
        block.paragraphs.flatMap((paragraph) => paragraph.lines.flatMap((line) => line.words.map((w) => ({ text: w.text, confidence: w.confidence, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 })))),
      );
      return { text: result.data.text, confidence: result.data.confidence, lines, words };
    } catch (err) {
      await discard((options.pageMode && options.pageMode !== "auto") || options.keepSpaces ? "table" : "default");
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    recognize(image, options) {
      if (waiting >= maxWaiting) return Promise.reject(new AppError(503, "OCR_BUSY", "Too many receipts are being read. Try again shortly"));
      waiting += 1;
      const next = queue.then(() => run(image, options)).finally(() => (waiting -= 1));
      queue = next.catch(() => undefined);
      return next;
    },
  };
}
