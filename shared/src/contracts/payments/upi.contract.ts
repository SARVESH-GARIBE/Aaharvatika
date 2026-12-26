/**
 * Paying a mess directly by UPI. Aaharvatika only builds a `upi://pay` QR code from the mess's UPI ID and the student's
 * ledger balance; the money never passes through it, and nothing here records a payment.
 */
import { z } from "zod";

/** A UPI ID (VPA): `name@handle`. Format only: whether it belongs to the messwala is theirs to check. */
export const upiIdSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(256, "That UPI ID is too long")
  .regex(/^[a-z0-9][a-z0-9._-]{1,254}@[a-z][a-z0-9.-]{1,63}$/, "Enter a UPI ID like name@okbank");

/** Adding a UPI account, or replacing the ID of one. */
export const saveUpiAccountSchema = z.strictObject({ upiId: upiIdSchema });
export const setPrimaryUpiAccountSchema = z.strictObject({});
export const MAX_UPI_ACCOUNTS = 10;
export const createBillLinkSchema = z.strictObject({});
export const publicBillSchema = z.strictObject({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/, "Invalid bill link") });

export interface UpiQr {
  /** MASKED, for display (`ra•••@okbank`). The full ID exists only inside the QR code and the `upi://` link. */
  upiId: string;
  qr: { size: number; rows: string[] };
}
export interface UpiAccountView {
  id: string;
  /** MASKED. Null if the stored value cannot be decrypted; the messwala has to enter it again. */
  upiId: string | null;
  primary: boolean;
}
/** The mess's UPI accounts, oldest first, and the primary one's QR (no amount). */
export interface UpiSettingsResponse {
  accounts: UpiAccountView[];
  payment: UpiQr | null;
}
export interface StudentBillResponse {
  messName: string;
  studentName: string;
  duePaise: number;
  /** The student's latest payments as their messwala recorded them (newest first, at most 10). Never a reference or a name. */
  recentPayments: { receivedOn: string; amountPaise: number; method: string; reversed: boolean }[];
  /** Null when nothing is due or the mess has no usable UPI ID. `uri` opens the UPI app on a phone. */
  payment: (UpiQr & { uri: string }) | null;
}
export interface CreateBillLinkResponse {
  /** Shown once. Opens this one student's bill and nothing else. */
  token: string;
  expiresAt: string;
}
