import type { Server } from "node:http";
import { createApp } from "./app.js";
import { createAutoMessageService } from "./modules/whatsapp/auto-messages.service.js";
import { createAgentQueue, purgeOldAgentData } from "./modules/agents/agent-queue.js";
import { createFallbackOcr, createGoogleVisionOcr } from "./modules/expenses/receipt-ocr-google.js";
import { createTesseractOcr } from "./modules/expenses/receipt-ocr.js";
import { createGeminiModel } from "./modules/assistant/gemini.client.js";
import { createConsoleSender, createResendSender } from "./modules/email/email.js";
import { createPrismaClient } from "./config/database.js";
import { EnvValidationError, loadEnv } from "./config/env.js";
import { parseExtraApps } from "./modules/whatsapp/meta-apps.js";
import { createLogger } from "./config/logger.js";
import { DEFAULT_SCRYPT_PARAMS } from "./modules/auth/password.js";
import { DEFAULT_AUTH_RATE_LIMITS } from "./modules/auth/rate-limits.js";
import { createOutboxWorker } from "./modules/billing/outbox.js";
import { createDatabaseHealthCheck } from "./modules/health/health.service.js";
import { createMealsService } from "./modules/meals/meals.service.js";
import { createOsrmClient } from "./modules/delivery/osrm.js";
import { createDeliveryService } from "./modules/delivery/delivery.service.js";
import { createPgNotificationHub } from "./modules/notifications/hub.js";
import { purgeAbandonedReceipts } from "./modules/expenses/expense.service.js";
import { alertExpiringBatches } from "./modules/inventory/expiry.js";
import { purgeOldJoinRequests } from "./modules/join/join.service.js";
import { createRazorpayClient } from "./modules/razorpay/razorpay.client.js";
import { razorpayConfigForServer } from "./modules/razorpay/razorpay.config.js";
import { readPlatformPaymentConfig } from "./modules/platform-billing/platform-billing.config.js";
import { createUpiCipher } from "./modules/upi/upi-cipher.js";
import { createTokenCipher } from "./modules/whatsapp/connection-cipher.js";
import { createConnectionService, type ConnectionConfig } from "./modules/whatsapp/connection.service.js";
import { createInboxService } from "./modules/whatsapp/inbox.service.js";
import { generateFeeNotifications } from "./modules/fee-reminders/fee-notifications.js";
import { recordingSenders } from "./modules/whatsapp/sent-log.js";
import { createWhatsAppDispatcher } from "./modules/whatsapp/dispatcher.js";
import { singleSender, type WhatsAppSenders } from "./modules/whatsapp/senders.js";
import { createOwnerDispatcher } from "./modules/whatsapp/owner-dispatcher.js";
import { createDisabledProvider, createMockProvider, type WhatsAppProvider } from "./modules/whatsapp/provider.js";
import { createShutdown } from "./shared/shutdown.js";

/** On shutdown: how long in-flight requests may take before they are cut off. */
const DRAIN_TIMEOUT_MS = 8_000;
/** Longest the whole shutdown (draining + database) may take before forcing exit. */
const SHUTDOWN_TIMEOUT_MS = 10_000;
/** The in-process billing outbox sweep (late meal events after a month closed; decision N5). */
const OUTBOX_SWEEP_MS = 60_000;
/** Delivery trips still running past their timeout are completed here, not only when someone reads them. */
const DELIVERY_TIMEOUT_SWEEP_MS = 60_000;
/** The WhatsApp send queue sweep (W2); passes are time-sensitive. */
const WHATSAPP_SWEEP_MS = 10_000;

function startEnvironment() {
  try {
    return loadEnv();
  } catch (err) {
    // The logger is not configured yet; print the (secret-free) problem list and stop.
    console.error(err instanceof EnvValidationError ? err.message : err);
    process.exit(1);
  }
}

const env = startEnvironment();
const logger = createLogger({ level: env.LOG_LEVEL });
const prisma = createPrismaClient({ connectionString: env.DATABASE_URL, logger });
/**
 * Readiness waits up to 10 s for `SELECT 1`: a hosted database's first connection (TLS, pooler, a compute waking
 * from idle) can take longer than the library default of 2 s, which reported "down" while the database was fine.
 */
const PRODUCTION_HEALTH_CHECK_TIMEOUT_MS = 10_000;
const checkDatabase = createDatabaseHealthCheck(prisma, logger, { timeoutMs: PRODUCTION_HEALTH_CHECK_TIMEOUT_MS });
// Live in-app notifications: one LISTEN connection (needs a session-mode / direct database URL to receive).
const notificationHub = createPgNotificationHub(env.DATABASE_URL, logger);
const upiCipher = env.UPI_ENCRYPTION_KEYS ? createUpiCipher(env.UPI_ENCRYPTION_KEYS) : null;
if (!upiCipher) logger.warn("UPI_ENCRYPTION_KEYS is not set: messwalas cannot save a UPI ID");
const razorpayConfig = razorpayConfigForServer(env);
const platformPayments = readPlatformPaymentConfig(env);
if (platformPayments.status === "invalid") logger.warn({ problems: platformPayments.problems }, "AaharVatika invoice payments are off: the configuration is incomplete");
if (razorpayConfig.status === "invalid") logger.warn({ problems: razorpayConfig.problems }, "Razorpay payments are off: the configuration is incomplete");
// Further Meta apps (already validated by loadEnv). Empty unless WHATSAPP_EXTRA_APPS is set.
const extraMetaApps = (() => {
  const parsed = parseExtraApps(env.WHATSAPP_EXTRA_APPS);
  return "apps" in parsed ? parsed.apps : {};
})();
const signupConfig: ConnectionConfig | null =
  env.WHATSAPP_PROVIDER === "meta" && env.WHATSAPP_TOKEN_KEYS
    ? {
        ...(env.WHATSAPP_APP_ID && env.WHATSAPP_ES_CONFIG_ID ? { appId: env.WHATSAPP_APP_ID, configId: env.WHATSAPP_ES_CONFIG_ID } : {}),
        appSecret: env.WHATSAPP_APP_SECRET ?? "",
        graphVersion: env.WHATSAPP_GRAPH_API_VERSION,
        cipher: createTokenCipher(env.WHATSAPP_TOKEN_KEYS),
        templateLanguage: env.WHATSAPP_TEMPLATE_LANGUAGE,
        templates: {
          ...(env.WHATSAPP_TEMPLATE_COLLECTION_CONFIRMED ? { COLLECTION_CONFIRMED: env.WHATSAPP_TEMPLATE_COLLECTION_CONFIRMED } : {}),
          ...(env.WHATSAPP_TEMPLATE_SHORTAGE_NOTICE ? { SHORTAGE_NOTICE: env.WHATSAPP_TEMPLATE_SHORTAGE_NOTICE } : {}),
          ...(env.WHATSAPP_TEMPLATE_ANNOUNCEMENT ? { ANNOUNCEMENT: env.WHATSAPP_TEMPLATE_ANNOUNCEMENT } : {}),
          ...(env.WHATSAPP_TEMPLATE_FEE_REMINDER ? { FEE_REMINDER: env.WHATSAPP_TEMPLATE_FEE_REMINDER } : {}),
        },
      }
    : null;

// Say plainly why the dashboard's "Connect WhatsApp Business" button is missing. Names only: never a value.
{
  const missing = (["WHATSAPP_APP_ID", "WHATSAPP_ES_CONFIG_ID", "WHATSAPP_TOKEN_KEYS"] as const).filter((k) => !env[k]);
  if (missing.length > 0 && env.WHATSAPP_PROVIDER === "meta") logger.warn({ missing }, "WhatsApp self-service connection is OFF: messwalas cannot connect their own number until these are set");
  else if (env.WHATSAPP_PROVIDER !== "meta") logger.info("WhatsApp self-service connection is OFF: WHATSAPP_PROVIDER is not meta");
}

const agentModel = env.AI_AGENT_ENABLED === "true" && env.GEMINI_API_KEY ? createGeminiModel({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL }) : null;

// Photos are read by Google Vision when a key is set, with the local reader as the fallback; otherwise only locally.
const ocr = env.GOOGLE_VISION_API_KEY ? createFallbackOcr(createGoogleVisionOcr({ apiKey: env.GOOGLE_VISION_API_KEY }), createTesseractOcr(), { logger }) : null;
logger.info({ googleVision: ocr !== null }, ocr ? "Receipt and register photos are read by Google Vision (local reader as fallback)" : "Receipt and register photos are read on this server only");

const app = createApp({
  ...(agentModel ? { agentModel } : {}),
  ...(ocr ? { ocr } : {}),
  logger,
  prisma,
  checkDatabase,
  notificationHub,
  ...(env.EMAIL_PROVIDER === "resend"
    ? { emailSender: createResendSender({ apiKey: env.RESEND_API_KEY ?? "", from: env.EMAIL_FROM ?? "" }) }
    : env.EMAIL_PROVIDER === "console"
      ? { emailSender: createConsoleSender(logger) }
      : {}),
  ...(env.GEMINI_API_KEY ? { assistantModel: createGeminiModel({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL }) } : {}),
  ...(env.OSRM_BASE_URL ? { roadDistance: createOsrmClient({ baseUrl: env.OSRM_BASE_URL, timeoutMs: env.OSRM_TIMEOUT_MS }) } : {}),
  ...(upiCipher ? { upiCipher } : {}),
  demoImportMessIds: (env.DEMO_IMPORT_MESS_IDS ?? "").split(",").map((id) => id.trim().toLowerCase()).filter(Boolean),
  ...(platformPayments.status === "on" ? { platformBilling: { client: createRazorpayClient(platformPayments) } } : {}),
  ...(razorpayConfig.status === "on"
    ? { razorpay: { client: createRazorpayClient(razorpayConfig), messIds: razorpayConfig.messIds } }
    : {}),
  ...(env.EXPENSE_AI_STRUCTURING === "true" && env.GEMINI_API_KEY ? { receiptStructurer: createGeminiModel({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL }) } : {}),
  ...(env.EXPENSE_AI_VISION === "true" && env.GEMINI_API_KEY ? { receiptVision: createGeminiModel({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL }) } : {}),
  config: {
    emailVerification: env.REQUIRE_EMAIL_VERIFICATION === "true",
    ...(env.APP_BASE_URL ? { appBaseUrl: env.APP_BASE_URL } : {}),
    sessionTtlMs: env.SESSION_TTL_HOURS * 60 * 60 * 1000,
    cookieSecure: env.COOKIE_SECURE,
    trustProxyHops: env.TRUST_PROXY_HOPS,
    passwordHashing: DEFAULT_SCRYPT_PARAMS,
    authRateLimits: DEFAULT_AUTH_RATE_LIMITS,
    whatsappDeliveryEnabled: env.WHATSAPP_PROVIDER === "mock",
    ...(signupConfig ? { whatsappSignup: signupConfig } : {}),
      ...(env.DEMO_ACCOUNT_PASSWORD ? { demoPassword: env.DEMO_ACCOUNT_PASSWORD } : {}),
    ...(env.WHATSAPP_PROVIDER === "meta"
      ? { whatsappWebhook: { appSecret: env.WHATSAPP_APP_SECRET ?? "", verifyToken: env.WHATSAPP_WEBHOOK_VERIFY_TOKEN ?? "", extraApps: extraMetaApps } }
      : {}),
  },
});

if (!env.COOKIE_SECURE && env.NODE_ENV === "production") {
  logger.warn("COOKIE_SECURE=false in production: session cookies will be sent over plain HTTP");
}
if (env.TRUST_PROXY_HOPS === 0 && env.NODE_ENV === "production") {
  // Behind a hosting proxy every request would appear to come from the proxy: one shared sign-in rate limit and
  // proxy addresses in the audit log. Set TRUST_PROXY_HOPS to the number of proxies in front of the API.
  logger.warn("TRUST_PROXY_HOPS=0 in production: client IPs are the proxy's (shared rate limits, wrong audit IPs)");
}

const server: Server = app.listen(env.PORT, (error?: Error) => {
  if (error) {
    logger.fatal({ err: error }, "Failed to start HTTP server");
    process.exit(1);
  }
  logger.info({ port: env.PORT, nodeEnv: env.NODE_ENV }, "Aaharvatika backend listening");

  // Report database reachability at startup. The server still starts if the
  // database is down: /api/v1/health/ready will return 503 until it recovers.
  void checkDatabase().then((status) => {
    if (status === "up") logger.info("Database connection OK");
    else logger.error("Database is unreachable at startup");
  });
});

// Settles late meal events (collections and voids dated in a closed billing month). One sweep at a time; a failure
// is recorded on the event's own row and retried with backoff, so the sweep itself never throws.
const outboxWorker = createOutboxWorker(prisma);
let sweeping = false;
const outboxSweep = setInterval(() => {
  if (sweeping) return;
  sweeping = true;
  outboxWorker
    .run()
    .then((r) => {
      if (r.processed > 0 || r.failed > 0) logger.info({ outbox: r }, "Billing outbox sweep");
    })
    .catch((err: unknown) => logger.error({ err }, "Billing outbox sweep failed"))
    .finally(() => {
      sweeping = false;
    });
}, OUTBOX_SWEEP_MS);
outboxSweep.unref();

// Completes delivery trips that outlived DELIVERY.tripTimeoutHours (TIMEOUT). Idempotent, so several server instances
// can run it; the database announces each change to the dashboard when it commits.
const deliveryService = createDeliveryService(prisma);
const deliveryTimeoutSweep = setInterval(() => {
  deliveryService
    .completeTimedOutTrips()
    .then((n) => {
      if (n > 0) logger.info({ trips: n }, "Delivery trips timed out");
    })
    .catch((err: unknown) => logger.error({ err }, "Delivery timeout sweep failed"));
}, DELIVERY_TIMEOUT_SWEEP_MS);
deliveryTimeoutSweep.unref();

// Proactive WhatsApp connection health (token expiry, revoked access); only when connecting numbers is configured.
const connectionHealth = signupConfig ? createConnectionService(prisma, signupConfig) : null;

// Hourly housekeeping: expiry alerts for inventory batches, and unsaved receipt photos older than a day.
const HOUSEKEEPING_MS = 60 * 60_000;
const inbox = createInboxService(prisma);
function housekeeping(): void {
  inbox.purgeOld().catch((err: unknown) => logger.error({ err }, "Inbox cleanup failed"));
  alertExpiringBatches(prisma).catch((err: unknown) => logger.error({ err }, "Expiry alert check failed"));
  purgeAbandonedReceipts(prisma).catch((err: unknown) => logger.error({ err }, "Receipt cleanup failed"));
  purgeOldAgentData(prisma).catch((err: unknown) => logger.error({ err }, "Conversation cleanup failed"));
  purgeOldJoinRequests(prisma).catch((err: unknown) => logger.error({ err }, "Join request cleanup failed"));
  generateFeeNotifications(prisma).catch((err: unknown) => logger.error({ err }, "Fee notification check failed"));
  connectionHealth?.sweep().then((r) => {
    if (r.checked + r.warned + r.expired > 0) logger.info({ whatsappHealth: r }, "WhatsApp connection health pass");
  }).catch((err: unknown) => logger.error({ err }, "WhatsApp connection health pass failed"));
}
const housekeepingSweep = setInterval(housekeeping, HOUSEKEEPING_MS);
housekeepingSweep.unref();
setTimeout(housekeeping, 15_000).unref();

// WhatsApp delivery (W2). Each mess sends from its own connected number; there is no platform-wide sender. With
// nothing configured, nothing is sent and the sweep does not run.
function createSenders(): WhatsAppSenders {
  if (env.WHATSAPP_PROVIDER === "mock") return singleSender(createMockProvider());
  if (!signupConfig) return singleSender(createDisabledProvider());
  if (!signupConfig.templates?.SHORTAGE_NOTICE) logger.warn("WhatsApp: no approved shortage template; notices reach only students who wrote in the last 24 hours");
  if (!signupConfig.templates?.ANNOUNCEMENT) logger.warn("WhatsApp: no announcement template; notifications reach only students who wrote in the last 24 hours");
  return createConnectionService(prisma, signupConfig).senders();
}
// Everything sent to a student also appears in the mess's inbox.
const whatsappSenders = recordingSenders(createSenders(), prisma, (err) => logger.error({ err }, "Could not add a sent message to the inbox"));
const whatsappDispatcher = createWhatsAppDispatcher(prisma, whatsappSenders, createMealsService(prisma));
const ownerDispatcher = createOwnerDispatcher(prisma, whatsappSenders);
// The AI agents' queue, on a short interval so a reply does not keep someone waiting. It runs with the AI switched off
// too, to cancel anything queued before.
const agentQueue = createAgentQueue(prisma, { model: agentModel, logger });
let answering = false;
if (whatsappSenders.enabled) {
  setInterval(() => {
    if (answering) return;
    answering = true;
    agentQueue
      .run(whatsappSenders)
      .catch((err: unknown) => logger.error({ err }, "Agent queue sweep failed"))
      .finally(() => {
        answering = false;
      });
  }, 1_000).unref();
}
// Automatic messages (daily menu, closures, menu changes, fee reminders): queued here, sent by the dispatcher below.
const autoMessages = createAutoMessageService(prisma);
let queueing = false;
if (whatsappSenders.enabled) {
  setInterval(() => {
    if (queueing) return;
    queueing = true;
    autoMessages
      .run((messId, err) => logger.error({ err, messId }, "Automatic messages failed"))
      .catch((err: unknown) => logger.error({ err }, "Automatic message sweep failed"))
      .finally(() => {
        queueing = false;
      });
  }, 60_000).unref();
}
let dispatching = false;
const whatsappSweep = whatsappSenders.enabled
  ? setInterval(() => {
      if (dispatching) return;
      dispatching = true;
      // Students' queue and the messwalas' reply queue are separate tables with the same rules.
      Promise.all([whatsappDispatcher.run(), ownerDispatcher.run()])
        .then(([students, owners]) => ({
          sent: students.sent + owners.sent,
          failed: students.failed + owners.failed,
          retried: students.retried + owners.retried,
          cancelled: students.cancelled + owners.cancelled,
        }))
        .then((r) => {
          if (r.sent + r.failed + r.retried + r.cancelled > 0) logger.info({ whatsapp: r, provider: whatsappSenders.name }, "WhatsApp sweep");
        })
        .catch((err: unknown) => logger.error({ err }, "WhatsApp sweep failed"))
        .finally(() => {
          dispatching = false;
        });
    }, WHATSAPP_SWEEP_MS)
  : null;
whatsappSweep?.unref();
if (whatsappSenders.name === "mock") logger.warn("WHATSAPP_PROVIDER=mock: messages are recorded in memory only and never reach anyone");

const shutdown = createShutdown({
  server,
  disconnect: () => {
    clearInterval(outboxSweep);
    clearInterval(deliveryTimeoutSweep);
    clearInterval(housekeepingSweep);
    if (whatsappSweep) clearInterval(whatsappSweep);
    return notificationHub.close().then(() => prisma.$disconnect());
  },
  // Open notification streams never finish by themselves: end them as soon as no new connections are accepted.
  endStreams: () => notificationHub.close(),
  logger,
  drainTimeoutMs: DRAIN_TIMEOUT_MS,
  timeoutMs: SHUTDOWN_TIMEOUT_MS,
  exit: (code) => process.exit(code),
});

// `on`, not `once`: with `once` a second signal would hit Node's default action and kill
// the process in the middle of the cleanup.
process.on("SIGTERM", () => void shutdown("SIGTERM", 0));
process.on("SIGINT", () => void shutdown("SIGINT", 0));

process.on("unhandledRejection", (reason) => {
  logger.fatal({ err: reason }, "Unhandled promise rejection");
  void shutdown("unhandledRejection", 1);
});
process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "Uncaught exception");
  void shutdown("uncaughtException", 1);
});
