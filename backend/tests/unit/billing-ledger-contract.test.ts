import {
  idempotencyKeySchema,
  ledgerAdjustmentRequestSchema,
  MAX_PAISE,
  paymentCheckRequestSchema,
  recordPaymentRequestSchema,
  recordRefundRequestSchema,
  reverseEntryRequestSchema,
} from "@aaharvatika/shared";
import { describe, expect, it } from "vitest";
import { requestHash, uuidv7 } from "../../src/modules/billing/idempotency.js";

const ID = "0190c000-0000-7000-8000-000000000001";
const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) => schema.safeParse(value).success;

describe("ledger contract (M4b)", () => {
  it("payments: whole paise 1…10^12, a known method, a real date; a blank reference means none", () => {
    const base = { amountPaise: 250_000, method: "UPI", receivedOn: "2026-12-07" };
    expect(recordPaymentRequestSchema.parse({ ...base, reference: "  " }).reference).toBeNull();
    expect(recordPaymentRequestSchema.parse({ ...base, reference: " UPI-42 " }).reference).toBe("UPI-42");
    expect(recordPaymentRequestSchema.parse(base).reference).toBeNull();
    expect(ok(recordPaymentRequestSchema, { ...base, amountPaise: 2500.5 })).toBe(false);
    expect(ok(recordPaymentRequestSchema, { ...base, amountPaise: 0 })).toBe(false);
    expect(ok(recordPaymentRequestSchema, { ...base, amountPaise: -100 })).toBe(false);
    expect(ok(recordPaymentRequestSchema, { ...base, amountPaise: MAX_PAISE + 1 })).toBe(false);
    expect(ok(recordPaymentRequestSchema, { ...base, amountPaise: "250000" })).toBe(false);
    expect(ok(recordPaymentRequestSchema, { ...base, method: "CARD" })).toBe(false);
    expect(ok(recordPaymentRequestSchema, { ...base, receivedOn: "2026-02-30" })).toBe(false);
    expect(ok(recordPaymentRequestSchema, { ...base, reference: "x".repeat(101) })).toBe(false);
    expect(ok(paymentCheckRequestSchema, { amountPaise: 1, method: "CASH" })).toBe(true);
  });

  it("refunds need a payment id and a reason of 3–300 characters", () => {
    const base = { paymentId: ID, amountPaise: 100, method: "CASH", paidOn: "2026-12-07", reason: "Left the mess" };
    expect(ok(recordRefundRequestSchema, base)).toBe(true);
    expect(ok(recordRefundRequestSchema, { ...base, paymentId: "nope" })).toBe(false);
    expect(ok(recordRefundRequestSchema, { ...base, reason: "  ab  " })).toBe(false);
    expect(ok(recordRefundRequestSchema, { ...base, reason: "x".repeat(301) })).toBe(false);
    const { reason: _omit, ...noReason } = base;
    expect(ok(recordRefundRequestSchema, noReason)).toBe(false);
  });

  it("adjustments are signed, never zero, within ±10^12; reversals need a reason", () => {
    expect(ok(ledgerAdjustmentRequestSchema, { amountPaise: -5_000, reason: "Goodwill credit" })).toBe(true);
    expect(ok(ledgerAdjustmentRequestSchema, { amountPaise: 7_000, reason: "Guest meal" })).toBe(true);
    expect(ok(ledgerAdjustmentRequestSchema, { amountPaise: 0, reason: "Nothing" })).toBe(false);
    expect(ok(ledgerAdjustmentRequestSchema, { amountPaise: -MAX_PAISE - 1, reason: "Too big" })).toBe(false);
    expect(ok(ledgerAdjustmentRequestSchema, { amountPaise: 1.5, reason: "Half" })).toBe(false);
    expect(ok(reverseEntryRequestSchema, { reason: "Cheque bounced" })).toBe(true);
    expect(ok(reverseEntryRequestSchema, {})).toBe(false);
  });

  it("idempotency keys: 8–128 safe characters", () => {
    expect(ok(idempotencyKeySchema, "0190c000-0000-7000-8000-000000000001")).toBe(true);
    expect(ok(idempotencyKeySchema, "pay:2026-12-07:abc")).toBe(true);
    expect(ok(idempotencyKeySchema, "short")).toBe(false);
    expect(ok(idempotencyKeySchema, "has space in it")).toBe(false);
    expect(ok(idempotencyKeySchema, "x".repeat(129))).toBe(false);
    expect(ok(idempotencyKeySchema, undefined)).toBe(false);
  });
});

describe("request hashes and ids", () => {
  it("hash the operation and every field, independent of key order", () => {
    const a = requestHash("payment", { memberId: ID, amountPaise: 100, method: "CASH", reference: null, receivedOn: "2026-12-07" });
    const b = requestHash("payment", { receivedOn: "2026-12-07", reference: null, method: "CASH", amountPaise: 100, memberId: ID });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(requestHash("payment", { memberId: ID, amountPaise: 101, method: "CASH", reference: null, receivedOn: "2026-12-07" })).not.toBe(a);
    expect(requestHash("refund", { memberId: ID, amountPaise: 100, method: "CASH", reference: null, receivedOn: "2026-12-07" })).not.toBe(a);
    // null and "null" are different requests.
    expect(requestHash("x", { reference: null })).not.toBe(requestHash("x", { reference: "null" }));
  });

  it("uuidv7: RFC 9562 layout, time-ordered by millisecond", () => {
    const id = uuidv7(1_765_000_000_000);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(id.replace(/-/g, "").slice(0, 12)).toBe((1_765_000_000_000).toString(16).padStart(12, "0"));
    expect(uuidv7(1_765_000_000_001) > uuidv7(1_765_000_000_000)).toBe(true);
    expect(new Set(Array.from({ length: 1000 }, () => uuidv7(5))).size).toBe(1000);
  });
});
