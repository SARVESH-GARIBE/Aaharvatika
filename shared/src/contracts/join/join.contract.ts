/**
 * Joining a mess from its QR: the student asks on a public page, proves their number by sending a code to the mess's
 * WhatsApp, and the messwala approves. Nothing here grants anything before the approval.
 */
import { z } from "zod";
import { indianPhoneSchema, studentNameSchema } from "../student/student.contract.js";

export const JOIN = {
  tokenPattern: /^[A-Za-z0-9_-]{22}$/,
  linkTtlDays: 365,
  codeTtlMinutes: 30,
  /** How long a verified request waits for the messwala. */
  decisionTtlDays: 7,
} as const;

export const joinRequestSubmitSchema = z.object({ name: studentNameSchema, phone: indianPhoneSchema });
export type JoinRequestSubmit = z.infer<typeof joinRequestSubmitSchema>;

export interface PublicJoinInfoResponse {
  messName: string;
  city: string | null;
  /** False: the mess has no working WhatsApp number, so a phone cannot be verified yet. */
  whatsappReady: boolean;
}

export interface JoinRequestSubmittedResponse {
  /** The exact message to send from the phone that was entered. */
  message: string;
  /** Opens WhatsApp with that message filled in. */
  whatsappUrl: string;
  whatsappNumber: string;
  expiresAt: string;
}

export interface JoinLinkResponse {
  enabled: boolean;
  token: string | null;
  expiresAt: string | null;
  /** The mess's connected number, or null: students cannot verify until there is one. */
  whatsappNumber: string | null;
}

export interface JoinRequestItem {
  id: string;
  name: string;
  phone: string;
  verifiedAt: string;
  expiresAt: string;
  /** How the number was proven: the WhatsApp VERIFY message, or a one-time code from a Kitchen QR scan (dine-in). */
  channel: "WHATSAPP" | "KITCHEN_QR";
}

export interface JoinRequestListResponse {
  /** Verified requests waiting for a decision, oldest first. */
  items: JoinRequestItem[];
  /** Submitted on the page but not yet verified from the phone. */
  unverified: number;
}

export interface JoinApprovedResponse {
  studentId: string;
  /**
   * QUEUED: the welcome message will be sent. TEMPLATE_REQUIRED: the student's last message is over 24 hours old and
   * WhatsApp allows only an approved template, which is not set up. OPTED_OUT: they sent STOP after verifying. NOT_APPLICABLE: a Kitchen QR (dine-in) student, who is never messaged on WhatsApp.
   */
  welcome: "QUEUED" | "TEMPLATE_REQUIRED" | "OPTED_OUT" | "NOT_APPLICABLE";
}
