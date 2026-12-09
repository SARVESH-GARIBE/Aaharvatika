import type { Server } from "node:http";
import { createApp } from "./app.js";
import { createPrismaClient } from "./config/database.js";
import { EnvValidationError, loadEnv } from "./config/env.js";
import { createLogger } from "./config/logger.js";
import { DEFAULT_SCRYPT_PARAMS } from "./modules/auth/password.js";
import { DEFAULT_AUTH_RATE_LIMITS } from "./modules/auth/rate-limits.js";
import { createOutboxWorker } from "./modules/billing/outbox.js";
import { createDatabaseHealthCheck } from "./modules/health/health.service.js";
import { createMealsService } from "./modules/meals/meals.service.js";
import { createWhatsAppDispatcher } from "./modules/whatsapp/dispatcher.js";
import { createDisabledProvider, createMockProvider } from "./modules/whatsapp/provider.js";
import { createShutdown } from "./shared/shutdown.js";

/** On shutdown: how long in-flight requests may take before they are cut off. */
const DRAIN_TIMEOUT_MS = 8_000;
/** Longest the whole shutdown (draining + database) may take before forcing exit. */
const SHUTDOWN_TIMEOUT_MS = 10_000;
/** The in-process billing outbox sweep (late meal events after a month closed; decision N5). */
const OUTBOX_SWEEP_MS = 60_000;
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
const checkDatabase = createDatabaseHealthCheck(prisma, logger);
const app = createApp({
  logger,
  prisma,
  checkDatabase,
  config: {
    sessionTtlMs: env.SESSION_TTL_HOURS * 60 * 60 * 1000,
    cookieSecure: env.COOKIE_SECURE,
    trustProxyHops: env.TRUST_PROXY_HOPS,
    passwordHashing: DEFAULT_SCRYPT_PARAMS,
    authRateLimits: DEFAULT_AUTH_RATE_LIMITS,
    whatsappDeliveryEnabled: env.WHATSAPP_PROVIDER !== "disabled",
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

// WhatsApp delivery (W2). With the provider disabled nothing is sent and the sweep does not run.
const whatsappProvider = env.WHATSAPP_PROVIDER === "mock" ? createMockProvider() : createDisabledProvider();
const whatsappDispatcher = createWhatsAppDispatcher(prisma, whatsappProvider, createMealsService(prisma));
let dispatching = false;
const whatsappSweep = whatsappProvider.enabled
  ? setInterval(() => {
      if (dispatching) return;
      dispatching = true;
      whatsappDispatcher
        .run()
        .then((r) => {
          if (r.sent + r.failed + r.retried + r.cancelled > 0) logger.info({ whatsapp: r, provider: whatsappProvider.name }, "WhatsApp sweep");
        })
        .catch((err: unknown) => logger.error({ err }, "WhatsApp sweep failed"))
        .finally(() => {
          dispatching = false;
        });
    }, WHATSAPP_SWEEP_MS)
  : null;
whatsappSweep?.unref();
if (whatsappProvider.name === "mock") logger.warn("WHATSAPP_PROVIDER=mock: messages are recorded in memory only and never reach anyone");

const shutdown = createShutdown({
  server,
  disconnect: () => {
    clearInterval(outboxSweep);
    if (whatsappSweep) clearInterval(whatsappSweep);
    return prisma.$disconnect();
  },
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
