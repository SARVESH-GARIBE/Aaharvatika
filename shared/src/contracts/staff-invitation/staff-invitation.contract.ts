/**
 * Inviting kitchen staff: the messwala names the person and shares a one-time link; the person signs in (or creates an
 * account) and accepts. The link is the only proof of the invitation, so it is single-use, expires, and can be revoked.
 * The phone number is only a label for the messwala's list and a way to send the link by WhatsApp: it is not verified.
 */
import { z } from "zod";
import { indianPhoneSchema, studentNameSchema } from "../student/student.contract.js";

export const STAFF_INVITATION = {
  /** 32 random bytes, base64url. */
  tokenPattern: /^[A-Za-z0-9_-]{43}$/,
  ttlDays: 7,
  /** Open (not accepted, not revoked) invitations one mess may have at once. */
  maxOpen: 20,
} as const;

/** The two roles a one-time link can grant. Default KITCHEN_STAFF, so existing callers are unchanged. */
export const STAFF_INVITATION_ROLES = ["KITCHEN_STAFF", "DELIVERY_PARTNER"] as const;
export type StaffInvitationRole = (typeof STAFF_INVITATION_ROLES)[number];

export const createStaffInvitationSchema = z.object({ name: studentNameSchema, phone: indianPhoneSchema, role: z.enum(STAFF_INVITATION_ROLES).default("KITCHEN_STAFF") });
export type CreateStaffInvitationRequest = z.infer<typeof createStaffInvitationSchema>;

export interface CreateStaffInvitationResponse {
  id: string;
  /** Shown once: only a hash is stored, so the link cannot be shown again. Revoke and invite again to get a new one. */
  token: string;
  expiresAt: string;
}

export type StaffInvitationStatus = "PENDING" | "EXPIRED";

export interface StaffInvitationResponse {
  id: string;
  role: StaffInvitationRole;
  name: string;
  /** Masked: only the last two digits. */
  phoneMasked: string;
  status: StaffInvitationStatus;
  createdAt: string;
  expiresAt: string;
}

export interface StaffInvitationListResponse {
  items: StaffInvitationResponse[];
}

/** What the invited person sees before accepting. Nothing about the mess beyond its name. */
export interface PublicStaffInvitationResponse {
  messName: string;
  role: StaffInvitationRole;
  inviteeName: string;
  expiresAt: string;
}

export interface AcceptStaffInvitationResponse {
  messId: string;
  messName: string;
  role: StaffInvitationRole;
}
