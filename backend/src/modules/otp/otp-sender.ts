import { AppError } from "../../shared/errors/app-error.js";

/**
 * Delivers a one-time code to a phone number by a channel that is NOT WhatsApp (SMS, or a verification service).
 * The mess's WhatsApp number is never used for sign-in codes.
 *
 * Implementations MUST NOT log the code or the full number, and must throw (never pretend) when delivery fails.
 * No provider is wired up: see docs/AUTHENTICATION.md ("OTP provider") for what has to be chosen and approved first.
 */
export interface OtpSender {
  /** False: no provider is configured, so no code can be delivered and the entry page says so. */
  readonly configured: boolean;
  send(message: { to: string; code: string; messName: string }): Promise<void>;
}

/** The default: nothing is sent, and asking for a code answers 503 instead of pretending. */
export const disabledOtpSender: OtpSender = {
  configured: false,
  async send() {
    throw new AppError(503, "OTP_NOT_CONFIGURED", "Sign-in codes cannot be sent yet. Ask the mess for your personal link instead");
  },
};

/** Text of the message every provider sends. */
export const otpText = (messName: string, code: string) => `${code} is your AaharVatika code for ${messName}. It works for 10 minutes, once. Never share it.`;
