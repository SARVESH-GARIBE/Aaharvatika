import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { parseExtraApps } from "../modules/whatsapp/meta-apps.js";
import { parseUpiKeys } from "../modules/upi/upi-cipher.js";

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
  WHATSAPP_PROVIDER: z.enum(["disabled", "mock", "meta"]).default("disabled"),
  /** W5 (Meta WhatsApp Cloud API). All four are required when WHATSAPP_PROVIDER=meta; never logged. */
  /** Password of the public read-only demo account (shown on the demo page). Unset = demo sign-in off. */
  DEMO_ACCOUNT_PASSWORD: z.string().min(10).max(128).optional(),
  /**
   * Comma-separated ids of the messes that may receive the demo PDF import (QA and client demo messes). Unset: the
   * import is off. Only the operator can add to it; nothing in the app can mark a mess as a demo.
   */
  DEMO_IMPORT_MESS_IDS: z.string().optional(),
  /** "true" lets Gemini lay out OCR text from receipts when the built-in rules cannot (needs GEMINI_API_KEY). Off by default. */
  EXPENSE_AI_STRUCTURING: z.enum(["true", "false"]).default("false"),
  /** "true" sends each scanned receipt PHOTO to Gemini to be read, once per scan (needs GEMINI_API_KEY). Off by default. */
  EXPENSE_AI_VISION: z.enum(["true", "false"]).default("false"),
  /**
   * Razorpay TEST MODE payments. Deliberately not validated here: an incomplete or wrong payment configuration must
   * switch payments off (see modules/razorpay/razorpay.config.ts), never stop the app from starting.
   */
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  RAZORPAY_TEST_MESS_IDS: z.string().optional(),
  /**
   * "true" lets messwalas pay their monthly AaharVatika invoice online, through the same Razorpay account and keys as
   * above (Test Mode only for now). Off by default; invoices and billing history work without it.
   */
  PLATFORM_BILLING_PAYMENTS: z.enum(["true", "false"]).default("false"),
  /**
   * AES-256-GCM keys for messwalas' UPI IDs: "1:<base64 of 32 random bytes>"; add "2:…" after a comma to rotate. Unset:
   * the app runs and UPI IDs cannot be saved. Set but malformed: the app refuses to start.
   */
  UPI_ENCRYPTION_KEYS: z.string().optional(),
  /** Embedded Signup (the dashboard's Connect button). Set both, with WHATSAPP_TOKEN_KEYS, or neither. */
  WHATSAPP_APP_ID: z.string().regex(/^\d{5,32}$/, "must be the numeric Meta app id").optional(),
  WHATSAPP_ES_CONFIG_ID: z.string().regex(/^\d{5,32}$/, "must be the Embedded Signup configuration id").optional(),
  /** Encrypts each mess's WhatsApp token: "1:<base64 of 32 random bytes>", comma-separated when rotating. */
  WHATSAPP_TOKEN_KEYS: z.string().optional(),
  WHATSAPP_APP_SECRET: z.string().min(16).optional(),
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: z.string().min(16, "must be at least 16 characters").optional(),
  /**
   * More Meta apps (each with its own secret and verify token), as JSON: [{"key":"test","appSecret":"…","verifyToken":"…"}].
   * Each posts to /api/v1/whatsapp/webhook/apps/<key>. Unset: only the original app. Never logged.
   */
  WHATSAPP_EXTRA_APPS: z.string().optional(),
  WHATSAPP_GRAPH_API_VERSION: z.string().regex(/^v\d+\.\d+$/, "must look like v23.0").default("v23.0"),
  /** Approved templates for business-initiated messages (optional; see meta-provider.ts for the parameters). */
  WHATSAPP_TEMPLATE_COLLECTION_CONFIRMED: z.string().regex(/^[a-z0-9_]{1,512}$/, "must be a template name").optional(),
  WHATSAPP_TEMPLATE_SHORTAGE_NOTICE: z.string().regex(/^[a-z0-9_]{1,512}$/, "must be a template name").optional(),
  WHATSAPP_TEMPLATE_ANNOUNCEMENT: z.string().regex(/^[a-z0-9_]{1,512}$/, "must be a template name").optional(),
  /** The approved template for fee reminders (parameters: see meta-provider.ts). Without it reminders reach only students who wrote in the last 24 hours. */
  WHATSAPP_TEMPLATE_FEE_REMINDER: z.string().regex(/^[a-z0-9_]{1,512}$/, "must be a template name").optional(),
  /**
   * Verification emails for sign-up. "disabled" (default): sign-up answers 503 until configured. "console":
   * development only, writes the message to the log (nothing is delivered; refused in production). "resend":
   * Resend's API with RESEND_API_KEY and EMAIL_FROM (a sender on a domain verified in Resend).
   */
  EMAIL_PROVIDER: z.enum(["disabled", "console", "resend"]).default("disabled"),
  /**
   * "true": sign-up needs the emailed 6-digit code (needs a working EMAIL_PROVIDER; the server refuses to start
   * otherwise, because nobody could register). "false" (default): accounts are created directly with email and
   * password. Turn it on once an email provider is configured.
   */
  REQUIRE_EMAIL_VERIFICATION: z.enum(["true", "false"]).default("false"),
  /** Public address of the web app, used for links in emails (password reset). Unset: password reset is unavailable. */
  APP_BASE_URL: z.url({ protocol: /^https?$/, message: "must be an http(s) address" }).optional(),
  RESEND_API_KEY: z.string().min(10).optional(),
  EMAIL_FROM: z.string().min(3).max(200).optional(),
  /** Assistant (optional). Without a key the chat button is hidden. The key never leaves the server. */
  GEMINI_API_KEY: z.string().min(20).optional(),
  /**
   * Google Cloud Vision (optional). When set, receipts, payment proofs and register photos are read by Google Vision
   * first (the PHOTO is sent to Google), with the built-in reader as the automatic fallback. Unset: photos never leave the server.
   */
  GOOGLE_VISION_API_KEY: z.string().min(20).optional(),
  GEMINI_MODEL: z.string().regex(/^[a-z0-9.-]{3,64}$/, "must be a Gemini model id").default("gemini-3.5-flash-lite"),
  /** "true" lets the WhatsApp AI agents answer free-form messages, in messes that also switch them on. Needs GEMINI_API_KEY. */
  AI_AGENT_ENABLED: z.enum(["true", "false"]).default("false"),
  /**
   * OPTIONAL road routing for delivery arrival estimates: the base URL of an OSRM-compatible server (e.g. http://osrm:5000).
   * Unset (default) = straight-line estimate only. The public demo servers forbid commercial use; run your own.
   */
  OSRM_BASE_URL: z.string().url("must be a URL such as http://osrm:5000").optional(),
  OSRM_TIMEOUT_MS: z.coerce.number().int().min(200).max(10_000).default(2_500),
  WHATSAPP_TEMPLATE_LANGUAGE: z.string().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, "must be a language code such as en or en_US").default("en"),
}).superRefine((env, ctx) => {
  if (env.AI_AGENT_ENABLED === "true" && !env.GEMINI_API_KEY) {
    ctx.addIssue({ code: "custom", message: "is required when AI_AGENT_ENABLED=true", path: ["GEMINI_API_KEY"] });
  }
  if (env.NODE_ENV === "production" && env.WHATSAPP_PROVIDER === "mock") {
    ctx.addIssue({ code: "custom", message: "the mock provider cannot be used in production", path: ["WHATSAPP_PROVIDER"] });
  }
  if (env.NODE_ENV === "production" && env.EMAIL_PROVIDER === "console") {
    ctx.addIssue({ code: "custom", message: "the console email provider cannot be used in production", path: ["EMAIL_PROVIDER"] });
  }
  if (env.REQUIRE_EMAIL_VERIFICATION === "true" && env.EMAIL_PROVIDER === "disabled") {
    ctx.addIssue({ code: "custom", message: "needs an EMAIL_PROVIDER other than disabled (nobody could sign up otherwise)", path: ["REQUIRE_EMAIL_VERIFICATION"] });
  }
  if (env.EMAIL_PROVIDER === "resend") {
    for (const key of ["RESEND_API_KEY", "EMAIL_FROM"] as const) {
      if (!env[key]) ctx.addIssue({ code: "custom", message: "is required when EMAIL_PROVIDER=resend", path: [key] });
    }
  }
  if (env.DEMO_IMPORT_MESS_IDS !== undefined && !env.DEMO_IMPORT_MESS_IDS.split(",").map((id) => id.trim()).filter(Boolean).every((id) => z.uuid().safeParse(id).success)) {
    ctx.addIssue({ code: "custom", message: "must be a comma-separated list of mess ids", path: ["DEMO_IMPORT_MESS_IDS"] });
  }
  if (env.UPI_ENCRYPTION_KEYS !== undefined) {
    const keys = parseUpiKeys(env.UPI_ENCRYPTION_KEYS);
    if ("problem" in keys) ctx.addIssue({ code: "custom", message: keys.problem, path: ["UPI_ENCRYPTION_KEYS"] });
  }
  // TOKEN_KEYS alone is valid: numbers are then connected by the operator only (scripts/whatsapp-connect-number.ts).
  const button = ["WHATSAPP_APP_ID", "WHATSAPP_ES_CONFIG_ID"] as const;
  if (button.some((key) => env[key])) {
    for (const key of [...button, "WHATSAPP_TOKEN_KEYS"] as const) if (!env[key]) ctx.addIssue({ code: "custom", message: "is required to connect WhatsApp numbers", path: [key] });
  }
  if ((env.WHATSAPP_TOKEN_KEYS || button.some((key) => env[key])) && env.WHATSAPP_PROVIDER !== "meta") {
    ctx.addIssue({ code: "custom", message: "must be meta when WhatsApp numbers can be connected", path: ["WHATSAPP_PROVIDER"] });
  }
  if (env.WHATSAPP_TOKEN_KEYS !== undefined) {
    const keys = parseUpiKeys(env.WHATSAPP_TOKEN_KEYS);
    if ("problem" in keys) ctx.addIssue({ code: "custom", message: keys.problem, path: ["WHATSAPP_TOKEN_KEYS"] });
  }
  if (env.WHATSAPP_PROVIDER === "meta") {
    for (const key of ["WHATSAPP_APP_SECRET", "WHATSAPP_WEBHOOK_VERIFY_TOKEN"] as const) {
      if (!env[key]) ctx.addIssue({ code: "custom", message: "is required when WHATSAPP_PROVIDER=meta", path: [key] });
    }
  }
  if (env.WHATSAPP_EXTRA_APPS !== undefined && env.WHATSAPP_EXTRA_APPS.trim() !== "") {
    if (env.WHATSAPP_PROVIDER !== "meta") ctx.addIssue({ code: "custom", message: "needs WHATSAPP_PROVIDER=meta", path: ["WHATSAPP_EXTRA_APPS"] });
    const primary = env.WHATSAPP_APP_SECRET && env.WHATSAPP_WEBHOOK_VERIFY_TOKEN ? { appSecret: env.WHATSAPP_APP_SECRET, verifyToken: env.WHATSAPP_WEBHOOK_VERIFY_TOKEN } : undefined;
    const extra = parseExtraApps(env.WHATSAPP_EXTRA_APPS, primary);
    if ("problem" in extra) ctx.addIssue({ code: "custom", message: extra.problem, path: ["WHATSAPP_EXTRA_APPS"] });
  }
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
