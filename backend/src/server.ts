import type { Server } from "node:http";
import { createApp } from "./app.js";
import { createPrismaClient } from "./config/database.js";
import { EnvValidationError, loadEnv } from "./config/env.js";
import { createLogger } from "./config/logger.js";
import { DEFAULT_SCRYPT_PARAMS } from "./modules/auth/password.js";
import { DEFAULT_AUTH_RATE_LIMITS } from "./modules/auth/rate-limits.js";
import { createDatabaseHealthCheck } from "./modules/health/health.service.js";

/** How long to wait for in-flight requests before forcing exit on shutdown. */
const SHUTDOWN_TIMEOUT_MS = 10_000;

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
  },
});

if (!env.COOKIE_SECURE && env.NODE_ENV === "production") {
  logger.warn("COOKIE_SECURE=false in production: session cookies will be sent over plain HTTP");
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

let shuttingDown = false;

async function shutdown(reason: string, exitCode: number): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ reason }, "Shutting down");

  const forceExit = setTimeout(() => {
    logger.error("Graceful shutdown timed out; forcing exit");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  // Stop accepting new connections and let in-flight requests finish.
  // (If the server never started listening there is nothing to close.)
  if (server.listening) {
    const closed = new Promise<void>((resolve) => server.once("close", () => resolve()));
    server.close();
    server.closeIdleConnections();
    await closed;
  }

  await prisma.$disconnect();
  logger.info("Shutdown complete");
  process.exit(exitCode);
}

process.once("SIGTERM", () => void shutdown("SIGTERM", 0));
process.once("SIGINT", () => void shutdown("SIGINT", 0));

process.on("unhandledRejection", (reason) => {
  logger.fatal({ err: reason }, "Unhandled promise rejection");
  void shutdown("unhandledRejection", 1);
});
process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "Uncaught exception");
  void shutdown("uncaughtException", 1);
});
