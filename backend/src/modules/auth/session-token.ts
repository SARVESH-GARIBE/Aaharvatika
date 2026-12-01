import { createHash, randomBytes } from "node:crypto";
import type { CookieOptions } from "express";

/**
 * Session tokens are 256-bit random values sent to the browser in an HttpOnly cookie.
 * The database stores only their SHA-256 hash, so a database leak does not expose
 * usable sessions. (A fast hash is fine here: the token has full entropy and
 * cannot be guessed, unlike a password.)
 */
const TOKEN_BYTES = 32;
/** base64url of 32 bytes is exactly 43 characters. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function generateSessionToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url");
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Rejects anything that cannot be a token we issued, before it reaches the database. */
export function isWellFormedToken(token: string | undefined): token is string {
  return token !== undefined && TOKEN_PATTERN.test(token);
}

/**
 * Cookie name. With HTTPS the `__Host-` prefix makes browsers enforce Secure,
 * Path=/ and no Domain attribute, so a sibling subdomain cannot overwrite it.
 */
export function sessionCookieName(secure: boolean): string {
  return secure ? "__Host-aaharvatika_session" : "aaharvatika_session";
}

export function sessionCookieOptions(secure: boolean, maxAgeMs: number): CookieOptions {
  return {
    httpOnly: true, // not readable by JavaScript (limits XSS impact)
    secure,
    sameSite: "lax", // not sent on cross-site POST/PUT/PATCH/DELETE (CSRF defence, layer 1)
    path: "/",
    maxAge: maxAgeMs,
  };
}

/** Minimal Cookie header reader — avoids a dependency for one value. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) {
      return part.slice(index + 1).trim();
    }
  }
  return undefined;
}
