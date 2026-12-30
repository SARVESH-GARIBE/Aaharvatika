/**
 * "Continue with Google" for messwalas. The client sends the ID token Google gave it (never an email address); the
 * server verifies the token itself. An existing AaharVatika account is linked only from inside that account, after its
 * password is checked again. Kitchen staff, delivery partners and students do not use Google here.
 */
import { z } from "zod";

const idToken = z.string().min(100, "Invalid Google sign-in").max(4096, "Invalid Google sign-in");

export const googleLoginSchema = z.object({ idToken });
export type GoogleLoginRequest = z.infer<typeof googleLoginSchema>;

export const googleLinkSchema = z.object({ idToken, password: z.string().min(1).max(128) });
export type GoogleLinkRequest = z.infer<typeof googleLinkSchema>;

export interface GoogleConfigResponse {
  /** False: this server has no Google client ids set, so the button must not be shown. */
  enabled: boolean;
}

export interface GoogleLinkResponse {
  linked: true;
  /** The Google account's email, for display ("Linked: you@gmail.com"). */
  email: string | null;
}
