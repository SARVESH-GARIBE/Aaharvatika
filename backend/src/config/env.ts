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
});

export type Env = z.infer<typeof envSchema>;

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
  return result.data;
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
