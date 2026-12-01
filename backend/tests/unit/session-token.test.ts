import { describe, expect, it } from "vitest";
import {
  generateSessionToken,
  hashSessionToken,
  isWellFormedToken,
  readCookie,
  sessionCookieName,
  sessionCookieOptions,
} from "../../src/modules/auth/session-token.js";

describe("session tokens", () => {
  it("are 256-bit base64url values and never repeat", () => {
    const tokens = new Set(Array.from({ length: 1_000 }, generateSessionToken));
    expect(tokens.size).toBe(1_000);
    for (const token of tokens) expect(isWellFormedToken(token)).toBe(true);
    expect(Buffer.from([...tokens][0] ?? "", "base64url")).toHaveLength(32);
  });

  it("are stored as a SHA-256 hex digest, not the raw value", () => {
    const token = generateSessionToken();
    const hash = hashSessionToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(token);
    expect(hashSessionToken(token)).toBe(hash);
  });

  it.each([undefined, "", "short", "a".repeat(44), "has space in it xxxxxxxxxxxxxxxxxxxxxxxxxxx", "x'; DROP TABLE sessions;--aaaaaaaaaaaaaaa"])(
    "rejects malformed token %j before any database lookup",
    (token) => {
      expect(isWellFormedToken(token)).toBe(false);
    },
  );
});

describe("session cookie", () => {
  it("uses the __Host- prefix only when Secure", () => {
    expect(sessionCookieName(true)).toBe("__Host-aaharvatika_session");
    expect(sessionCookieName(false)).toBe("aaharvatika_session");
  });

  it("is HttpOnly, SameSite=Lax, Path=/", () => {
    expect(sessionCookieOptions(true, 1_000)).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: 1_000,
    });
  });

  it("is read from a Cookie header among other cookies", () => {
    const header = "theme=dark; aaharvatika_session=abc123; other=x=y";
    expect(readCookie(header, "aaharvatika_session")).toBe("abc123");
    expect(readCookie(header, "other")).toBe("x=y");
    expect(readCookie(header, "missing")).toBeUndefined();
    expect(readCookie(undefined, "aaharvatika_session")).toBeUndefined();
    expect(readCookie("xaaharvatika_session=evil", "aaharvatika_session")).toBeUndefined();
  });
});
