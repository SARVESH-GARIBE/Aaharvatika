import {
  cancelGuestMealSchema,
  createGuestMealSchema,
  guestKitchenQuerySchema,
  guestMealListQuerySchema,
  guestMealRangeQuerySchema,
  PERMISSIONS,
  recordGuestPaymentSchema,
  setGuestPriceSchema,
} from "@aaharvatika/shared";
import { Router, type Request } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireKitchenMess } from "../../middleware/require-kitchen-mess.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import { idempotencyKeyOf } from "../billing/idempotency.js";
import type { GuestMealService } from "./guest-meals.service.js";

const param = (req: Request, name: string) => String(req.params[name] ?? "");
const actorOf = (req: Request) => ({ userId: authOf(req).userId, ipAddress: req.ip });

/**
 * Guest meals for the messwala, mounted at /api/v1/messes (ACTIVE mess; every route is filtered by the mess in the URL).
 *
 * GET  /:messId/guest-meals/prices                   what a guest pays per meal               [billing:view]    → 200
 * PUT  /:messId/guest-meals/prices/:mealTypeId       set it {pricePaise}                       [billing:manage]  → 200
 * GET  /:messId/guest-meals/report?from&to           revenue: billed, collected, outstanding   [billing:view]    → 200
 * GET  /:messId/guest-meals?from&to&status&limit     entries with payment state                [billing:view]    → 200
 * POST /:messId/guest-meals                          register or record a walk-in (Idempotency-Key) [payments:record] → 201 (200 on a retry)
 * GET  /:messId/guest-meals/:id                      one entry and its payments                [billing:view]    → 200
 * POST /:messId/guest-meals/:id/collect              mark served (today only, once)            [payments:record] → 200
 * POST /:messId/guest-meals/:id/cancel {reason}      cancel an unserved, unpaid entry          [payments:record] → 200
 * POST /:messId/guest-meals/:id/payments             record a payment (Idempotency-Key)        [payments:record] → 201 (200 on a retry)
 * POST /:messId/guest-meals/:id/payments/:paymentId/cancel {reason}                             [payments:record] → 200
 */
export function guestMealsRouter(prisma: PrismaClient, service: GuestMealService): Router {
  const router = Router();
  router.use(requireAuth);
  const view = requireMessAccess(prisma, PERMISSIONS.BILLING_VIEW);
  const manage = requireMessAccess(prisma, PERMISSIONS.BILLING_MANAGE);
  const record = requireMessAccess(prisma, PERMISSIONS.PAYMENTS_RECORD);
  const noStore = (res: { set(k: string, v: string): unknown }) => res.set("Cache-Control", "no-store");

  router.get("/:messId/guest-meals/prices", view, async (req, res) => {
    noStore(res);
    res.json(await service.prices(tenantOf(req)));
  });
  router.put("/:messId/guest-meals/prices/:mealTypeId", manage, async (req, res) => {
    noStore(res);
    res.json(await service.setPrice(tenantOf(req), param(req, "mealTypeId"), validate(setGuestPriceSchema, req.body).pricePaise, actorOf(req)));
  });
  router.get("/:messId/guest-meals/report", view, async (req, res) => {
    const { from, to } = validate(guestMealRangeQuerySchema, req.query);
    noStore(res);
    res.json(await service.report(tenantOf(req), from, to));
  });
  router.get("/:messId/guest-meals", view, async (req, res) => {
    noStore(res);
    res.json(await service.list(tenantOf(req), validate(guestMealListQuerySchema, req.query)));
  });
  router.post("/:messId/guest-meals", record, async (req, res) => {
    const input = validate(createGuestMealSchema, req.body);
    const { meal, created } = await service.create(tenantOf(req), input, idempotencyKeyOf(req), actorOf(req));
    noStore(res);
    res.status(created ? 201 : 200).json(meal);
  });
  router.get("/:messId/guest-meals/:id", view, async (req, res) => {
    noStore(res);
    res.json(await service.get(tenantOf(req), param(req, "id")));
  });
  router.post("/:messId/guest-meals/:id/collect", record, async (req, res) => {
    noStore(res);
    res.json(await service.collect(tenantOf(req), param(req, "id"), actorOf(req)));
  });
  router.post("/:messId/guest-meals/:id/cancel", record, async (req, res) => {
    noStore(res);
    res.json(await service.cancel(tenantOf(req), param(req, "id"), validate(cancelGuestMealSchema, req.body).reason, actorOf(req)));
  });
  router.post("/:messId/guest-meals/:id/payments", record, async (req, res) => {
    const input = validate(recordGuestPaymentSchema, req.body);
    const { meal, created } = await service.recordPayment(tenantOf(req), param(req, "id"), input, idempotencyKeyOf(req), actorOf(req));
    noStore(res);
    res.status(created ? 201 : 200).json(meal);
  });
  router.post("/:messId/guest-meals/:id/payments/:paymentId/cancel", record, async (req, res) => {
    noStore(res);
    res.json(await service.cancelPayment(tenantOf(req), param(req, "id"), param(req, "paymentId"), validate(cancelGuestMealSchema, req.body).reason, actorOf(req)));
  });
  return router;
}

/**
 * The kitchen's view, mounted at /api/v1/kitchen/guest-meals. The mess comes from the caller's own kitchen membership
 * (no mess in the path). The kitchen sees who and how many, never a price or a payment.
 *
 * GET  /?date                  that day's guests (default today)                 [meals:collect] → 200
 * POST /:id/collect            serve them: once, only on the day of the meal      [meals:collect] → 200
 */
export function guestMealsKitchenRouter(prisma: PrismaClient, service: GuestMealService): Router {
  const router = Router();
  router.use(requireAuth);
  const collect = requireKitchenMess(prisma, PERMISSIONS.MEALS_COLLECT);
  router.get("/", collect, async (req, res) => {
    const { date } = validate(guestKitchenQuerySchema, req.query);
    res.set("Cache-Control", "no-store").json(await service.kitchenList(tenantOf(req), date));
  });
  router.post("/:id/collect", collect, async (req, res) => {
    const meal = await service.collect(tenantOf(req), param(req, "id"), actorOf(req));
    // The kitchen's answer carries no money.
    res.set("Cache-Control", "no-store").json({ id: meal.id, guestName: meal.guestName, mealName: meal.mealName, quantity: meal.quantity, status: meal.status, collectedAt: meal.collectedAt });
  });
  return router;
}
