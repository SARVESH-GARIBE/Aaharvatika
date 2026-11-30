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
      PORT: 4000,
      LOG_LEVEL: "info",
      DATABASE_URL: SECRET_URL,
    });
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
