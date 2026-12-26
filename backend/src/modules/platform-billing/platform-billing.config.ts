import type { Env } from "../../config/env.js";
import { readRazorpayConfig } from "../razorpay/razorpay.config.js";

/**
 * The platform fee: ₹50 per billable student per month, charged to the messwala. A flat fee, not a commission:
 * student payments are never reduced by it. The rate in force is copied onto each invoice when it is issued, so a
 * later change here never alters an invoice that already exists.
 */
export const PLATFORM_FEE_PER_STUDENT_PAISE = 5_000n;

/** An invoice is due this many days after its month ends. */
export const PLATFORM_INVOICE_DUE_DAYS = 15;

type Vars = Pick<Env, "RAZORPAY_KEY_ID" | "RAZORPAY_KEY_SECRET" | "RAZORPAY_WEBHOOK_SECRET" | "PLATFORM_BILLING_PAYMENTS">;

export type PlatformPaymentConfig =
  | { status: "off" }
  | { status: "invalid"; problems: string[] }
  | { status: "on"; keyId: string; keySecret: string; webhookSecret: string };

/**
 * Whether messwalas can pay their invoice online: the operator opted in AND the Razorpay keys are complete (Test Mode
 * keys only, like the rest of the app). Unlike student payments there is no list of messes: every messwala is billed.
 * The "mess ids" variable of student payments is not needed here, so it is supplied as a placeholder.
 */
export function readPlatformPaymentConfig(env: Vars): PlatformPaymentConfig {
  if (env.PLATFORM_BILLING_PAYMENTS !== "true") return { status: "off" };
  const keys = readRazorpayConfig({ ...env, RAZORPAY_TEST_MESS_IDS: "00000000-0000-4000-8000-000000000000" });
  if (keys.status === "on") return { status: "on", keyId: keys.keyId, keySecret: keys.keySecret, webhookSecret: keys.webhookSecret };
  return { status: "invalid", problems: keys.status === "invalid" ? keys.problems : ["the Razorpay variables are not set"] };
}
