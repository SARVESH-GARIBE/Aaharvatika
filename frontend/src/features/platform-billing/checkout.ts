/** Razorpay Checkout, loaded only when the messwala presses Pay (never with the page). */
export interface CheckoutSuccess {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}
interface CheckoutOptions {
  key: string;
  order_id: string;
  amount: number;
  currency: "INR";
  name: string;
  description: string;
  handler: (response: CheckoutSuccess) => void;
  modal: { ondismiss: () => void };
  theme: { color: string };
}
declare global {
  interface Window {
    Razorpay?: new (options: CheckoutOptions) => { open: () => void; on: (event: string, cb: () => void) => void };
  }
}
const SCRIPT = "https://checkout.razorpay.com/v1/checkout.js";

function loadScript(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const el = document.createElement("script");
    el.src = SCRIPT;
    el.async = true;
    el.onload = () => resolve();
    el.onerror = () => reject(new Error("Could not load the payment window. Check your connection and try again."));
    document.head.appendChild(el);
  });
}

/** Opens Checkout for an order the server created. Resolves with Razorpay's signed result, or null if the window was closed. */
export async function openCheckout(order: { keyId: string; orderId: string; amountPaise: number; description: string }): Promise<CheckoutSuccess | null> {
  await loadScript();
  const Razorpay = window.Razorpay;
  if (!Razorpay) throw new Error("The payment window is not available.");
  return new Promise((resolve) => {
    const checkout = new Razorpay({
      key: order.keyId,
      order_id: order.orderId,
      amount: order.amountPaise,
      currency: "INR",
      name: "Aaharvatika",
      description: order.description,
      handler: (response) => resolve(response),
      modal: { ondismiss: () => resolve(null) },
      theme: { color: "#c74732" },
    });
    checkout.on("payment.failed", () => resolve(null));
    checkout.open();
  });
}
