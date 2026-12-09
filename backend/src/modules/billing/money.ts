import { MAX_BPS } from "@aaharvatika/shared";

/**
 * Money arithmetic. Every amount is an integer number of PAISE held as a `bigint`: no floating point anywhere,
 * no decimal library. The API carries paise as JSON integers (always ≤ 10^12, so exact), converted at the edge.
 */
export type Paise = bigint;

/**
 * `numerator / denominator` rounded half up (…​.5 goes up), for a non-negative numerator and a positive
 * denominator: floor((2·n + d) / (2·d)). Credits are computed on positive amounts and negated afterwards, so a
 * negative input is a programming error, not a rounding case.
 */
export function roundHalfUpDiv(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new RangeError("roundHalfUpDiv: the denominator must be positive");
  if (numerator < 0n) throw new RangeError("roundHalfUpDiv: the numerator must not be negative");
  return (2n * numerator + denominator) / (2n * denominator);
}

/** `amount × bps / 10000`, rounded half up per unit (e.g. a 50 % skip credit of a 4555-paise rate = 2278). */
export function applyBps(amount: Paise, bps: number): Paise {
  if (!Number.isInteger(bps) || bps < 0 || bps > MAX_BPS) throw new RangeError("applyBps: basis points must be an integer 0–10000");
  return roundHalfUpDiv(amount * BigInt(bps), BigInt(MAX_BPS));
}

/** `amount × part / whole`, rounded half up: the share of a monthly amount for part of the month. */
export function prorate(amount: Paise, part: number, whole: number): Paise {
  if (!Number.isInteger(part) || !Number.isInteger(whole) || part < 0 || whole <= 0 || part > whole) {
    throw new RangeError("prorate: needs integers 0 ≤ part ≤ whole, whole > 0");
  }
  return roundHalfUpDiv(amount * BigInt(part), BigInt(whole));
}

/** For a JSON response. Refuses anything JavaScript numbers cannot hold exactly (never expected: amounts ≤ 10^12). */
export function paiseToJson(amount: Paise): number {
  if (amount > BigInt(Number.MAX_SAFE_INTEGER) || amount < -BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("paiseToJson: amount outside the exact integer range");
  }
  return Number(amount);
}

/** From a validated request (the contract already guarantees a safe integer). */
export function paiseFromJson(amount: number): Paise {
  if (!Number.isSafeInteger(amount)) throw new RangeError("paiseFromJson: not an exact integer");
  return BigInt(amount);
}
