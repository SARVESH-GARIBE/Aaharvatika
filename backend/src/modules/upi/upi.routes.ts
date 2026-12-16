import { createBillLinkSchema, PERMISSIONS, publicBillSchema, saveUpiAccountSchema, setPrimaryUpiAccountSchema } from "@aaharvatika/shared";
import { Router, type Request } from "express";
import { rateLimit } from "express-rate-limit";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { UpiService } from "./upi.service.js";

const memberIdOf = (req: Request) => String(req.params["memberId"] ?? "");
const actorOf = (req: Request) => ({ userId: authOf(req).userId, ipAddress: req.ip });

/**
 * Mounted at /api/v1/messes. Messwala only.
 *
 * GET    /:messId/billing/upi                                accounts (masked) + primary's QR    [billing:view]    → 200
 * POST   /:messId/billing/upi/accounts { upiId }             add a UPI account                   [billing:manage]  → 201
 * PUT    /:messId/billing/upi/accounts/:id { upiId }         replace one account's UPI ID        [billing:manage]  → 200
 * POST   /:messId/billing/upi/accounts/:id/primary {}        make it the one students pay        [billing:manage]  → 200
 * DELETE /:messId/billing/upi/accounts/:id                   remove it                           [billing:manage]  → 200
 * GET  /:messId/billing/accounts/:memberId/upi               a student's bill with its QR        [billing:view]    → 200
 * POST /:messId/billing/accounts/:memberId/bill-link {}      a link to give that student         [payments:record] → 201
 */
export function upiRouter(prisma: PrismaClient, upi: UpiService): Router {
  const router = Router();
  const access = (permission: Parameters<typeof requireMessAccess>[1]) => [requireAuth, requireMessAccess(prisma, permission)];
  router.get("/:messId/billing/upi", ...access(PERMISSIONS.BILLING_VIEW), async (req, res) => {
    res.set("Cache-Control", "no-store").json(await upi.settings(tenantOf(req)));
  });
  const manage = access(PERMISSIONS.BILLING_MANAGE);
  const idOf = (req: Request) => String(req.params["accountId"] ?? "");
  router.post("/:messId/billing/upi/accounts", ...manage, async (req, res) => {
    res.status(201).set("Cache-Control", "no-store").json(await upi.addAccount(tenantOf(req), validate(saveUpiAccountSchema, req.body).upiId, actorOf(req)));
  });
  router.put("/:messId/billing/upi/accounts/:accountId", ...manage, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await upi.editAccount(tenantOf(req), idOf(req), validate(saveUpiAccountSchema, req.body).upiId, actorOf(req)));
  });
  router.post("/:messId/billing/upi/accounts/:accountId/primary", ...manage, async (req, res) => {
    validate(setPrimaryUpiAccountSchema, req.body);
    res.set("Cache-Control", "no-store").json(await upi.setPrimary(tenantOf(req), idOf(req), actorOf(req)));
  });
  router.delete("/:messId/billing/upi/accounts/:accountId", ...manage, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await upi.removeAccount(tenantOf(req), idOf(req), actorOf(req)));
  });
  router.get("/:messId/billing/accounts/:memberId/upi", ...access(PERMISSIONS.BILLING_VIEW), async (req, res) => {
    res.set("Cache-Control", "no-store").json(await upi.bill(tenantOf(req), memberIdOf(req)));
  });
  router.post("/:messId/billing/accounts/:memberId/bill-link", ...access(PERMISSIONS.PAYMENTS_RECORD), async (req, res) => {
    validate(createBillLinkSchema, req.body);
    res.status(201).set("Cache-Control", "no-store").json(await upi.createLink(tenantOf(req), memberIdOf(req), actorOf(req)));
  });
  return router;
}

/**
 * The student's bill, mounted at /api/v1/public/bills: no account, the link token is the authorization. It travels in
 * the body, because request paths are logged.
 */
export function publicBillRouter(upi: UpiService): Router {
  const router = Router();
  const perIp = rateLimit({
    windowMs: 60_000, limit: 120, standardHeaders: "draft-8", legacyHeaders: false,
    handler: (_req, _res, next) => next(new AppError(429, "TOO_MANY_REQUESTS", "Too many requests. Please wait a moment and try again.")),
  });
  router.post("/", perIp, async (req, res) => {
    res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" });
    res.json(await upi.publicBill(validate(publicBillSchema, req.body).token));
  });
  return router;
}
