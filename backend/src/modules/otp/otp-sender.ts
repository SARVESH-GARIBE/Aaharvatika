import { AppError } from "../../shared/errors/app-error.js";

/**
 * Delivers a one-time code to a phone number by a channel that is NOT WhatsApp (SMS, or a verification service).
 * Dine-in students prove their number this way; WhatsApp is reserved for tiffin students and is never used for sign-in
 * codes of students who scan the Kitchen QR.
 *
 * Implementations MUST NOT log the code or the full number, and must throw (never pretend) when delivery fails.
 * No provider is wired up yet: see docs/OTP_PROVIDER.md for what has to be chosen and approved before one is.
 */
export interface OtpSender {
  /** False: no provider is configured, so no code can be delivered and the sign-in page says so. */
  readonly configured: boolean;
  send(message: { to: string; code: string; messName: string }): Promise<void>;
}

/** The default: nothing is sent, and asking for a code answers 503 instead of pretending. */
export const disabledOtpSender: OtpSender = {
  configured: false,
  async send() {
    throw new AppError(503, "OTP_NOT_CONFIGURED", "Sign-in codes cannot be sent yet. Please ask the kitchen to record your meal");
  },
};

/** Text of the message every provider sends. */
export const otpText = (messName: string, code: string) =>
  `${code} is your AaharVatika code for ${messName}. It works for 10 minutes, once. Never share it.`;
