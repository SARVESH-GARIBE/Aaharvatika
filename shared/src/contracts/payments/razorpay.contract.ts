/**
 * Online payment of a student's outstanding balance through Razorpay (Test Mode). No request here carries an amount:
 * the server takes it from the student's ledger balance.
 */
import { z } from "zod";

/** Strict: a client that tries to send an amount (or anything else) is refused. */
export const createRazorpayOrderSchema = z.strictObject({});

const payToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/, "Invalid payment link");
export const razorpayCheckoutSchema = z.strictObject({ token: payToken });
export const razorpayVerifySchema = z.strictObject({
  token: payToken,
  razorpay_order_id: z.string().max(64),
  razorpay_payment_id: z.string().regex(/^pay_[A-Za-z0-9]{1,60}$/, "Invalid payment id"),
  razorpay_signature: z.string().regex(/^[0-9a-f]{64}$/, "Invalid signature"),
});

export interface CreateRazorpayOrderResponse {
  orderId: string;
  amountPaise: number;
  currency: "INR";
  /** Shown once. Whoever holds it can pay this one order and nothing else. */
  payToken: string;
  expiresAt: string;
}
export interface RazorpayCheckoutResponse {
  /** Razorpay's publishable key id. */
  keyId: string;
  orderId: string;
  amountPaise: number;
  currency: "INR";
  messName: string;
}
/** PROCESSING: the signature is right, but the payment counts only once Razorpay's webhook has recorded it. */
export interface RazorpayVerifyResponse {
  status: "PROCESSING" | "PAID";
}
export interface RazorpayUnrecordedResponse {
  items: {
    id: string;
    memberId: string;
    studentName: string;
    providerPaymentId: string;
    status: "CAPTURED" | "NEEDS_REVIEW";
    amountPaise: number;
    currency: string;
    problem: string | null;
    paidAt: string;
  }[];
}
