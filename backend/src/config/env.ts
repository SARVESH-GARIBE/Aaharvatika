import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/**
 * Environment variables the backend needs, validated once at startup.
 * The app refuses to start with a missing or malformed value instead of
 * failing later in an unexpected place.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
    .default("info"),
  DATABASE_URL: z
    .string()
    .refine((value) => /^postgres(ql)?:\/\/.+/.test(value), {
      message: "must be a postgresql:// connection string",
    }),
  /** Absolute session lifetime in hours (default 7 days). */
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(168),
  /** Send the session cookie only over HTTPS. Defaults to true in production. */
  COOKIE_SECURE: z.enum(["true", "false"]).optional(),
  /**
   * Number of reverse proxies in front of the app whose X-Forwarded-For can be trusted
   * (needed for correct client IPs in rate limiting and audit logs). 0 = none.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
  /**
   * WhatsApp provider (W2). "disabled" (default): nothing is sent, messages wait. "mock": development only, records
   * messages in memory and never claims delivery; refused in production. A live Meta provider does not exist yet.
   */
  WHATSAPP_PROVIDER: z.enum(["disabled", "mock"]).default("disabled"),
}).refine((env) => !(env.NODE_ENV === "production" && env.WHATSAPP_PROVIDER === "mock"), {
  message: "the mock provider cannot be used in production",
  path: ["WHATSAPP_PROVIDER"],
});

type RawEnv = z.infer<typeof envSchema>;

export type Env = Omit<RawEnv, "COOKIE_SECURE"> & { COOKIE_SECURE: boolean };

export class EnvValidationError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid environment configuration:\n  - ${problems.join("\n  - ")}`);
    this.name = "EnvValidationError";
  }
}

/**
 * Validates a set of environment variables.
 * Error messages name the variable and the rule that failed but NEVER include
 * the value, because values such as DATABASE_URL contain secrets.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  // Treat `NAME=` (empty) the same as not set, so defaults apply and required
  // variables report "is required" instead of a confusing format error.
  const normalized = Object.fromEntries(
    Object.entries(source).map(([key, value]) => [key, value === "" ? undefined : value]),
  );
  const result = envSchema.safeParse(normalized);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => {
      const name = issue.path.join(".") || "(root)";
      return `${name}: ${issue.code === "invalid_type" ? "is required" : issue.message}`;
    });
    throw new EnvValidationError(problems);
  }
  const { COOKIE_SECURE, ...rest } = result.data;
  return {
    ...rest,
    COOKIE_SECURE: COOKIE_SECURE === undefined ? rest.NODE_ENV === "production" : COOKIE_SECURE === "true",
  };
}

/** backend/.env, resolved from this file so it works from src/ (tsx) and dist/ (node). */
const DEFAULT_ENV_FILE = fileURLToPath(new URL("../../.env", import.meta.url));

/**
 * Loads backend/.env if it exists (development convenience), then validates
 * process.env. Variables already set in the real environment take precedence,
 * so production platforms can inject configuration without a file.
 */
export function loadEnv(envFile: string = DEFAULT_ENV_FILE): Env {
  if (existsSync(envFile)) {
    process.loadEnvFile(envFile);
  }
  return parseEnv(process.env);
}
