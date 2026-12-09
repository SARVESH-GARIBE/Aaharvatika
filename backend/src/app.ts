import express, { type Express } from "express";
import helmet from "helmet";
import type { Logger } from "pino";
import type { PrismaClient } from "./config/database.js";
import { authenticate } from "./middleware/authenticate.js";
import { errorHandler } from "./middleware/error-handler.js";
import { notFoundHandler } from "./middleware/not-found.js";
import { requestLogger } from "./middleware/request-logger.js";
import { requireJsonForMutations } from "./middleware/require-json.js";
import { authRouter } from "./modules/auth/auth.routes.js";
import { createAuthService } from "./modules/auth/auth.service.js";
import type { ScryptParams } from "./modules/auth/password.js";
import type { AuthRateLimits } from "./modules/auth/rate-limits.js";
import { sessionCookieName } from "./modules/auth/session-token.js";
import { billingRouter } from "./modules/billing/billing.routes.js";
import { createCatalogueService } from "./modules/billing/catalogue.service.js";
import { createAdjustmentService } from "./modules/billing/adjustment.service.js";
import { createCycleService } from "./modules/billing/cycle.service.js";
import { createLedgerService } from "./modules/billing/ledger.service.js";
import { createOutboxWorker } from "./modules/billing/outbox.js";
import { createSubscriptionService } from "./modules/billing/subscription.service.js";
import { closureRouter } from "./modules/closures/closure.routes.js";
import { createClosureService } from "./modules/closures/closure.service.js";
import { todayRouter } from "./modules/operations/today.routes.js";
import { shortageRouter } from "./modules/shortages/shortage.routes.js";
import { createShortageService } from "./modules/shortages/shortage.service.js";
import { createTodayService } from "./modules/operations/today.service.js";
import { healthRouter } from "./modules/health/health.routes.js";
import type { DatabaseHealthCheck } from "./modules/health/health.service.js";
import { kitchenRouter } from "./modules/kitchen/kitchen.routes.js";
import { mealsRouter } from "./modules/meals/meals.routes.js";
import { createManualPassService } from "./modules/meals/manual-pass.service.js";
import { createMealsService } from "./modules/meals/meals.service.js";
import type { ScanRateLimits } from "./modules/meals/scan-rate-limits.js";
import { messRouter } from "./modules/mess/mess.routes.js";
import { createMessService } from "./modules/mess/mess.service.js";
import { createMealTypeService } from "./modules/menus/meal-type.service.js";
import { menuRouter } from "./modules/menus/menu.routes.js";
import { createMenuDayService } from "./modules/menus/menu-day.service.js";
import { createPublicationService } from "./modules/menus/publication.service.js";
import { createPublishedMenuService } from "./modules/menus/published-menu.service.js";
import { createTemplateService } from "./modules/menus/template.service.js";
import { studentRouter } from "./modules/students/student.routes.js";
import { whatsappRouter } from "./modules/whatsapp/whatsapp.routes.js";
import { createWhatsAppService } from "./modules/whatsapp/whatsapp.service.js";
import { createStudentService } from "./modules/students/student.service.js";

export interface AppConfig {
  /** Absolute session lifetime. */
  sessionTtlMs: number;
  /** Secure (HTTPS-only) session cookie with the __Host- prefix. */
  cookieSecure: boolean;
  /** Reverse-proxy hops to trust for the client IP (0 = trust none). */
  trustProxyHops: number;
  passwordHashing: ScryptParams;
  authRateLimits: AuthRateLimits;
  /** Kitchen meal-pass scans; defaults to DEFAULT_SCAN_RATE_LIMITS. */
  scanRateLimits?: ScanRateLimits;
  /** Whether a WhatsApp provider is connected (shown to the messwala; default false). */
  whatsappDeliveryEnabled?: boolean;
}

export interface AppDependencies {
  logger: Logger;
  prisma: PrismaClient;
  checkDatabase: DatabaseHealthCheck;
  config: AppConfig;
}

/** Largest JSON body accepted. Raise per-route only when a feature needs it. */
export const JSON_BODY_LIMIT = "100kb";

/**
 * Builds the Express application without starting a network listener, so tests
 * can exercise it directly. Dependencies are passed in (not imported) so tests
 * can substitute fakes and no configuration is read at import time.
 */
export function createApp(deps: AppDependencies): Express {
  const { config, prisma } = deps;
  const app = express();

  // Do not advertise the framework in response headers.
  app.disable("x-powered-by");
  // Only trust X-Forwarded-For from a known number of proxies; otherwise req.ip is the socket address.
  app.set("trust proxy", config.trustProxyHops);

  const authService = createAuthService(prisma, {
    sessionTtlMs: config.sessionTtlMs,
    passwordHashing: config.passwordHashing,
  });
  const messService = createMessService(prisma);
  const studentService = createStudentService(prisma, messService);
  const mealTypeService = createMealTypeService(prisma);
  const templateService = createTemplateService(prisma);
  const menuDayService = createMenuDayService(prisma);
  const publicationService = createPublicationService(prisma);
  const publishedMenuService = createPublishedMenuService(prisma);
  const mealsService = createMealsService(prisma);
  const catalogueService = createCatalogueService(prisma);
  const subscriptionService = createSubscriptionService(prisma);
  const ledgerService = createLedgerService(prisma);
  const cycleService = createCycleService(prisma);
  const adjustmentService = createAdjustmentService(prisma);
  const outboxWorker = createOutboxWorker(prisma);
  const closureService = createClosureService(prisma);
  const todayService = createTodayService(prisma);
  const shortageService = createShortageService(prisma);
  const whatsappService = createWhatsAppService(prisma, { deliveryEnabled: config.whatsappDeliveryEnabled ?? false });

  // Order matters: logging first so every request (even rejected ones) gets an ID.
  app.use(requestLogger(deps.logger));
  app.use(helmet());
  app.use(requireJsonForMutations);
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  // Public routes.
  app.use("/api/v1/health", healthRouter(deps.checkDatabase));

  // Everything below knows who is calling (if anyone).
  app.use("/api/v1", authenticate(authService, sessionCookieName(config.cookieSecure)));
  app.use("/api/v1/auth", authRouter(authService, { cookieSecure: config.cookieSecure, rateLimits: config.authRateLimits }));
  app.use("/api/v1/messes", messRouter(prisma, messService));
  app.use("/api/v1/messes", studentRouter(prisma, studentService));
  // Kitchen Staff Interface: no mess in the URL; the mess comes from the caller's kitchen membership.
  app.use("/api/v1/kitchen", kitchenRouter(prisma, publishedMenuService, mealsService, todayService, shortageService, config.scanRateLimits));
  app.use("/api/v1/messes", mealsRouter(prisma, mealsService, createManualPassService(prisma, mealsService)));
  app.use("/api/v1/messes", billingRouter(prisma, catalogueService, subscriptionService, ledgerService, cycleService, adjustmentService, outboxWorker));
  app.use("/api/v1/messes", closureRouter(prisma, closureService));
  app.use("/api/v1/messes", todayRouter(prisma, todayService));
  app.use("/api/v1/messes", whatsappRouter(prisma, whatsappService));
  app.use("/api/v1/messes", shortageRouter(prisma, shortageService));
  app.use(
    "/api/v1/messes",
    menuRouter(prisma, {
      mealTypes: mealTypeService,
      templates: templateService,
      days: menuDayService,
      publications: publicationService,
      published: publishedMenuService,
    }),
  );

  // Must stay last.
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
