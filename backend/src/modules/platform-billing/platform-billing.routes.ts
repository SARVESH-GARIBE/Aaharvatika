import { payPlatformInvoiceSchema, PERMISSIONS, platformVerifySchema } from "@aaharvatika/shared";
import { Router, type Request } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { PlatformBillingService } from "./platform-billing.service.js";

const param = (req: Request, name: string) => String(req.params[name] ?? "");

/**
 * The messwala's AaharVatika bill, mounted at /api/v1/messes. All need `platform_billing:manage` (MESSWALA only).
 *
 * GET  /:messId/platform-billing                                    status, current month, invoices   → 200
 * GET  /:messId/platform-billing/invoices/:invoiceId                one invoice and its payments      → 200
 * POST /:messId/platform-billing/invoices/:invoiceId/pay {}         Razorpay order for that invoice   → 201
 * POST /:messId/platform-billing/verify {razorpay_*}                checks Checkout's signature       → 200 (writes nothing)
 */
export function platformBillingRouter(prisma: PrismaClient, service: PlatformBillingService): Router {
  const router = Router();
  const guard = [requireAuth, requireMessAccess(prisma, PERMISSIONS.PLATFORM_BILLING_MANAGE)];
  router.get("/:messId/platform-billing", ...guard, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await service.summary(tenantOf(req)));
  });
  router.get("/:messId/platform-billing/invoices/:invoiceId", ...guard, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await service.invoice(tenantOf(req), param(req, "invoiceId")));
  });
  router.post("/:messId/platform-billing/invoices/:invoiceId/pay", ...guard, async (req, res) => {
    validate(payPlatformInvoiceSchema, req.body);
    res.status(201).set("Cache-Control", "no-store").json(await service.createOrder(tenantOf(req), param(req, "invoiceId"), { userId: authOf(req).userId, ipAddress: req.ip }));
  });
  router.post("/:messId/platform-billing/verify", ...guard, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await service.verify(tenantOf(req), validate(platformVerifySchema, req.body)));
  });
  return router;
}
