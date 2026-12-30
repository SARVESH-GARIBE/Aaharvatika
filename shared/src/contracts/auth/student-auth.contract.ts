import { z } from "zod";
import { phoneSchema } from "./auth.contract.js";

/** A student signs in with the phone number their mess has on file and the 6-digit code they got on WhatsApp. */
export const studentLoginRequestSchema = z.object({ phone: phoneSchema, code: z.string().regex(/^\d{6}$/, "The code is 6 digits") });
export type StudentLoginRequest = z.infer<typeof studentLoginRequestSchema>;

/** The token from a personal dashboard link (the part after the # in the address). */
export const studentDashboardLinkRequestSchema = z.object({ token: z.string().regex(/^dl_[A-Za-z0-9_-]{43}$/, "This link is not valid") });
export type StudentDashboardLinkRequest = z.infer<typeof studentDashboardLinkRequestSchema>;

/** One of the signed-in student's own memberships. The name is the one that mess uses for them. */
export interface StudentMembershipView {
  membershipId: string;
  messId: string;
  messName: string;
  displayName: string;
}
export interface StudentSessionResponse {
  memberships: StudentMembershipView[];
}
