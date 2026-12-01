import { describe, expect, it } from "vitest";
import { DEFAULT_SCRYPT_PARAMS, hashPassword, verifyPassword } from "../../src/modules/auth/password.js";

const FAST = { N: 2 ** 10, r: 8, p: 1 };

describe("password hashing (scrypt)", () => {
  it("uses OWASP-recommended production parameters", () => {
    expect(DEFAULT_SCRYPT_PARAMS).toEqual({ N: 2 ** 17, r: 8, p: 1 });
  });

  it("produces a self-describing hash that never contains the password", async () => {
    const hash = await hashPassword("correct horse battery staple", FAST);
    expect(hash).toMatch(/^scrypt\$1024\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    expect(hash).not.toContain("correct horse");
  });

  it("verifies the right password and rejects a wrong one", async () => {
    const hash = await hashPassword("correct horse battery staple", FAST);
    await expect(verifyPassword("correct horse battery staple", hash)).resolves.toBe(true);
    await expect(verifyPassword("correct horse battery stapl", hash)).resolves.toBe(false);
    await expect(verifyPassword("", hash)).resolves.toBe(false);
  });

  it("salts every hash (same password → different hashes)", async () => {
    const [a, b] = await Promise.all([hashPassword("same password!", FAST), hashPassword("same password!", FAST)]);
    expect(a).not.toBe(b);
  });

  it("normalizes Unicode so visually identical passwords match (NFKC)", async () => {
    const composed = "café-password"; // é as one code point
    const decomposed = "café-password"; // e + combining accent
    const hash = await hashPassword(composed, FAST);
    await expect(verifyPassword(decomposed, hash)).resolves.toBe(true);
  });

  it("verifies hashes made with the full production parameters", async () => {
    const hash = await hashPassword("production-cost password", DEFAULT_SCRYPT_PARAMS);
    await expect(verifyPassword("production-cost password", hash)).resolves.toBe(true);
  });

  it.each([
    ["empty", ""],
    ["wrong algorithm", "bcrypt$10$abc"],
    ["missing parts", "scrypt$1024$8$1$salt"],
    ["N not a power of two", "scrypt$1000$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"],
    ["absurd cost (DoS guard)", "scrypt$1073741824$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"],
    ["wrong key length", "scrypt$1024$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAA"],
  ])("returns false (never throws) for a malformed stored hash: %s", async (_label, stored) => {
    await expect(verifyPassword("anything", stored)).resolves.toBe(false);
  });
});
