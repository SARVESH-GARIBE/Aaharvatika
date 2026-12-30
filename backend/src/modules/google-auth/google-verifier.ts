import { createRemoteJWKSet, jwtVerify } from "jose";
import { AppError } from "../../shared/errors/app-error.js";

/** What a verified Google ID token says about the person. Nothing else from the token is used. */
export interface GoogleClaims {
  /** Google's stable id for the account. The ONLY thing an identity is matched on. */
  subject: string;
  email: string;
  name: string | null;
}

export interface GoogleVerifier {
  readonly enabled: boolean;
  /** Throws a 401 INVALID_GOOGLE_TOKEN for anything that is not a fresh, correctly signed token for this app. */
  verify(idToken: string): Promise<GoogleClaims>;
}

const INVALID = () => new AppError(401, "INVALID_GOOGLE_TOKEN", "Google sign-in could not be verified. Please try again");

export const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
const GOOGLE_JWKS = "https://www.googleapis.com/oauth2/v3/certs";
/** A sign-in token is used the moment it is issued. An older one is refused, which shrinks the replay window. */
export const GOOGLE_MAX_TOKEN_AGE = "10m";

/** No client ids configured: the button is off and every attempt is refused. */
export const disabledGoogleVerifier: GoogleVerifier = {
  enabled: false,
  async verify() {
    throw new AppError(503, "GOOGLE_NOT_CONFIGURED", "Google sign-in is not available on this server");
  },
};

/**
 * Checks the token's signature against Google's published keys (fetched and cached by `jose`), its issuer, that it was
 * issued for one of OUR client ids (audience), that it has not expired and is recent, and that Google itself says the
 * email is verified. The email in the token is trusted only because of that signature, never because a client sent it.
 */
export function createGoogleVerifier(clientIds: readonly string[], jwksUrl: string = GOOGLE_JWKS): GoogleVerifier {
  const ids = clientIds.map((c) => c.trim()).filter(Boolean);
  if (ids.length === 0) return disabledGoogleVerifier;
  const keys = createRemoteJWKSet(new URL(jwksUrl));
  return {
    enabled: true,
    async verify(idToken) {
      try {
        const { payload } = await jwtVerify(idToken, keys, { issuer: GOOGLE_ISSUERS, audience: ids, maxTokenAge: GOOGLE_MAX_TOKEN_AGE, algorithms: ["RS256"] });
        const { sub, email, email_verified: verified, name } = payload as { sub?: unknown; email?: unknown; email_verified?: unknown; name?: unknown };
        if (typeof sub !== "string" || sub === "" || typeof email !== "string" || email === "" || verified !== true) throw INVALID();
        return { subject: sub, email: email.trim().toLowerCase(), name: typeof name === "string" && name.trim() ? name.trim().slice(0, 100) : null };
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw INVALID(); // expired, wrong audience/issuer, bad signature, malformed: the same answer
      }
    },
  };
}
