import { pino, type DestinationStream, type Logger, type LevelWithSilent } from "pino";

export interface LoggerOptions {
  level: LevelWithSilent;
}

/**
 * Field names whose values must never appear in logs. Extend this list whenever a new
 * sensitive field is introduced.
 */
export const SENSITIVE_KEYS = [
  "password",
  "passwordHash",
  "token",
  "accessToken",
  "refreshToken",
  "otp",
  "phone",
  "databaseUrl",
  "upiId",
  // WhatsApp / Meta: the app secret and verify token, a stored (encrypted) access token and its cipher parts, any API key.
  "appSecret",
  "verifyToken",
  "secret",
  "apiKey",
  "tokenCiphertext",
  "tokenNonce",
  "tokenTag",
  // Embedded Signup: the one-time authorization code and the number's two-step verification PIN.
  "code",
  "pin",
];

/**
 * Pino redaction paths: each sensitive key at the top level and up to two objects deep
 * (pino wildcards are not recursive). Deeper objects are not covered — never log whole
 * request bodies or user records; log only the specific fields you need.
 */
export const REDACTED_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  'res.headers["set-cookie"]',
  ...SENSITIVE_KEYS.flatMap((key) => [key, `*.${key}`, `*.*.${key}`]),
];

/**
 * Structured JSON logger. One JSON object per line is what log platforms
 * ingest; for human-readable local output pipe through a pretty-printer.
 * `destination` lets tests capture output.
 */
export function createLogger(options: LoggerOptions, destination?: DestinationStream): Logger {
  return pino(
    {
      level: options.level,
      base: { service: "aaharvatika-backend" },
      timestamp: pino.stdTimeFunctions.isoTime,
      redact: { paths: REDACTED_PATHS, censor: "[Redacted]" },
    },
    destination,
  );
}
