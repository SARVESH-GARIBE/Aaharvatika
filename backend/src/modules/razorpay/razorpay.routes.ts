import { createRazorpayOrderSchema, PERMISSIONS, razorpayCheckoutSchema, razorpayVerifySchema } from "@aaharvatika/shared";
import express, { Router, type Request } from "express";
import { rateLimit } from "express-rate-limit";
import type { Logger } from "pino";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { RazorpayClient } from "./razorpay.client.js";
import type { RazorpayService } from "./razorpay.service.js";

const param = (req: Request, name: string) => String(req.params[name] ?? "");

/**
 * POST /api/v1/webhooks/razorpay. No session and no JSON middleware: the signature covers the exact bytes Razorpay
 * sent and is checked before anything is parsed. 2xx = handled or deliberately ignored; an error makes Razorpay retry.
 */
export function razorpayWebhookRouter(client: Pick<RazorpayClient, "verifyWebhookSignature">, service: { handleEvent(payload: unknown): Promise<unknown> }, logger: Logger): Router {
  const router = Router();
  router.post("/", express.raw({ type: () => true, limit: "256kb" }), async (req, res, next) => {
    try {
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!client.verifyWebhookSignature(raw, req.get("x-razorpay-signature"))) {
        logger.warn("Razorpay webhook: rejected a request with a missing or wrong signature");
        res.sendStatus(401);
        return;
      }
      let payload: unknown;
      try {
        payload = JSON.parse(raw.toString("utf8"));
      } catch {
        res.sendStatus(400);
        return;
      }
      const outcome = await service.handleEvent(payload);
      logger.info({ outcome }, "Razorpay webhook");
      res.sendStatus(200);
    } catch (err) {
      next(err);
    }
  });
  return router;
}

/**
 * The student's side, mounted at /api/v1/public/payments. The pay token is the authorization and travels in the body
 * (request paths are logged).
 *
 * POST /checkout { token }                                                         → 200 what Razorpay Checkout needs
 * POST /verify   { token, razorpay_order_id, razorpay_payment_id, razorpay_signature } → 200 { status }  (records nothing)
 */
export function razorpayPublicRouter(service: RazorpayService): Router {
  const router = Router();
  router.use(
    rateLimit({
      windowMs: 15 * 60_000, limit: 60, standardHeaders: "draft-8", legacyHeaders: false,
      handler: (_req, _res, next) => next(new AppError(429, "TOO_MANY_REQUESTS", "Too many attempts. Please wait and try again later.")),
    }),
  );
  router.post("/checkout", async (req, res) => {
    res.set("Cache-Control", "no-store").json(await service.checkout(validate(razorpayCheckoutSchema, req.body).token));
  });
  router.post("/verify", async (req, res) => {
    res.set("Cache-Control", "no-store").json(await service.verify(validate(razorpayVerifySchema, req.body)));
  });
  return router;
}

/**
 * The messwala's side, mounted at /api/v1/messes. All need `payments:record`.
 *
 * POST /:messId/billing/accounts/:memberId/razorpay/orders {}   order for the student's balance + pay token → 201
 * GET  /:messId/billing/razorpay/unrecorded                     captured money not in the ledger            → 200
 * POST /:messId/billing/razorpay/payments/:id/retry {}          try again to record a captured payment      → 200
 */
export function razorpayMessRouter(prisma: PrismaClient, service: RazorpayService): Router {
  const router = Router();
  const guard = [requireAuth, requireMessAccess(prisma, PERMISSIONS.PAYMENTS_RECORD)];
  router.post("/:messId/billing/accounts/:memberId/razorpay/orders", ...guard, async (req, res) => {
    validate(createRazorpayOrderSchema, req.body);
    res.status(201).set("Cache-Control", "no-store").json(await service.createOrder(tenantOf(req), param(req, "memberId"), { userId: authOf(req).userId, ipAddress: req.ip }));
  });
  router.get("/:messId/billing/razorpay/unrecorded", ...guard, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await service.unrecorded(tenantOf(req)));
  });
  router.post("/:messId/billing/razorpay/payments/:id/retry", ...guard, async (req, res) => {
    res.json(await service.retry(tenantOf(req), param(req, "id")));
  });
  return router;
}
