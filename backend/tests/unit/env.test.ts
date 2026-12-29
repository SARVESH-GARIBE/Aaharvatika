import { describe, expect, it } from "vitest";
import { EnvValidationError, parseEnv } from "../../src/config/env.js";

const SECRET_URL = "postgresql://app:Sup3rS3cretPassw0rd@db.example.com:5432/aaharvatika";

function expectEnvError(source: Record<string, string | undefined>): EnvValidationError {
  try {
    parseEnv(source);
  } catch (err) {
    expect(err).toBeInstanceOf(EnvValidationError);
    return err as EnvValidationError;
  }
  throw new Error("expected parseEnv to throw");
}

describe("parseEnv", () => {
  it("applies defaults when only DATABASE_URL is provided", () => {
    expect(parseEnv({ DATABASE_URL: SECRET_URL })).toEqual({
      NODE_ENV: "development",
      OSRM_TIMEOUT_MS: 2500,
      PLATFORM_BILLING_PAYMENTS: "false",
      PORT: 4000,
      LOG_LEVEL: "info",
      DATABASE_URL: SECRET_URL,
      SESSION_TTL_HOURS: 168,
      COOKIE_SECURE: false,
      TRUST_PROXY_HOPS: 0,
      WHATSAPP_PROVIDER: "disabled",
      EXPENSE_AI_STRUCTURING: "false",
      EXPENSE_AI_VISION: "false",
      WHATSAPP_GRAPH_API_VERSION: "v23.0",
      WHATSAPP_TEMPLATE_LANGUAGE: "en",
      GEMINI_MODEL: "gemini-3.5-flash-lite",
      EMAIL_PROVIDER: "disabled",
      REQUIRE_EMAIL_VERIFICATION: "false",
      AI_AGENT_ENABLED: "false",
    });
  });

  it("keeps the AI agents off by default, and refuses to switch them on without a Gemini key", () => {
    expect(() => parseEnv({ DATABASE_URL: SECRET_URL, AI_AGENT_ENABLED: "true" })).toThrow(/GEMINI_API_KEY/);
    expect(parseEnv({ DATABASE_URL: SECRET_URL, AI_AGENT_ENABLED: "true", GEMINI_API_KEY: "test-key-0123456789abcdef" }).AI_AGENT_ENABLED).toBe("true");
  });

  it("refuses the mock WhatsApp provider in production", () => {
    expect(parseEnv({ DATABASE_URL: SECRET_URL, WHATSAPP_PROVIDER: "mock" }).WHATSAPP_PROVIDER).toBe("mock");
    expect(() => parseEnv({ DATABASE_URL: SECRET_URL, NODE_ENV: "production", WHATSAPP_PROVIDER: "mock" })).toThrow(/WHATSAPP_PROVIDER/);
    expect(() => parseEnv({ DATABASE_URL: SECRET_URL, WHATSAPP_PROVIDER: "meta" })).toThrow(/WHATSAPP_PROVIDER/);
  });

  it("makes session cookies Secure by default in production only", () => {
    expect(parseEnv({ DATABASE_URL: SECRET_URL, NODE_ENV: "production" }).COOKIE_SECURE).toBe(true);
    expect(parseEnv({ DATABASE_URL: SECRET_URL, NODE_ENV: "development" }).COOKIE_SECURE).toBe(false);
    expect(parseEnv({ DATABASE_URL: SECRET_URL, NODE_ENV: "production", COOKIE_SECURE: "false" }).COOKIE_SECURE).toBe(false);
    expect(parseEnv({ DATABASE_URL: SECRET_URL, COOKIE_SECURE: "true" }).COOKIE_SECURE).toBe(true);
  });

  it.each([
    ["SESSION_TTL_HOURS", "0"],
    ["SESSION_TTL_HOURS", "721"],
    ["COOKIE_SECURE", "yes"],
    ["TRUST_PROXY_HOPS", "-1"],
    ["TRUST_PROXY_HOPS", "11"],
  ])("rejects invalid %s=%s", (name, value) => {
    const error = expectEnvError({ DATABASE_URL: SECRET_URL, [name]: value });
    expect(error.problems.some((p) => p.startsWith(`${name}:`))).toBe(true);
  });

  it("accepts both postgres:// and postgresql:// schemes", () => {
    expect(parseEnv({ DATABASE_URL: "postgres://u:p@h/db" }).DATABASE_URL).toBe("postgres://u:p@h/db");
    expect(parseEnv({ DATABASE_URL: "postgresql://u:p@h/db" }).DATABASE_URL).toBe("postgresql://u:p@h/db");
  });

  it("coerces PORT from string to number", () => {
    expect(parseEnv({ DATABASE_URL: SECRET_URL, PORT: "8080" }).PORT).toBe(8080);
  });

  it.each(["0", "65536", "abc", "80.5", "-1"])("rejects invalid PORT %s", (port) => {
    const error = expectEnvError({ DATABASE_URL: SECRET_URL, PORT: port });
    expect(error.problems.some((p) => p.startsWith("PORT:"))).toBe(true);
  });

  it("rejects a missing DATABASE_URL", () => {
    const error = expectEnvError({});
    expect(error.problems).toContain("DATABASE_URL: is required");
  });

  it("rejects an empty DATABASE_URL as missing", () => {
    const error = expectEnvError({ DATABASE_URL: "" });
    expect(error.problems).toContain("DATABASE_URL: is required");
  });

  it("treats empty optional variables as unset so defaults apply", () => {
    const env = parseEnv({ DATABASE_URL: SECRET_URL, PORT: "", LOG_LEVEL: "", NODE_ENV: "" });
    expect(env).toMatchObject({ PORT: 4000, LOG_LEVEL: "info", NODE_ENV: "development" });
  });

  it("rejects a non-PostgreSQL DATABASE_URL", () => {
    const error = expectEnvError({ DATABASE_URL: "mysql://u:p@h/db" });
    expect(error.problems).toContain("DATABASE_URL: must be a postgresql:// connection string");
  });

  it("rejects unknown NODE_ENV and LOG_LEVEL values", () => {
    const error = expectEnvError({ DATABASE_URL: SECRET_URL, NODE_ENV: "staging", LOG_LEVEL: "loud" });
    expect(error.problems.some((p) => p.startsWith("NODE_ENV:"))).toBe(true);
    expect(error.problems.some((p) => p.startsWith("LOG_LEVEL:"))).toBe(true);
  });

  it("reports every problem at once", () => {
    const error = expectEnvError({ PORT: "abc", NODE_ENV: "staging" });
    expect(error.problems).toHaveLength(3);
  });

  it("never includes variable values in the error message", () => {
    const error = expectEnvError({ DATABASE_URL: SECRET_URL, PORT: "not-a-port-Sup3rS3cret" });
    expect(error.message).not.toContain("Sup3rS3cret");
    expect(JSON.stringify(error.problems)).not.toContain("Sup3rS3cret");
  });
});

describe("WhatsApp Embedded Signup variables", () => {
  const meta = { DATABASE_URL: SECRET_URL, WHATSAPP_PROVIDER: "meta", WHATSAPP_APP_SECRET: "a".repeat(32), WHATSAPP_WEBHOOK_VERIFY_TOKEN: "v".repeat(32) };
  const signup = { WHATSAPP_APP_ID: "123456789", WHATSAPP_ES_CONFIG_ID: "987654321", WHATSAPP_TOKEN_KEYS: `1:${Buffer.alloc(32, 7).toString("base64")}` };

  it("meta needs no platform-wide token or number, with or without signup", () => {
    expect(parseEnv(meta).WHATSAPP_PROVIDER).toBe("meta");
    expect(parseEnv({ ...meta, ...signup }).WHATSAPP_APP_ID).toBe("123456789");
  });

  it("accepts token keys alone, and wants the button's variables together with a valid key", () => {
    expect(parseEnv({ ...meta, WHATSAPP_TOKEN_KEYS: signup.WHATSAPP_TOKEN_KEYS }).WHATSAPP_TOKEN_KEYS).toBeDefined();
    for (const name of ["WHATSAPP_APP_ID", "WHATSAPP_TOKEN_KEYS"]) expect(() => parseEnv({ ...meta, ...signup, [name]: undefined })).toThrow(/WHATSAPP/);
    expect(() => parseEnv({ DATABASE_URL: SECRET_URL, ...signup })).toThrow(/WHATSAPP/);
    expect(() => parseEnv({ ...meta, ...signup, WHATSAPP_TOKEN_KEYS: "1:too-short" })).toThrow(/WHATSAPP_TOKEN_KEYS/);
  });

  it("starts with messaging on and Embedded Signup off when only the configuration id is missing", () => {
    const { WHATSAPP_ES_CONFIG_ID: _omit, ...withoutConfig } = signup;
    const env = parseEnv({ ...meta, ...withoutConfig });
    expect(env.WHATSAPP_PROVIDER).toBe("meta");
    expect(env.WHATSAPP_APP_SECRET).toBe("a".repeat(32));
    expect(env.WHATSAPP_WEBHOOK_VERIFY_TOKEN).toBe("v".repeat(32));
    expect(env.WHATSAPP_APP_ID).toBe("123456789");
    expect(env.WHATSAPP_TOKEN_KEYS).toBe(signup.WHATSAPP_TOKEN_KEYS);
    expect(env.WHATSAPP_ES_CONFIG_ID).toBeUndefined();
    // An empty value (NAME=) counts as not set.
    expect(parseEnv({ ...meta, ...withoutConfig, WHATSAPP_ES_CONFIG_ID: "" }).WHATSAPP_ES_CONFIG_ID).toBeUndefined();
  });

  it("still validates what is set: the meta provider's secrets, the app id, the keys, and a configuration id without them", () => {
    const { WHATSAPP_ES_CONFIG_ID: _omit, ...withoutConfig } = signup;
    expect(() => parseEnv({ ...meta, ...withoutConfig, WHATSAPP_APP_SECRET: undefined })).toThrow(/WHATSAPP_APP_SECRET/);
    expect(() => parseEnv({ ...meta, ...withoutConfig, WHATSAPP_WEBHOOK_VERIFY_TOKEN: undefined })).toThrow(/WHATSAPP_WEBHOOK_VERIFY_TOKEN/);
    expect(() => parseEnv({ ...meta, ...withoutConfig, WHATSAPP_APP_ID: "not-numeric" })).toThrow(/WHATSAPP_APP_ID/);
    expect(() => parseEnv({ ...meta, ...withoutConfig, WHATSAPP_TOKEN_KEYS: undefined })).toThrow(/WHATSAPP_TOKEN_KEYS/);
    expect(() => parseEnv({ ...meta, WHATSAPP_ES_CONFIG_ID: "987654321", WHATSAPP_TOKEN_KEYS: signup.WHATSAPP_TOKEN_KEYS })).toThrow(/WHATSAPP_APP_ID/);
    expect(() => parseEnv({ ...meta, WHATSAPP_PROVIDER: "mock", ...withoutConfig })).toThrow(/WHATSAPP_PROVIDER/);
  });

  it("with all of them set, signup is configured as before", () => {
    const env = parseEnv({ ...meta, ...signup });
    expect([env.WHATSAPP_APP_ID, env.WHATSAPP_ES_CONFIG_ID]).toEqual(["123456789", "987654321"]);
  });
});
