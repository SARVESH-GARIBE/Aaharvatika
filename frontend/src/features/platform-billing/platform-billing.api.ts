import type { PayPlatformInvoiceResponse, PlatformBillingResponse, PlatformInvoiceDetail, PlatformVerifyResponse } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/platform-billing`;

export const getPlatformBilling = (messId: string, signal?: AbortSignal) => api<PlatformBillingResponse>(base(messId), signal ? { signal } : {});
export const getPlatformInvoice = (messId: string, id: string, signal?: AbortSignal) => api<PlatformInvoiceDetail>(`${base(messId)}/invoices/${encodeURIComponent(id)}`, signal ? { signal } : {});
/** No amount is sent: the server takes it from the invoice. */
export const payPlatformInvoice = (messId: string, id: string) => api<PayPlatformInvoiceResponse>(`${base(messId)}/invoices/${encodeURIComponent(id)}/pay`, { method: "POST", body: {} });
export const verifyPlatformPayment = (messId: string, body: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) =>
  api<PlatformVerifyResponse>(`${base(messId)}/verify`, { method: "POST", body });
