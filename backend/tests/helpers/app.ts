import type { OtpSender } from "../../src/modules/otp/otp-sender.js";
import type { GoogleVerifier } from "../../src/modules/google-auth/google-verifier.js";
import type { RazorpayClient } from "../../src/modules/razorpay/razorpay.client.js";
import type { UpiCipher } from "../../src/modules/upi/upi-cipher.js";
import type { OcrEngine } from "../../src/modules/expenses/receipt-ocr.js";
import type { EmailSender } from "../../src/modules/email/email.js";
import type { AssistantModel, ToolModel } from "../../src/modules/assistant/gemini.client.js";
import type { NotificationHub } from "../../src/modules/notifications/hub.js";
import type { Express } from "express";
import type { Logger } from "pino";
import { createApp, type AppConfig } from "../../src/app.js";
import type { PrismaClient } from "../../src/config/database.js";
import type { DatabaseHealthCheck } from "../../src/modules/health/health.service.js";
import { createCapturingLogger } from "./capture-logger.js";

/**
 * Test configuration. Password hashing uses a much lower scrypt cost than production
 * (N=2^10 vs 2^17) purely so the suite runs fast; production parameters are covered by
 * the password unit tests.
 */
export const TEST_CONFIG: AppConfig = {
  sessionTtlMs: 60 * 60 * 1000,
  cookieSecure: false, // supertest talks plain HTTP
  trustProxyHops: 0,
  passwordHashing: { N: 2 ** 10, r: 8, p: 1 },
  // Most suites create accounts directly; tests/integration/email-verification.test.ts covers the OTP flow.
  emailVerification: false,
  authRateLimits: {
    perIp: { limit: 1_000, windowMs: 60_000 },
    failedLoginsPerEmail: { limit: 1_000, windowMs: 60_000 },
  },
};

/** For tests whose routes never touch the database. Any accidental use fails loudly. */
export const NO_DATABASE = new Proxy({} as PrismaClient, {
  get(_target, property) {
    throw new Error(`Test app has no database (accessed prisma.${String(property)})`);
  },
});

export interface TestAppOptions {
  prisma?: PrismaClient;
  logger?: Logger;
  checkDatabase?: DatabaseHealthCheck;
  config?: Partial<AppConfig>;
  notificationHub?: NotificationHub;
  assistantModel?: AssistantModel;
  agentModel?: ToolModel;
  emailSender?: EmailSender;
  otpSender?: OtpSender;
  googleVerifier?: GoogleVerifier;
  clock?: () => Date;
  ocr?: OcrEngine;
  receiptVision?: import("../../src/modules/assistant/gemini.client.js").AssistantModel;
  upiCipher?: UpiCipher;
  demoImportMessIds?: readonly string[];
  razorpay?: { client: RazorpayClient; messIds: readonly string[] };
  platformBilling?: { client: RazorpayClient };
  roadDistance?: import("../../src/modules/delivery/osrm.js").RoadDistance;
}

export function buildTestApp(options: TestAppOptions = {}): { app: Express; lines: () => Record<string, unknown>[]; raw: () => string } {
  const capture = createCapturingLogger();
  const app = createApp({
    logger: options.logger ?? capture.logger,
    prisma: options.prisma ?? NO_DATABASE,
    checkDatabase: options.checkDatabase ?? (async () => "up"),
    config: { ...TEST_CONFIG, ...options.config },
    ...(options.notificationHub ? { notificationHub: options.notificationHub } : {}),
    ...(options.assistantModel ? { assistantModel: options.assistantModel } : {}),
    ...(options.agentModel ? { agentModel: options.agentModel } : {}),
    ...(options.emailSender ? { emailSender: options.emailSender } : {}),
    ...(options.otpSender ? { otpSender: options.otpSender } : {}),
    ...(options.googleVerifier ? { googleVerifier: options.googleVerifier } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.ocr ? { ocr: options.ocr } : {}),
    ...(options.receiptVision ? { receiptVision: options.receiptVision } : {}),
    ...(options.upiCipher ? { upiCipher: options.upiCipher } : {}),
    ...(options.razorpay ? { razorpay: options.razorpay } : {}),
    ...(options.platformBilling ? { platformBilling: options.platformBilling } : {}),
    ...(options.roadDistance ? { roadDistance: options.roadDistance } : {}),
    ...(options.demoImportMessIds ? { demoImportMessIds: options.demoImportMessIds } : {}),
  });
  return { app, lines: capture.lines, raw: capture.raw };
}
