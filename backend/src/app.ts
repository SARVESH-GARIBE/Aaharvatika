import { studentPortalRouter } from "./modules/student-portal/student-portal.routes.js";
import { studentAuthRouter } from "./modules/student-login/student-login.routes.js";
import express, { type Express } from "express";
import helmet from "helmet";
import type { Logger } from "pino";
import type { PrismaClient } from "./config/database.js";
import { authenticate } from "./middleware/authenticate.js";
import { errorHandler } from "./middleware/error-handler.js";
import { notFoundHandler } from "./middleware/not-found.js";
import { requestLogger } from "./middleware/request-logger.js";
import { demoReadOnly } from "./middleware/demo-read-only.js";
import { createStudentImportService } from "./modules/student-import/student-import.service.js";
import { STUDENT_IMPORT_UPLOAD_PATH, studentImportRouter } from "./modules/student-import/student-import.routes.js";
import { createDemoImportService } from "./modules/demo-import/demo-import.service.js";
import { studentAttendanceRouter } from "./modules/student-attendance/student-attendance.routes.js";
import { DEMO_IMPORT_UPLOAD_PATH, demoImportRouter } from "./modules/demo-import/demo-import.routes.js";
import { expenseRouter, RECEIPT_UPLOAD_PATH } from "./modules/expenses/expense.routes.js";
import { createExpenseService } from "./modules/expenses/expense.service.js";
import { createTesseractOcr, type OcrEngine } from "./modules/expenses/receipt-ocr.js";
import type { RazorpayClient } from "./modules/razorpay/razorpay.client.js";
import { razorpayMessRouter, razorpayPublicRouter, razorpayWebhookRouter } from "./modules/razorpay/razorpay.routes.js";
import { createRazorpayService } from "./modules/razorpay/razorpay.service.js";
import { guestMealsKitchenRouter, guestMealsRouter } from "./modules/guest-meals/guest-meals.routes.js";
import { createGuestMealService } from "./modules/guest-meals/guest-meals.service.js";
import { platformBillingRouter } from "./modules/platform-billing/platform-billing.routes.js";
import { createPlatformBillingService } from "./modules/platform-billing/platform-billing.service.js";
import { publicBillRouter, upiRouter } from "./modules/upi/upi.routes.js";
import type { UpiCipher } from "./modules/upi/upi-cipher.js";
import { createUpiService } from "./modules/upi/upi.service.js";
import { connectionRouter } from "./modules/whatsapp/connection.routes.js";
import { createConnectionService, type ConnectionConfig } from "./modules/whatsapp/connection.service.js";
import { createWhatsAppDispatcher } from "./modules/whatsapp/dispatcher.js";
import { combineReceipts, createInboundRouter } from "./modules/whatsapp/inbound-router.js";
import { createDeliveryService } from "./modules/delivery/delivery.service.js";
import type { RoadDistance } from "./modules/delivery/osrm.js";
import { createDeliveryLinksService } from "./modules/delivery/delivery-links.service.js";
import { deliveryRouter, publicDeliveryRouter } from "./modules/delivery/delivery.routes.js";
import { createStaffInvitationService } from "./modules/staff-invitations/staff-invitation.service.js";
import { publicStaffInvitationRouter, staffInvitationAcceptRouter, staffInvitationRouter } from "./modules/staff-invitations/staff-invitation.routes.js";
import { agentRouter } from "./modules/agents/agent.routes.js";
import { createAgentQueue } from "./modules/agents/agent-queue.js";
import { createJoinService } from "./modules/join/join.service.js";
import { joinRouter, publicJoinRouter } from "./modules/join/join.routes.js";
import { kitchenDineInRouter, kitchenQrRouter, publicKitchenQrRouter, studentAccessRouter, studentDineInRouter } from "./modules/dine-in/dine-in.routes.js";
import { createDineInService } from "./modules/dine-in/dine-in.service.js";
import { createGoogleAuthService } from "./modules/google-auth/google-auth.service.js";
import { disabledGoogleVerifier, type GoogleVerifier } from "./modules/google-auth/google-verifier.js";
import { disabledOtpSender, type OtpSender } from "./modules/otp/otp-sender.js";
import { createStudentAccessService } from "./modules/student-access/student-access.service.js";
import { createKitchenQrService } from "./modules/dine-in/kitchen-qr.service.js";
import { createOwnerDispatcher } from "./modules/whatsapp/owner-dispatcher.js";
import { ownerLinkRouter } from "./modules/whatsapp/owner.routes.js";
import { createOwnerService } from "./modules/whatsapp/owner.service.js";
import { createDisabledProvider } from "./modules/whatsapp/provider.js";
import { whatsappWebhookRouter } from "./modules/whatsapp/webhook.js";
import { activityRouter } from "./modules/audit/activity.routes.js";
import { createActivityService } from "./modules/audit/activity.service.js";
import { reportRouter } from "./modules/reports/report.routes.js";
import { analyticsRouter } from "./modules/analytics/analytics.routes.js";
import type { NotificationHub } from "./modules/notifications/hub.js";
import { inventoryRouter } from "./modules/inventory/inventory.routes.js";
import { createInventoryService } from "./modules/inventory/inventory.service.js";
import { notificationRouter } from "./modules/notifications/notification.routes.js";
import { createNotificationService } from "./modules/notifications/notification.service.js";
import { createAnalyticsService } from "./modules/analytics/analytics.service.js";
import { createReportService } from "./modules/reports/report.service.js";
import { requireJsonForMutations } from "./middleware/require-json.js";
import { authRouter } from "./modules/auth/auth.routes.js";
import { createPasswordResetService } from "./modules/auth/password-reset.service.js";
import { createEmailVerificationService } from "./modules/auth/email-verification.service.js";
import type { EmailSender } from "./modules/email/email.js";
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
import { announcementRouter } from "./modules/announcements/announcement.routes.js";
import { kitchenMealRequestRouter, mealRequestRouter } from "./modules/meal-requests/meal-request.routes.js";
import { createMealRequestService } from "./modules/meal-requests/meal-request.service.js";
import { createAnnouncementService } from "./modules/announcements/announcement.service.js";
import { createShortageReportService } from "./modules/shortage-reports/shortage-report.service.js";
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
import { createMenuShareService } from "./modules/menus/menu-share.service.js";
import { menuShareRouter, publicMenuRouter } from "./modules/menus/menu-share.routes.js";
import { createMenuDayService } from "./modules/menus/menu-day.service.js";
import { createPublicationService } from "./modules/menus/publication.service.js";
import { createPublishedMenuService } from "./modules/menus/published-menu.service.js";
import { createTemplateService } from "./modules/menus/template.service.js";
import { studentRouter } from "./modules/students/student.routes.js";
import { attendanceRouter, kitchenAttendanceRouter } from "./modules/attendance/attendance.routes.js";
import { createAttendanceService } from "./modules/attendance/attendance.service.js";
import { assistantRouter } from "./modules/assistant/assistant.routes.js";
import { createAssistantService } from "./modules/assistant/assistant.service.js";
import type { AssistantModel, ToolModel } from "./modules/assistant/gemini.client.js";
import type { RateLimitRule } from "./modules/auth/rate-limits.js";
import { feeReminderRouter } from "./modules/fee-reminders/fee-reminders.routes.js";
import { createFeeReminderService } from "./modules/fee-reminders/fee-reminders.service.js";
import { whatsappRouter } from "./modules/whatsapp/whatsapp.routes.js";
import { createWhatsAppService, resolveDelivery } from "./modules/whatsapp/whatsapp.service.js";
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
  /** Password of the public demo account; unset = the demo sign-in is off. */
  demoPassword?: string;
  /** Kitchen meal-pass scans; defaults to DEFAULT_SCAN_RATE_LIMITS. */
  scanRateLimits?: ScanRateLimits;
  /** Whether a WhatsApp provider is connected (shown to the messwala; default false). */
  whatsappDeliveryEnabled?: boolean;
  /** W5: the signed Meta webhook. Absent = no webhook route (providers "disabled" and "mock"). */
  whatsappWebhook?: { appSecret: string; verifyToken: string };
  /** Embedded Signup: each mess connects its own number. Absent = connecting is not set up on this server. */
  whatsappSignup?: ConnectionConfig;
  /**
   * Email OTP before an account is created. Left unset it is ON (safe default for any embedder); server.ts sets it from
   * REQUIRE_EMAIL_VERIFICATION. False: POST /auth/register creates accounts directly.
   */
  emailVerification?: boolean;
  /** Where the web app is served, for links in emails (APP_BASE_URL). Absent: password reset is unavailable. */
  appBaseUrl?: string;
  /** Assistant questions per user; defaults to DEFAULT_ASSISTANT_RATE_LIMIT. */
  assistantRateLimit?: RateLimitRule;
}

export interface AppDependencies {
  logger: Logger;
  prisma: PrismaClient;
  checkDatabase: DatabaseHealthCheck;
  config: AppConfig;
  /** Live notification fan-out (PostgreSQL LISTEN). Absent: no live stream; clients refresh on focus. */
  notificationHub?: NotificationHub;
  /** Sends verification emails. Absent: sign-up answers 503 EMAIL_NOT_CONFIGURED (never pretends to send). */
  /** Online payments (Razorpay Test Mode), for the listed messes only. Absent = no payment routes at all. */
  razorpay?: { client: RazorpayClient; messIds: readonly string[] };
  /** Messwalas paying their monthly AaharVatika invoice online. Absent = invoices and history only, no payment. */
  platformBilling?: { client: RazorpayClient };
  /** Encrypts messwalas' UPI IDs. Absent = UPI IDs cannot be saved or read. */
  upiCipher?: UpiCipher;
  /** Reads receipt photos; the local Tesseract engine unless a test injects a fake. */
  ocr?: OcrEngine;
  /** Messes that may receive the demo PDF import (DEMO_IMPORT_MESS_IDS). Absent or empty = the import is off. */
  demoImportMessIds?: readonly string[];
  /** Optional language model to lay out receipt TEXT when the rules cannot (EXPENSE_AI_STRUCTURING). */
  receiptStructurer?: AssistantModel;
  /** Reads receipt photos (EXPENSE_AI_VISION). */
  receiptVision?: AssistantModel;
  emailSender?: EmailSender;
  /** Delivers one-time codes to dine-in students. Absent: the disabled sender, which answers 503 (never pretends to send). Never WhatsApp. */
  otpSender?: OtpSender;
  /** Verifies Google ID tokens. Absent: Google sign-in is off. Tests inject a fake; the server builds the real one from GOOGLE_OAUTH_CLIENT_IDS. */
  googleVerifier?: GoogleVerifier;
  /** Tests only: a fixed clock for meal windows. Refused when NODE_ENV is production. */
  clock?: () => Date;
  /** The assistant's language model (Gemini). Absent: the assistant reports itself disabled. */
  assistantModel?: AssistantModel;
  /** The WhatsApp AI agents' model. Present only when AI_AGENT_ENABLED=true and a key is set. */
  agentModel?: ToolModel;
  /** Road distance for student arrival estimates (OSRM). Absent: straight-line estimate only. */
  roadDistance?: RoadDistance;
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
    demoEnabled: config.demoPassword !== undefined,
  });
  const messService = createMessService(prisma);
  const studentService = createStudentService(prisma, messService);
  const mealTypeService = createMealTypeService(prisma);
  const templateService = createTemplateService(prisma);
  const menuDayService = createMenuDayService(prisma);
  const publicationService = createPublicationService(prisma);
  const publishedMenuService = createPublishedMenuService(prisma);
  const menuShareService = createMenuShareService(prisma, publishedMenuService);
  // `deps.clock` exists only for tests that must fix the time of a meal window; the services refuse it in production.
  const mealsService = createMealsService(prisma, deps.clock ? { clock: deps.clock } : {});
  const catalogueService = createCatalogueService(prisma);
  const subscriptionService = createSubscriptionService(prisma);
  const ledgerService = createLedgerService(prisma);
  const cycleService = createCycleService(prisma);
  const adjustmentService = createAdjustmentService(prisma);
  const outboxWorker = createOutboxWorker(prisma);
  const closureService = createClosureService(prisma);
  const todayService = createTodayService(prisma);
  const guestMealService = createGuestMealService(prisma);
  const connections = createConnectionService(prisma, config.whatsappSignup ?? null);
  // With real numbers, "can send" is a fact about each mess; the development mock answers for all of them.
  const deliveryEnabled = config.whatsappSignup ? connections.deliverable : (config.whatsappDeliveryEnabled ?? false);
  const shortageService = createShortageService(prisma, { deliveryEnabled });
  const whatsappService = createWhatsAppService(prisma, { deliveryEnabled });
  const ownerService = createOwnerService(prisma, { deliveryEnabled });
  const staffInvitations = createStaffInvitationService(prisma);
  const joinService = createJoinService(prisma, studentService);
  const notificationService = createNotificationService(prisma);
  const kitchenQrService = createKitchenQrService(prisma, () => new Date(), config.appBaseUrl ?? null);
  const dineInService = createDineInService(prisma, mealsService, deps.clock ? { clock: deps.clock } : {});
  const googleAuthService = createGoogleAuthService(prisma, { verifier: deps.googleVerifier ?? disabledGoogleVerifier, auth: authService, passwordHashing: config.passwordHashing });
  const otpSender = deps.otpSender ?? disabledOtpSender;
  const studentAccessService = createStudentAccessService(prisma, { qr: kitchenQrService, otp: otpSender, auth: authService, students: studentService, dineIn: dineInService, ...(deps.clock ? { clock: deps.clock } : {}) });
  // A model is given only when the server's AI switch is on; without one nothing is ever queued.
  const agentQueue = createAgentQueue(prisma, { model: deps.agentModel ?? null, logger: deps.logger });
  const delivery = createDeliveryService(prisma);
  const deliveryLinks = createDeliveryLinksService(prisma, deps.roadDistance ? { roadDistance: deps.roadDistance } : {});

  // Order matters: logging first so every request (even rejected ones) gets an ID.
  app.use(requestLogger(deps.logger));
  app.use(helmet());
  // The Meta webhook reads its RAW body (signature) and is not JSON-gated or session-authenticated, so it comes first.
  if (config.whatsappWebhook) {
    const receipts = combineReceipts(
      createWhatsAppDispatcher(prisma, createDisabledProvider(), mealsService),
      createOwnerDispatcher(prisma, createDisabledProvider()),
    );
    const allReceipts = combineReceipts(receipts, agentQueue);
    app.use(
      "/api/v1/whatsapp/webhook",
      whatsappWebhookRouter({ ...config.whatsappWebhook, numbers: connections, inbound: createInboundRouter(ownerService, whatsappService, joinService, agentQueue), receipts: allReceipts, logger: deps.logger }),
    );
  }
  const razorpay = deps.razorpay ? { client: deps.razorpay.client, service: createRazorpayService(prisma, { ...deps.razorpay, ledger: ledgerService }) } : null;
  // Like the Meta webhook: it needs the RAW body for its signature, so it comes before the JSON parser.
  const platformBilling = createPlatformBillingService(prisma, { client: deps.platformBilling?.client });
  // One signed endpoint for both kinds of payment. Each order belongs to exactly one system: the platform's orders are
  // looked up first, everything else goes to students' payments.
  const webhookClient = razorpay?.client ?? deps.platformBilling?.client;
  if (webhookClient) {
    const handleEvent = async (payload: unknown) => {
      const platform = await platformBilling.handleEvent(payload);
      return platform !== "NOT_PLATFORM" ? platform : razorpay ? razorpay.service.handleEvent(payload) : "IGNORED";
    };
    app.use("/api/v1/webhooks/razorpay", razorpayWebhookRouter(webhookClient, { handleEvent }, deps.logger));
  }
  app.use(requireJsonForMutations);
  const json = express.json({ limit: JSON_BODY_LIMIT });
  app.use((req, res, next) => (RECEIPT_UPLOAD_PATH.test(req.path) || DEMO_IMPORT_UPLOAD_PATH.test(req.path) || STUDENT_IMPORT_UPLOAD_PATH.test(req.path) ? next() : json(req, res, next)));

  // Public routes.
  app.use("/api/v1/health", healthRouter(deps.checkDatabase));
  // The student menu link: read-only published menus by a revocable random token, no session.
  app.use("/api/v1/public/menus", publicMenuRouter(menuShareService));
  // A kitchen-staff invitation link: shows who invited you, grants nothing.
  app.use("/api/v1/public/staff-invitations", publicStaffInvitationRouter(staffInvitations));
  // The joining QR: asks to join, grants nothing.
  app.use("/api/v1/public/join", publicJoinRouter(joinService));
  app.use("/api/v1/public/kitchen-qr", publicKitchenQrRouter(kitchenQrService, otpSender));
  // A student's delivery tracking link and address link: each a secret, expiring, revocable token, no session.
  app.use("/api/v1/public/delivery", publicDeliveryRouter(deliveryLinks));

  // A student paying their dues: authorized by a one-order pay token, no session.
  if (razorpay) app.use("/api/v1/public/payments", razorpayPublicRouter(razorpay.service));

  // A student's bill with the QR to pay their messwala directly: authorized by the link token, no session.
  const upiService = createUpiService(prisma, ledgerService, { cipher: deps.upiCipher ?? null, logger: deps.logger });
  app.use("/api/v1/public/bills", publicBillRouter(upiService));

  // Everything below knows who is calling (if anyone).
  app.use("/api/v1", authenticate(authService, sessionCookieName(config.cookieSecure)));
  app.use("/api/v1", demoReadOnly);
  const verification =
    config.emailVerification === false
      ? null
      : createEmailVerificationService(prisma, authService, deps.emailSender ?? null, { passwordHashing: config.passwordHashing });
  const passwordReset = createPasswordResetService(prisma, deps.emailSender ?? null, { appBaseUrl: config.appBaseUrl ?? null, passwordHashing: config.passwordHashing });
  app.use("/api/v1/student-access", studentAccessRouter(studentAccessService, { cookieSecure: config.cookieSecure, rateLimits: config.authRateLimits }));
  app.use("/api/v1", studentAuthRouter(prisma, authService, { cookieSecure: config.cookieSecure, rateLimits: config.authRateLimits }));
  app.use("/api/v1/auth", authRouter(authService, { passwordReset, cookieSecure: config.cookieSecure, rateLimits: config.authRateLimits, verification, demoPassword: config.demoPassword ?? null, google: googleAuthService }));
  app.use("/api/v1/messes", messRouter(prisma, messService));
  app.use("/api/v1/messes", studentRouter(prisma, studentService));
  // Kitchen Staff Interface: no mess in the URL; the mess comes from the caller's kitchen membership.
  app.use("/api/v1/kitchen/guest-meals", guestMealsKitchenRouter(prisma, guestMealService));
  app.use("/api/v1/kitchen", kitchenDineInRouter(prisma, dineInService, kitchenQrService, config.scanRateLimits));
  app.use("/api/v1/kitchen", kitchenRouter(prisma, publishedMenuService, mealsService, todayService, shortageService, config.scanRateLimits));
  const manualPassService = createManualPassService(prisma, mealsService);
  app.use("/api/v1/messes", mealsRouter(prisma, mealsService, manualPassService));
  // The signed-in student's own routes (the Android app): the student is the caller's own membership of :messId.
  app.use("/api/v1/student/messes", studentDineInRouter(prisma, mealsService, dineInService, kitchenQrService));
  app.use("/api/v1/student/messes", studentPortalRouter(prisma, { published: publishedMenuService, subscriptions: subscriptionService, upi: upiService, passes: manualPassService, delivery: deliveryLinks, addresses: delivery }));
  app.use("/api/v1/messes", billingRouter(prisma, catalogueService, subscriptionService, ledgerService, cycleService, adjustmentService, outboxWorker));
  if (razorpay) app.use("/api/v1/messes", razorpayMessRouter(prisma, razorpay.service));
  app.use("/api/v1/messes", platformBillingRouter(prisma, platformBilling));
  app.use("/api/v1/messes", guestMealsRouter(prisma, guestMealService));
  app.use("/api/v1/messes", upiRouter(prisma, upiService));
  app.use("/api/v1/messes", closureRouter(prisma, closureService));
  app.use("/api/v1/messes", todayRouter(prisma, todayService));
  app.use("/api/v1/messes", whatsappRouter(prisma, whatsappService));
  app.use("/api/v1/messes", feeReminderRouter(prisma, createFeeReminderService(prisma, { connected: deliveryEnabled, templateConfigured: Boolean(config.whatsappSignup?.templates?.FEE_REMINDER) })));
  app.use("/api/v1/messes", staffInvitationRouter(prisma, staffInvitations));
  app.use("/api/v1/messes", deliveryRouter(prisma, delivery, deliveryLinks, notificationService));
  app.use("/api/v1/staff-invitations", staffInvitationAcceptRouter(staffInvitations));
  app.use("/api/v1/messes", joinRouter(prisma, joinService));
  app.use("/api/v1/messes", kitchenQrRouter(prisma, kitchenQrService));
  app.use("/api/v1/messes", agentRouter(prisma, deps.agentModel !== undefined, (messId) => resolveDelivery(deliveryEnabled, messId)));
  app.use("/api/v1/messes", connectionRouter(prisma, connections));
  app.use("/api/v1/whatsapp/owner-link", ownerLinkRouter(ownerService));
  app.use("/api/v1/messes", shortageRouter(prisma, shortageService));
  const mealRequestService = createMealRequestService(prisma);
  app.use("/api/v1/messes", mealRequestRouter(prisma, mealRequestService));
  app.use("/api/v1/kitchen", kitchenMealRequestRouter(prisma, mealRequestService));
  app.use("/api/v1/messes", announcementRouter(prisma, createAnnouncementService(prisma, { deliveryEnabled, templateConfigured: config.whatsappSignup?.templates?.ANNOUNCEMENT !== undefined }), createShortageReportService(prisma)));
  app.use("/api/v1/messes", activityRouter(prisma, createActivityService(prisma)));
  app.use("/api/v1/messes", menuShareRouter(prisma, menuShareService));
  app.use("/api/v1/messes", analyticsRouter(prisma, createAnalyticsService(prisma, ledgerService)));
  app.use("/api/v1/messes", inventoryRouter(prisma, createInventoryService(prisma)));
  app.use("/api/v1/messes", notificationRouter(prisma, notificationService, deps.notificationHub ?? null));
  // The kitchen's copy of the same routes, with the mess taken from the kitchen membership.
  app.use("/api/v1/kitchen", notificationRouter(prisma, notificationService, deps.notificationHub ?? null, "kitchen"));
  const ocrEngine = deps.ocr ?? createTesseractOcr();
  const expenseService = createExpenseService(prisma, { ocr: ocrEngine, structurer: deps.receiptStructurer ?? null, vision: deps.receiptVision ?? null, logger: deps.logger });
  app.use("/api/v1/messes", expenseRouter(prisma, expenseService));
  app.use("/api/v1/messes", studentImportRouter(prisma, createStudentImportService(prisma, { students: studentService, ocr: ocrEngine, logger: deps.logger })));
  app.use(
    "/api/v1/messes",
    demoImportRouter(prisma, createDemoImportService(prisma, { demoMessIds: deps.demoImportMessIds ?? [], students: studentService, ledger: ledgerService, expenses: expenseService, inventory: createInventoryService(prisma), mealTypes: mealTypeService, templates: templateService })),
  );
  app.use("/api/v1/messes", studentAttendanceRouter(prisma));
  const attendanceService = createAttendanceService(prisma);
  app.use("/api/v1/messes", attendanceRouter(prisma, attendanceService));
  app.use("/api/v1/kitchen", kitchenAttendanceRouter(prisma, attendanceService));
  const assistantService = createAssistantService(prisma, deps.assistantModel ?? null, deps.logger);
  app.use("/api/v1/messes", assistantRouter(prisma, assistantService, "mess", config.assistantRateLimit));
  app.use("/api/v1/kitchen", assistantRouter(prisma, assistantService, "kitchen", config.assistantRateLimit));
  app.use("/api/v1/messes", reportRouter(prisma, createReportService(prisma, cycleService)));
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
