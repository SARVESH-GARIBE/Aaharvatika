/**
 * The only code that talks to Razorpay, over its REST API (no SDK). The key secret and webhook secret stay in here:
 * they are never returned or logged, and errors carry neither Razorpay's response body nor the request.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { AppError } from "../../shared/errors/app-error.js";

export interface RazorpayClient {
  /** Publishable: Checkout needs it in the browser. */
  readonly keyId: string;
  createOrder(input: { amountPaise: number; receipt: string }): Promise<{ id: string }>;
  /** Checkout's success signature: HMAC-SHA256(order_id|payment_id) with the key secret. */
  verifyPaymentSignature(orderId: string, paymentId: string, signature: string): boolean;
  /** X-Razorpay-Signature: HMAC-SHA256 of the raw request body with the webhook secret. */
  verifyWebhookSignature(raw: Buffer, signature: string | undefined): boolean;
}

function matches(secret: string, message: string | Buffer, signature: string | undefined): boolean {
  if (!signature || !/^[0-9a-f]{64}$/.test(signature)) return false;
  return timingSafeEqual(createHmac("sha256", secret).update(message).digest(), Buffer.from(signature, "hex"));
}

const UNAVAILABLE = () => new AppError(503, "PAYMENT_PROVIDER_UNAVAILABLE", "The payment provider could not be reached. Try again");

export function createRazorpayClient(options: {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}): RazorpayClient {
  if (!options.keyId.startsWith("rzp_test_")) throw new Error("Only Razorpay Test Mode keys (rzp_test_…) are supported");
  const doFetch = options.fetch ?? fetch;
  const authorization = `Basic ${Buffer.from(`${options.keyId}:${options.keySecret}`).toString("base64")}`;
  return {
    keyId: options.keyId,
    async createOrder({ amountPaise, receipt }) {
      let body: { id?: unknown; amount?: unknown; currency?: unknown };
      try {
        const res = await doFetch("https://api.razorpay.com/v1/orders", {
          method: "POST",
          headers: { Authorization: authorization, "Content-Type": "application/json" },
          body: JSON.stringify({ amount: amountPaise, currency: "INR", receipt }),
          signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
        });
        if (!res.ok) throw new Error("refused");
        body = (await res.json()) as typeof body;
      } catch {
        throw UNAVAILABLE();
      }
      if (typeof body.id !== "string" || !/^order_[A-Za-z0-9]{1,58}$/.test(body.id) || body.amount !== amountPaise || body.currency !== "INR") throw UNAVAILABLE();
      return { id: body.id };
    },
    verifyPaymentSignature: (orderId, paymentId, signature) => matches(options.keySecret, `${orderId}|${paymentId}`, signature),
    verifyWebhookSignature: (raw, signature) => matches(options.webhookSecret, raw, signature),
  };
}
