import { describe, expect, it } from "vitest";
import { parseEnv } from "../../src/config/env.js";
import { DEFAULT_APP_KEY, isKnownAppKey, parseExtraApps } from "../../src/modules/whatsapp/meta-apps.js";

const PRIMARY = { appSecret: "primary-app-secret-0123456789", verifyToken: "primary-verify-token-0123456789" };
const entry = (o: Record<string, unknown> = {}) => ({ key: "test-app", appSecret: "second-app-secret-0123456789", verifyToken: "second-verify-token-0123456789", ...o });
const parse = (list: unknown, primary = PRIMARY) => parseExtraApps(JSON.stringify(list), primary);

describe("WHATSAPP_EXTRA_APPS", () => {
  it("is empty when unset, so the server behaves as before", () => {
    expect(parseExtraApps(undefined, PRIMARY)).toEqual({ apps: {} });
    expect(parseExtraApps("  ", PRIMARY)).toEqual({ apps: {} });
  });

  it("reads each app's own secret and verify token by key", () => {
    const r = parse([entry(), entry({ key: "third-app", appSecret: "third-app-secret-0123456789", verifyToken: "third-verify-token-0123456789", appId: "1925836908415351" })]);
    expect(r).toEqual({
      apps: {
        "test-app": { appSecret: "second-app-secret-0123456789", verifyToken: "second-verify-token-0123456789" },
        "third-app": { appSecret: "third-app-secret-0123456789", verifyToken: "third-verify-token-0123456789" },
      },
    });
  });

  it.each([
    ["not JSON", "{oops"],
    ["not a list", JSON.stringify({ key: "x" })],
    ["an empty list", "[]"],
  ])("refuses %s", (_n, raw) => {
    expect("problem" in parseExtraApps(raw, PRIMARY)).toBe(true);
  });

  it("refuses bad keys, a reserved key, a repeated key and unknown fields", () => {
    for (const bad of [entry({ key: "UPPER" }), entry({ key: "a" }), entry({ key: "has space" }), entry({ key: "../x" }), entry({ key: DEFAULT_APP_KEY }), entry({ extra: true })]) {
      expect("problem" in parse([bad]), JSON.stringify(bad.key)).toBe(true);
    }
    expect("problem" in parse([entry(), entry()])).toBe(true);
  });

  it("keeps the apps independent: short or shared secrets and tokens are refused", () => {
    expect("problem" in parse([entry({ appSecret: "short" })])).toBe(true);
    expect("problem" in parse([entry({ verifyToken: "short" })])).toBe(true);
    expect("problem" in parse([entry({ appSecret: PRIMARY.appSecret })])).toBe(true);
    expect("problem" in parse([entry({ verifyToken: PRIMARY.verifyToken })])).toBe(true);
    expect("problem" in parse([entry(), entry({ key: "other-app", verifyToken: "second-verify-token-0123456789" })])).toBe(true);
    expect("problem" in parse([entry(), entry({ key: "other-app", appSecret: "second-app-secret-0123456789" })])).toBe(true);
  });

  it("never puts a secret or token in the problem text", () => {
    const problems = [parse([entry({ appSecret: PRIMARY.appSecret })]), parse([entry(), entry()]), parse([entry({ verifyToken: "short" })])].map((r) => ("problem" in r ? r.problem : ""));
    for (const text of problems) for (const secret of [PRIMARY.appSecret, PRIMARY.verifyToken, "second-app-secret-0123456789", "second-verify-token-0123456789"]) expect(text).not.toContain(secret);
  });

  it("knows the original app and the configured ones only", () => {
    const extras = { "test-app": PRIMARY };
    expect(isKnownAppKey(DEFAULT_APP_KEY, extras)).toBe(true);
    expect(isKnownAppKey("test-app", extras)).toBe(true);
    expect(isKnownAppKey("other-app", extras)).toBe(false);
    expect(isKnownAppKey("constructor", extras)).toBe(false);
  });
});

describe("the server's environment with extra apps", () => {
  const META = { DATABASE_URL: "postgresql://u:p@h/db", WHATSAPP_PROVIDER: "meta", WHATSAPP_APP_SECRET: PRIMARY.appSecret, WHATSAPP_WEBHOOK_VERIFY_TOKEN: PRIMARY.verifyToken };

  it("accepts a valid list and leaves the original settings alone", () => {
    const env = parseEnv({ ...META, WHATSAPP_EXTRA_APPS: JSON.stringify([entry()]) });
    expect(env.WHATSAPP_APP_SECRET).toBe(PRIMARY.appSecret);
    expect(env.WHATSAPP_EXTRA_APPS).toContain("test-app");
  });

  it("needs the meta provider, and refuses a list that shares the original secret (without printing it)", () => {
    expect(() => parseEnv({ DATABASE_URL: META.DATABASE_URL, WHATSAPP_EXTRA_APPS: JSON.stringify([entry()]) })).toThrow();
    let message = "";
    try {
      parseEnv({ ...META, WHATSAPP_EXTRA_APPS: JSON.stringify([entry({ appSecret: PRIMARY.appSecret })]) });
    } catch (err) {
      message = err instanceof Error ? `${err.message} ${JSON.stringify(err)}` : String(err);
    }
    expect(message).not.toBe("");
    for (const secret of [PRIMARY.appSecret, PRIMARY.verifyToken, "second-verify-token-0123456789"]) expect(message).not.toContain(secret);
  });

  it("works unchanged without the variable", () => {
    expect(parseEnv(META).WHATSAPP_EXTRA_APPS).toBeUndefined();
  });
});
