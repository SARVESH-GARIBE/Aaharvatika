import { createHash, randomBytes } from "node:crypto";
import { idempotencyKeySchema, IDEMPOTENCY_KEY_HEADER } from "@aaharvatika/shared";
import type { Request } from "express";
import { AppError } from "../../shared/errors/app-error.js";

/**
 * The Idempotency-Key of a money-changing request. Required: a retry after a timeout must never record the same
 * payment twice. Missing or malformed → 400 IDEMPOTENCY_KEY_REQUIRED (the key itself is never echoed).
 */
export function idempotencyKeyOf(req: Request): string {
  const parsed = idempotencyKeySchema.safeParse(req.get(IDEMPOTENCY_KEY_HEADER));
  if (!parsed.success) {
    throw new AppError(400, "IDEMPOTENCY_KEY_REQUIRED", `A valid ${IDEMPOTENCY_KEY_HEADER} header is required (8–128 characters: letters, digits, _ . : -)`);
  }
  return parsed.data;
}

type HashValue = string | number | null;

/**
 * SHA-256 (hex) of what a request asks for: the operation, its target and its validated fields, in a fixed key
 * order. The same key with a different hash is a reused key, never a retry.
 */
export function requestHash(operation: string, fields: Record<string, HashValue>): string {
  const ordered = Object.keys(fields)
    .sort()
    .map((k) => [k, fields[k]] as const);
  return createHash("sha256").update(JSON.stringify([operation, ordered])).digest("hex");
}

/**
 * A UUIDv7 (RFC 9562): 48-bit Unix milliseconds, version 7, variant 10, 74 random bits. The same kind of id Prisma
 * generates for every table; needed here only where the id must be known before the insert (an adjustment's
 * source key is `adjustment:{id}`).
 */
export function uuidv7(nowMs: number = Date.now()): string {
  const bytes = randomBytes(16);
  let ts = BigInt(nowMs);
  for (let i = 5; i >= 0; i--) {
    bytes[i] = Number(ts & 0xffn);
    ts >>= 8n;
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
