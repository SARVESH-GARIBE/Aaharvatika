import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGoogleVerifier, disabledGoogleVerifier } from "../../src/modules/google-auth/google-verifier.js";

/** The real verifier, against a local key server in place of Google's. Nothing leaves the machine. */
const CLIENT = "123-abc.apps.googleusercontent.com";
let server: Server;
let url: string;
let privateKey: CryptoKey;
let other: CryptoKey;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  other = (await generateKeyPair("RS256")).privateKey;
  const jwk: JWK = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  server = createServer((_req, res) => res.setHeader("content-type", "application/json").end(JSON.stringify({ keys: [jwk] })));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/certs`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

interface Over { iss?: string; aud?: string; exp?: string | number; iat?: number; email?: string; verified?: unknown; sub?: string; key?: CryptoKey }
async function token(o: Over = {}) {
  const jwt = new SignJWT({ email: o.email ?? "Owner@Gmail.com", email_verified: "verified" in o ? o.verified : true, name: "Owner Name" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(o.iss ?? "https://accounts.google.com")
    .setAudience(o.aud ?? CLIENT)
    .setIssuedAt(o.iat ?? Math.floor(Date.now() / 1000))
    .setExpirationTime(o.exp ?? "5m");
  if (o.sub !== "") jwt.setSubject(o.sub ?? "1080001");
  return jwt.sign(o.key ?? privateKey);
}
const verifier = () => createGoogleVerifier([CLIENT], url);

describe("Google ID token verification", () => {
  it("accepts a fresh, correctly signed token for this app and lowercases the email", async () => {
    expect(await verifier().verify(await token())).toEqual({ subject: "1080001", email: "owner@gmail.com", name: "Owner Name" });
    expect(await verifier().verify(await token({ iss: "accounts.google.com" }))).toMatchObject({ subject: "1080001" });
  });

  it.each([
    ["a token for another app (audience)", { aud: "someone-else.apps.googleusercontent.com" }],
    ["a wrong issuer", { iss: "https://evil.example.com" }],
    ["an expired token", { exp: Math.floor(Date.now() / 1000) - 60, iat: Math.floor(Date.now() / 1000) - 600 }],
    ["an old token, even if not yet expired", { iat: Math.floor(Date.now() / 1000) - 3600, exp: "1h" }],
    ["an unverified email", { verified: false }],
    ["a missing email_verified", { verified: undefined }],
    ["a token signed with another key", { key: "other" }],
    ["a token with no subject", { sub: "" }],
  ] as [string, Over & { key?: CryptoKey | string }][])("refuses %s", async (_name, over) => {
    const o = { ...over, key: over.key === "other" ? other : undefined } as Over;
    await expect(verifier().verify(await token(o))).rejects.toMatchObject({ statusCode: 401, code: "INVALID_GOOGLE_TOKEN" });
  });

  it("refuses garbage, and an empty config disables Google instead of accepting anything", async () => {
    await expect(verifier().verify("not-a-jwt")).rejects.toMatchObject({ code: "INVALID_GOOGLE_TOKEN" });
    expect(createGoogleVerifier(["", " "], url)).toBe(disabledGoogleVerifier);
    expect(disabledGoogleVerifier.enabled).toBe(false);
    await expect(disabledGoogleVerifier.verify("x")).rejects.toMatchObject({ statusCode: 503, code: "GOOGLE_NOT_CONFIGURED" });
  });
});
