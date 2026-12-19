/**
 * Free, local OCR (Tesseract, English data from node_modules): the receipt never leaves this server.
 * One worker, one image at a time, with a time limit; a stuck or broken worker is thrown away.
 */
import { createRequire } from "node:module";
import path from "node:path";
import type { Worker } from "tesseract.js";
import { AppError } from "../../shared/errors/app-error.js";

export interface OcrEngine {
  recognize(image: Buffer): Promise<{ text: string; confidence: number }>;
}

export function createTesseractOcr(options: { timeoutMs?: number; maxWaiting?: number } = {}): OcrEngine {
  const timeoutMs = options.timeoutMs ?? 45_000;
  const maxWaiting = options.maxWaiting ?? 4;
  let worker: Promise<Worker> | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let waiting = 0;

  const start = async () => {
    const require = createRequire(import.meta.url);
    const { createWorker } = await import("tesseract.js");
    const langPath = path.join(path.dirname(require.resolve("@tesseract.js-data/eng/package.json")), "4.0.0_best_int");
    // Without errorHandler a bad image crashes the process from the worker thread.
    return createWorker("eng", 1, { langPath, gzip: true, cacheMethod: "none", errorHandler: () => undefined });
  };
  const discard = async () => {
    const old = worker;
    worker = undefined;
    await old?.then((w) => w.terminate()).catch(() => undefined);
  };

  async function run(image: Buffer) {
    let timer: NodeJS.Timeout | undefined;
    try {
      worker ??= start();
      const result = await Promise.race([
        worker.then((w) => w.recognize(image)),
        new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("OCR timed out")), timeoutMs))),
      ]);
      return { text: result.data.text, confidence: result.data.confidence };
    } catch (err) {
      await discard();
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    recognize(image) {
      if (waiting >= maxWaiting) return Promise.reject(new AppError(503, "OCR_BUSY", "Too many receipts are being read. Try again shortly"));
      waiting += 1;
      const next = queue.then(() => run(image)).finally(() => (waiting -= 1));
      queue = next.catch(() => undefined);
      return next;
    },
  };
}
