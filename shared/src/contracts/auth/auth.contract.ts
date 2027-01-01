import { z } from "zod";
import { MESS_ROLES } from "../../permissions.js";

/** Emails are compared case-insensitively: always trimmed and lower-cased. */
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email({ message: "Invalid email address" }));

/**
 * WhatsApp phone number, normalized to E.164 ("+" country code + number, e.g. +919876543210).
 * Spaces, hyphens, dots and brackets are removed. Nothing is ever guessed or repaired:
 *   - a number without "+" and country code is rejected;
 *   - a "(0)" trunk prefix is rejected (removing only the brackets would give a DIFFERENT number);
 *   - Indian numbers (+91) must be exactly 10 digits starting 6–9 (the mobile range).
 * Format checks cannot catch a wrong-but-valid number; see the student confirmation gate.
 */
export const phoneSchema = z
  .string()
  .max(32, "Phone number is too long")
  .refine((value) => !/\(\s*0\s*\)/.test(value), 'Remove the "(0)" from the phone number')
  .transform((value) => value.replace(/[\s\-().]/g, ""))
  .pipe(
    z
      .string()
      .regex(/^\+[1-9]\d{7,14}$/, "Phone must be in international format, e.g. +919876543210")
      .refine((value) => !value.startsWith("+91") || /^\+91[6-9]\d{9}$/.test(value), "Not a valid Indian mobile number"),
  );

/**
 * Passwords are never trimmed or otherwise altered.
 * Length rules follow NIST SP 800-63B: a minimum length and a generous maximum. Composition rules (capitals, symbols) are
 * not required; instead the passwords everybody tries first are refused: a short list of the most common ones, one
 * character repeated, a plain run of digits or letters, and anything built from the product's own name.
 */
const COMMON_PASSWORDS: ReadonlySet<string> = new Set([
  "password", "password1", "password12", "password123", "passw0rd123", "qwertyuiop", "qwerty12345", "qwerty123456", "1234567890", "12345678910",
  "0123456789", "1q2w3e4r5t", "1qaz2wsx3edc", "iloveyou12", "iloveyou123", "letmein1234", "welcome123", "welcome1234", "admin12345", "administrator",
  "abc1234567", "abcd123456", "abcdefghij", "changeme123", "trustno1234", "monkey1234", "dragon1234", "football123", "baseball123", "sunshine123",
  "princess123", "superman123", "master12345", "login12345", "india12345", "india123456", "krishna123", "ganesh1234", "shivaji123", "mumbai12345",
]);

/** The weakness, in words, or null when the password is acceptable. Exported so both the forms and the server say the same thing. */
export function passwordWeakness(password: string): string | null {
  const lower = password.toLowerCase();
  const letters = lower.replace(/[^a-z0-9]/g, "");
  if (COMMON_PASSWORDS.has(lower) || COMMON_PASSWORDS.has(letters)) return "That password is too common. Choose something harder to guess";
  if (new Set(lower).size < 4) return "Use more different characters";
  if (/^\d+$/.test(password)) return "Use more than digits";
  if (letters.includes("aaharvatika")) return "Do not build the password from the product's name";
  const sequence = "abcdefghijklmnopqrstuvwxyz0123456789";
  if (letters.length >= 10 && (sequence.includes(letters) || sequence.split("").reverse().join("").includes(letters))) return "Do not use a plain run of letters or digits";
  return null;
}

export const passwordSchema = z
  .string()
  .min(10, "Password must be at least 10 characters")
  .max(128, "Password must be at most 128 characters")
  .superRefine((value, ctx) => {
    const weakness = passwordWeakness(value);
    if (weakness) ctx.addIssue({ code: "custom", message: weakness });
  });

export const registerRequestSchema = z.object({
  email: emailSchema,
  name: z.string().trim().min(1, "Name is required").max(100),
  password: passwordSchema,
}).superRefine((value, ctx) => {
  const local = value.email.split("@")[0] ?? "";
  if (local.length >= 4 && value.password.toLowerCase().includes(local.toLowerCase())) ctx.addIssue({ code: "custom", path: ["password"], message: "Do not build the password from your email address" });
});
export type RegisterRequest = z.infer<typeof registerRequestSchema>;

/** Email OTP registration: start (sends a code), resend, then verify (creates the account and signs in). */
export const verifyEmailRequestSchema = z.object({
  email: emailSchema,
  code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code"),
});
export type VerifyEmailRequest = z.infer<typeof verifyEmailRequestSchema>;
export const resendCodeRequestSchema = z.object({ email: emailSchema });
export type ResendCodeRequest = z.infer<typeof resendCodeRequestSchema>;
/** How sign-up works on this server, so the sign-up page can follow it. Public; contains no secrets. */
export interface AuthConfigResponse {
  /** True: sign-up needs the emailed 6-digit code (register/start → register/verify). False: POST /auth/register creates the account directly. */
  emailVerificationRequired: boolean;
}
export interface RegistrationStartedResponse {
  email: string;
  expiresAt: string;
  /** When the next code may be requested. */
  resendAvailableAt: string;
}

/** Forgotten password: ask for a link by email, then set a new password with the token from that link. */
export const forgotPasswordRequestSchema = z.object({ email: emailSchema });
export type ForgotPasswordRequest = z.infer<typeof forgotPasswordRequestSchema>;
export const resetPasswordRequestSchema = z.object({ token: z.string().min(20).max(200), newPassword: passwordSchema });
export type ResetPasswordRequest = z.infer<typeof resetPasswordRequestSchema>;
export interface PasswordResetAvailabilityResponse {
  /** False: no email provider (or app address) is configured, so no reset link can be sent. */
  available: boolean;
}
export interface PasswordResetRequestedResponse {
  /** False only with the development console sender, which writes the email to the server log instead of sending it. */
  delivered: boolean;
}

export const loginRequestSchema = z.object({
  email: emailSchema,
  // Do not apply the length rules here: a wrong password should get the same
  // "invalid credentials" answer, not a validation error that leaks policy details.
  password: z.string().min(1).max(1024),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export interface PublicUser {
  id: string;
  /** Dashboard users always have an email; it is null only for WhatsApp-only users. */
  email: string | null;
  name: string;
}

export interface MembershipSummary {
  messId: string;
  messName: string;
  messStatus: "PENDING" | "ACTIVE" | "SUSPENDED";
  role: (typeof MESS_ROLES)[number];
}

/** Interface languages: English, Marathi, Hindi. */
export const LANGUAGES = ["en", "mr", "hi"] as const;
export type Language = (typeof LANGUAGES)[number];
export const updateLanguageSchema = z.object({ language: z.enum(LANGUAGES) });
export type UpdateLanguageRequest = z.infer<typeof updateLanguageSchema>;

/** Body of GET /auth/me and of successful register/login responses. */
export interface CurrentUserResponse {
  /** True for the shared, read-only demo account. */
  demo?: boolean;
  user: PublicUser;
  /** The signed-in person's own interface language (never another user's). */
  language: Language;
  memberships: MembershipSummary[];
}

/** GET /auth/demo: the public demo sign-in, only when the server has it switched on. */
export type DemoAccountResponse = { enabled: false } | { enabled: true; email: string; password: string };

/** The signed-in messwala's own account (GET/PATCH /auth/profile). */
export interface ProfileResponse {
  name: string;
  email: string | null;
  phone: string | null;
  createdAt: string;
}
export const updateProfileSchema = z.object({ name: z.string().trim().min(1, "Name is required").max(100) });
export type UpdateProfileRequest = z.infer<typeof updateProfileSchema>;
export const changePasswordSchema = z
  .object({ currentPassword: z.string().min(1, "Enter your current password").max(128), newPassword: passwordSchema })
  .refine((v) => v.currentPassword !== v.newPassword, { path: ["newPassword"], message: "Choose a different password" });
export type ChangePasswordRequest = z.infer<typeof changePasswordSchema>;
