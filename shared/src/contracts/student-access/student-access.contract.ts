import { z } from "zod";
import { phoneSchema } from "../auth/auth.contract.js";

/**
 * Passwordless student dashboard access. Students have no password and no staff session: they arrive through the mess's
 * shared Kitchen QR (then prove their phone with a one-time code) or through a personal link sent on WhatsApp.
 */
export const KITCHEN_QR = {
  /** 16 random bytes, base64url. The token names the MESS only. */
  tokenPattern: /^[A-Za-z0-9_-]{22}$/,
} as const;

export const STUDENT_ACCESS = {
  /** A student session: the short one, and the "remember this phone" one. Renewed while used, never past `maxDays`. */
  sessionHours: 12,
  rememberedDays: 30,
  maxDays: 90,
  otpDigits: 6,
  linkPrefix: "dl_",
  /** `dl_` + 32 random bytes as base64url. */
  linkPattern: /^dl_[A-Za-z0-9_-]{43}$/,
} as const;

export const kitchenQrTokenSchema = z.string().regex(KITCHEN_QR.tokenPattern, "Invalid QR code");

/** What a scanned QR may reveal before anyone proved anything: the mess's name, and whether codes can be sent at all. */
export interface PublicKitchenQrResponse {
  messName: string;
  otpAvailable: boolean;
}

export interface KitchenQrView {
  /** The mess's active QR, or null (never created, or switched off). */
  qr: {
    id: string;
    token: string;
    createdAt: string;
    /** The address the QR holds (the site's own address + /k/<token>); null when the server does not know its site address. */
    url: string | null;
    /** The QR as rows of "0"/"1" for a client that draws it itself; null together with `url`. */
    matrix: { size: number; rows: string[] } | null;
  } | null;
}

export interface KitchenQrKitchenView extends KitchenQrView {
  messName: string;
}

/** Step 1: ask for a code. The answer is the same for every number (registered or not). */
export const studentAccessRequestSchema = z.object({ token: kitchenQrTokenSchema, phone: phoneSchema });
export type StudentAccessRequest = z.infer<typeof studentAccessRequestSchema>;
export interface StudentAccessRequestResponse {
  sent: true;
}

/** Step 2: prove it. `remember` keeps this phone signed in for `rememberedDays` instead of `sessionHours`. */
export const studentAccessVerifySchema = z.object({
  token: kitchenQrTokenSchema,
  phone: phoneSchema,
  code: z.string().regex(/^\d{6}$/, "Enter the 6-digit code"),
  remember: z.boolean().default(false),
});
export type StudentAccessVerify = z.infer<typeof studentAccessVerifySchema>;

/** A personal WhatsApp link, exchanged once for a session. */
export const studentLinkExchangeSchema = z.object({ token: z.string().regex(STUDENT_ACCESS.linkPattern, "Invalid link") });
export type StudentLinkExchange = z.infer<typeof studentLinkExchangeSchema>;

/** What a successful entry returns. The session itself is an HttpOnly cookie, never part of the body. */
export interface StudentAccessSignedIn {
  messId: string;
  messName: string;
}

export interface StudentDashboardLinkRevokeResponse {
  links: number;
  sessions: number;
}
