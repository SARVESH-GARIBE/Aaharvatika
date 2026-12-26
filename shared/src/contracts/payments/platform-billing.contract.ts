/**
 * What a messwala pays AaharVatika: a monthly fee per billable student. Entirely separate from students' dues
 * (billing/ledger contracts): nothing here is ever shown to, or charged to, a student. No request carries an amount:
 * the server takes it from the invoice.
 */
import { z } from "zod";

/** Strict: a client that tries to send an amount (or anything else) is refused. */
export const payPlatformInvoiceSchema = z.strictObject({});
export const platformVerifySchema = z.strictObject({
  razorpay_order_id: z.string().max(64),
  razorpay_payment_id: z.string().regex(/^pay_[A-Za-z0-9]{1,60}$/, "Invalid payment id"),
  razorpay_signature: z.string().regex(/^[0-9a-f]{64}$/, "Invalid signature"),
});

export type PlatformInvoiceStatus = "DUE" | "PAID" | "VOID";
/** PAYMENT_DUE: an invoice is open. OVERDUE: one is past its due date. CURRENT: nothing is owed. */
export type PlatformSubscriptionStatus = "CURRENT" | "PAYMENT_DUE" | "OVERDUE";

export interface PlatformInvoiceSummary {
  id: string;
  /** YYYY-MM-DD, first and last day of the billed month. */
  periodStart: string;
  periodEnd: string;
  billableStudents: number;
  ratePaise: number;
  amountPaise: number;
  status: PlatformInvoiceStatus;
  dueOn: string;
  issuedAt: string;
  paidAt: string | null;
  overdue: boolean;
}
export interface PlatformPaymentRecord {
  id: string;
  status: "PENDING" | "FAILED" | "SUCCEEDED" | "NEEDS_REVIEW";
  amountPaise: number;
  method: string;
  paidAt: string;
  providerPaymentId: string;
  problem: string | null;
}
export interface PlatformInvoiceDetail extends PlatformInvoiceSummary {
  payments: PlatformPaymentRecord[];
}
export interface PlatformBillingResponse {
  ratePaise: number;
  /** False until the operator switches platform card/UPI payment on. Invoices and history work either way. */
  onlinePaymentsEnabled: boolean;
  subscriptionStatus: PlatformSubscriptionStatus;
  outstandingPaise: number;
  /** The month in progress: counted live, invoiced after it ends. */
  currentMonth: { periodStart: string; periodEnd: string; billableStudents: number; estimatedAmountPaise: number };
  invoices: PlatformInvoiceSummary[];
}
export interface PayPlatformInvoiceResponse {
  /** Razorpay's publishable key id. */
  keyId: string;
  orderId: string;
  invoiceId: string;
  amountPaise: number;
  currency: "INR";
}
/** PROCESSING: the signature is right, but the invoice counts as paid only once Razorpay's webhook says so. */
export interface PlatformVerifyResponse {
  status: "PROCESSING" | "PAID";
}
