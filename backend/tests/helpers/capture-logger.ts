import { Writable } from "node:stream";
import type { Logger } from "pino";
import { createLogger } from "../../src/config/logger.js";

/** A real pino logger whose JSON lines are collected in memory for assertions. */
export function createCapturingLogger(): { logger: Logger; lines: () => Record<string, unknown>[]; raw: () => string } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(chunk.toString());
      callback();
    },
  });
  const logger = createLogger({ level: "trace" }, stream);
  const raw = () => chunks.join("");
  const lines = () =>
    raw()
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  return { logger, lines, raw };
}
