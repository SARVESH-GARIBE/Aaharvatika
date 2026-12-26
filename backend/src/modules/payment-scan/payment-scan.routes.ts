import { PERMISSIONS, receiptUploadSchema } from "@aaharvatika/shared";
import express, { Router } from "express";
import { rateLimit } from "express-rate-limit";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { tenantOf, validate } from "../../shared/http/validate.js";
import type { PaymentScanService } from "./payment-scan.service.js";

/** The one route here with a large body: the ordinary JSON parser skips it; it is parsed after the permission check. */
export const PAYMENT_SCAN_PATH = /^\/api\/v1\/messes\/[^/]+\/billing\/payment-scan\/?$/i;

/**
 * POST /api/v1/messes/:messId/billing/payment-scan { mimeType, data } → 200 PaymentScanResponse
 * Messwala only (payments:record). Reads a picture and SUGGESTS payment fields; it records nothing.
 */
export function paymentScanRouter(prisma: PrismaClient, service: PaymentScanService): Router {
  const router = Router();
  router.use(requireAuth);
  const guard = requireMessAccess(prisma, PERMISSIONS.PAYMENTS_RECORD);
  const scans = rateLimit({
    windowMs: 10 * 60_000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false,
    keyGenerator: (req) => `user:${req.auth?.userId ?? "none"}`,
    handler: (_req, _res, next) => next(new AppError(429, "TOO_MANY_REQUESTS", "Too many pictures. Please wait a few minutes")),
  });
  router.post("/:messId/billing/payment-scan", guard, scans, express.json({ limit: "6mb" }), async (req, res) => {
    res.set("Cache-Control", "no-store").json(await service.scan(tenantOf(req), validate(receiptUploadSchema, req.body)));
  });
  return router;
}
