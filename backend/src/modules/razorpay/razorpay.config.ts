import { z } from "zod";
import type { Env } from "../../config/env.js";

type Vars = Pick<Env, "RAZORPAY_KEY_ID" | "RAZORPAY_KEY_SECRET" | "RAZORPAY_WEBHOOK_SECRET" | "RAZORPAY_TEST_MESS_IDS">;

export type RazorpayConfig =
  | { status: "off" }
  /** Some variables are set but payments cannot run. `problems` name variables and rules, never values. */
  | { status: "invalid"; problems: string[] }
  | { status: "on"; keyId: string; keySecret: string; webhookSecret: string; messIds: string[] };

/**
 * Whether online payments can run: all four variables, a Test Mode key, and at least one mess id. Test payments are
 * posted to the same append-only ledger as real ones, which is why the messes have to be listed.
 */
export function readRazorpayConfig(env: Vars): RazorpayConfig {
  const { RAZORPAY_KEY_ID: keyId, RAZORPAY_KEY_SECRET: keySecret, RAZORPAY_WEBHOOK_SECRET: webhookSecret, RAZORPAY_TEST_MESS_IDS: ids } = env;
  if (!keyId && !keySecret && !webhookSecret && !ids) return { status: "off" };
  const problems: string[] = [];
  if (!keyId) problems.push("RAZORPAY_KEY_ID is not set");
  else if (!/^rzp_test_[A-Za-z0-9]+$/.test(keyId)) problems.push("RAZORPAY_KEY_ID must be a Test Mode key id (rzp_test_…)");
  if (!keySecret) problems.push("RAZORPAY_KEY_SECRET is not set");
  if (!webhookSecret) problems.push("RAZORPAY_WEBHOOK_SECRET is not set");
  else if (webhookSecret.length < 16) problems.push("RAZORPAY_WEBHOOK_SECRET must be at least 16 characters");
  const messIds = (ids ?? "").split(",").map((id) => id.trim().toLowerCase()).filter(Boolean);
  if (messIds.length === 0) problems.push("RAZORPAY_TEST_MESS_IDS is not set");
  else if (!messIds.every((id) => z.uuid().safeParse(id).success)) problems.push("RAZORPAY_TEST_MESS_IDS must be a comma-separated list of mess ids");
  if (problems.length || !keyId || !keySecret || !webhookSecret) return { status: "invalid", problems };
  return { status: "on", keyId, keySecret, webhookSecret, messIds };
}

/**
 * Student checkout through Razorpay is SWITCHED OFF, whatever the environment says: it collects into Aaharvatika's own
 * Razorpay account, and students pay their messwala directly (modules/upi). Do not turn this on for student payments.
 */
export const STUDENT_CHECKOUT_ENABLED = false;

/** What the running server uses. */
export const razorpayConfigForServer = (env: Vars): RazorpayConfig => (STUDENT_CHECKOUT_ENABLED ? readRazorpayConfig(env) : { status: "off" });
