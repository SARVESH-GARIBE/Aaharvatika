import type { PaymentMethod } from "../billing/ledger.contract.js";

/**
 * Reading a payment proof (a UPI app screenshot, a bank slip, a receipt) to PREFILL the "record a payment" form.
 * It is a suggestion only: nothing is saved, no ledger entry is made, and the messwala still reviews and records the
 * payment through the ordinary payment endpoint. The upload body is the same as a receipt photo (receiptUploadSchema).
 */
export interface PaymentScanDraft {
  amountPaise: number | null;
  /** YYYY-MM-DD, never in the future. */
  receivedOn: string | null;
  /** The UPI transaction (UTR) or bank reference. */
  reference: string | null;
  method: PaymentMethod | null;
}

/** Why nothing usable came back, so the screen can say the right thing (a blurred picture is not a busy server). */
export type PaymentScanFailure = "UNREADABLE_IMAGE" | "NO_PAYMENT_DETAILS" | "SERVICE_ERROR";

export interface PaymentScanResponse {
  /** OK: amount and at least one more field were read. PARTIAL: some fields. FAILED: nothing usable. */
  status: "OK" | "PARTIAL" | "FAILED";
  draft: PaymentScanDraft;
  /** Plain-language notes for the screen: what was not found, or looks doubtful. */
  warnings: string[];
  /** Set only when status is FAILED. An unsupported file type is not a FAILED reading: it is refused with INVALID_IMAGE. */
  reason?: PaymentScanFailure;
}
