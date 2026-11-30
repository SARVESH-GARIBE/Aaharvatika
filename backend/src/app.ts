import express, { type Express } from "express";
import helmet from "helmet";
import type { Logger } from "pino";
import { errorHandler } from "./middleware/error-handler.js";
import { notFoundHandler } from "./middleware/not-found.js";
import { requestLogger } from "./middleware/request-logger.js";
import { healthRouter } from "./modules/health/health.routes.js";
import type { DatabaseHealthCheck } from "./modules/health/health.service.js";

export interface AppDependencies {
  logger: Logger;
  checkDatabase: DatabaseHealthCheck;
}

/** Largest JSON body accepted. Raise per-route only when a feature needs it. */
export const JSON_BODY_LIMIT = "100kb";

/**
 * Builds the Express application without starting a network listener, so tests
 * can exercise it directly. Dependencies are passed in (not imported) so tests
 * can substitute fakes and no configuration is read at import time.
 */
export function createApp(deps: AppDependencies): Express {
  const app = express();

  // Do not advertise the framework in response headers.
  app.disable("x-powered-by");

  // Order matters: logging first so every request (even rejected ones) gets an ID.
  app.use(requestLogger(deps.logger));
  app.use(helmet());
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  // Routes — each module mounts under /api/v1/<module>.
  app.use("/api/v1/health", healthRouter(deps.checkDatabase));

  // Must stay last.
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
