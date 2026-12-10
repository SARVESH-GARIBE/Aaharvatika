import {
  accountParamsSchema,
  accountsQuerySchema,
  cancelMealAdjustmentRequestSchema,
  cycleParamsSchema,
  dismissUncoveredRequestSchema,
  uncoveredCollectionParamsSchema,
  mealAdjustmentParamsSchema,
  mealAdjustmentsQuerySchema,
  openCyclePreviewRequestSchema,
  openCycleRequestSchema,
  recordMealAdjustmentRequestSchema,
  statementParamsSchema,
  summaryQuerySchema,
  billingPolicyRequestSchema,
  catalogueListQuerySchema,
  changePlanRequestSchema,
  createItemRequestSchema,
  createItemVersionRequestSchema,
  createPlanRequestSchema,
  createPlanVersionRequestSchema,
  createSubscriptionRequestSchema,
  endSubscriptionRequestSchema,
  itemChangeRequestSchema,
  IDEMPOTENT_REPLAY_HEADER,
  itemParamsSchema,
  ledgerAdjustmentRequestSchema,
  ledgerEntryParamsSchema,
  paymentCheckRequestSchema,
  PERMISSIONS,
  planBreakdownQuerySchema,
  planParamsSchema,
  planVersionParamsSchema,
  recordPaymentRequestSchema,
  recentLedgerQuerySchema,
  recordRefundRequestSchema,
  reverseEntryRequestSchema,
  subscriptionParamsSchema,
  subscriptionsQuerySchema,
} from "@aaharvatika/shared";
import { Router, type Request, type Response } from "express";
import type { z } from "zod";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { AdjustmentService } from "./adjustment.service.js";
import type { CatalogueService } from "./catalogue.service.js";
import type { CycleService } from "./cycle.service.js";
import type { OutboxWorker } from "./outbox.js";
import { idempotencyKeyOf } from "./idempotency.js";
import type { IdempotentResult, LedgerService } from "./ledger.service.js";
import type { SubscriptionService } from "./subscription.service.js";

/** A malformed id in the path is treated like a missing one (404), never echoed. */
function paramsOf<S extends z.ZodType>(schema: S, req: Request, what: string): z.output<S> {
  const parsed = schema.safeParse(req.params);
  if (!parsed.success) throw AppError.notFound(`${what} not found`);
  return parsed.data;
}

const actorOf = (req: Request) => ({ userId: authOf(req).userId, ipAddress: req.ip });

/** 201 for a new record and for a replay of it (marked with the Idempotent-Replayed header). */
function sendRecorded<T>(res: Response, result: IdempotentResult<T>): void {
  if (result.replayed) res.set(IDEMPOTENT_REPLAY_HEADER, "true");
  res.status(201).json(result.body);
}

/**
 * Billing routes (Payments & Billing · M4a), mounted at /api/v1/messes. MESSWALA only: kitchen staff and
 * students are refused (403), another mess is 404. Amounts are integer paise. Policy, plans and items are SETUP
 * and also work while the mess is PENDING; subscriptions need an ACTIVE mess (students exist only there).
 *
 * GET  /:messId/billing/policy                                     current, upcoming, history, defaults   [billing:view]   → 200
 * POST /:messId/billing/policy                                     a new policy version                    [billing:manage] → 201
 * GET  /:messId/billing/plans?archived=include|exclude             plans with their current version        [billing:view]   → 200
 * POST /:messId/billing/plans                                      { name, pricePaise, meals }             [billing:manage] → 201
 * GET  /:messId/billing/plans/:planId                              plan with every version                 [billing:view]   → 200
 * POST /:messId/billing/plans/:planId/versions                     { expectedVersion, pricePaise, meals }  [billing:manage] → 201
 * POST /:messId/billing/plans/:planId/archive | restore                                                    [billing:manage] → 200
 * GET  /:messId/billing/plans/:planId/versions/:version/breakdown?month=YYYY-MM  meal part / fixed part    [billing:view]   → 200
 * GET  /:messId/billing/items?archived=…, POST /:messId/billing/items, GET /:messId/billing/items/:itemId,
 * POST /:messId/billing/items/:itemId/versions | archive | restore                                         (same permissions)
 * GET  /:messId/billing/subscriptions?memberId&status=current|all                                         [billing:view]   → 200
 * GET  /:messId/billing/renewals      subscriptions ending in the next 7 days / ended in the last 7, not renewed [billing:view] → 200
 * POST /:messId/billing/subscriptions                              { memberId, planVersionId, startsOn }   [billing:manage] → 201
 * GET  /:messId/billing/subscriptions/:subscriptionId                                                      [billing:view]   → 200
 * POST /:messId/billing/subscriptions/:subscriptionId/end          { endsOn }                              [billing:manage] → 200
 * POST /:messId/billing/subscriptions/:subscriptionId/change-plan  { planVersionId, effectiveFrom }        [billing:manage] → 201
 * POST /:messId/billing/subscriptions/:subscriptionId/item-changes { itemVersionId, mealTypeId, quantityDelta, effectiveFrom } → 201
 *
 * Accounts and the ledger (M4b; ACTIVE mess; writes need an Idempotency-Key header):
 * GET  /:messId/billing/accounts?status=all|due|credit|settled     students with balances                   [billing:view]    → 200
 * GET  /:messId/billing/accounts/:memberId                         ledger, payments (refundable), refunds   [billing:view]    → 200
 * POST /:messId/billing/accounts/:memberId/payments/check          possible duplicates (warning only)       [payments:record] → 200
 * POST /:messId/billing/accounts/:memberId/payments                { amountPaise, method, reference, receivedOn }             [payments:record] → 201
 * POST /:messId/billing/accounts/:memberId/refunds                 { paymentId, amountPaise, method, reference, paidOn, reason } [payments:record] → 201
 * POST /:messId/billing/accounts/:memberId/adjustments             { amountPaise (signed), reason }          [billing:manage]  → 201
 * GET  /:messId/billing/ledger/recent?limit=20                    the mess's latest entries (dashboard)    [billing:view]    → 200
 * POST /:messId/billing/ledger/:entryId/reverse                    { reason }                               [payments:record] → 201
 *
 * Billing engine (M4c; ACTIVE mess):
 * GET  /:messId/billing/cycles                                     cycles, next month to open              [billing:view]   → 200
 * POST /:messId/billing/cycles/preview-open                        { month } → fees + previewHash          [billing:manage] → 200
 * POST /:messId/billing/cycles/open                                { month, previewHash }                  [billing:manage] → 201
 * POST /:messId/billing/cycles/:cycleId/preview-close              blockers, pending events, what it posts [billing:manage] → 200
 * POST /:messId/billing/cycles/:cycleId/close                                                              [billing:manage] → 200
 * GET  /:messId/billing/cycles/:cycleId/reconciliation                                                     [billing:view]   → 200
 * GET  /:messId/billing/summary?cycle=<cycleId>                    per-student totals (frozen or live)     [billing:view]   → 200
 * GET  /:messId/billing/statements/:statementId                    a frozen statement with its lines       [billing:view]   → 200
 * GET  /:messId/billing/meal-adjustments?memberId&from&to                                                  [billing:view]   → 200
 * POST /:messId/billing/meal-adjustments                           { memberId, kind, date, mealTypeId, itemId, quantity, requestedVia, requestedAt, overrideReason } → 201
 * POST /:messId/billing/meal-adjustments/:adjustmentId/cancel      { reason, overrideReason }              [billing:manage] → 200
 * POST /:messId/billing/cycles/:cycleId/uncovered-collections/:collectionId/dismiss  { reason } (no charge) [billing:manage] → 201 (200 replay)
 * POST /:messId/billing/outbox/retry                               waiting late events due now, then settle [billing:manage] → 200
 */
export function billingRouter(
  prisma: PrismaClient,
  catalogue: CatalogueService,
  subscriptions: SubscriptionService,
  ledger: LedgerService,
  cycles: CycleService,
  adjustments: AdjustmentService,
  outbox: OutboxWorker,
): Router {
  const router = Router();
  router.use(requireAuth);
  const setupView = requireMessAccess(prisma, PERMISSIONS.BILLING_VIEW, { allowPending: true });
  const setupManage = requireMessAccess(prisma, PERMISSIONS.BILLING_MANAGE, { allowPending: true });
  const view = requireMessAccess(prisma, PERMISSIONS.BILLING_VIEW);
  const manage = requireMessAccess(prisma, PERMISSIONS.BILLING_MANAGE);
  const record = requireMessAccess(prisma, PERMISSIONS.PAYMENTS_RECORD);

  // ── Policy ────────────────────────────────────────────────────────────────
  router.get("/:messId/billing/policy", setupView, async (req, res) => {
    res.json(await catalogue.getPolicy(tenantOf(req)));
  });
  router.post("/:messId/billing/policy", setupManage, async (req, res) => {
    res.status(201).json(await catalogue.setPolicy(tenantOf(req), validate(billingPolicyRequestSchema, req.body), actorOf(req)));
  });

  // ── Plans ─────────────────────────────────────────────────────────────────
  router.get("/:messId/billing/plans", setupView, async (req, res) => {
    res.json(await catalogue.listPlans(tenantOf(req), validate(catalogueListQuerySchema, req.query)));
  });
  router.post("/:messId/billing/plans", setupManage, async (req, res) => {
    res.status(201).json(await catalogue.createPlan(tenantOf(req), validate(createPlanRequestSchema, req.body), actorOf(req)));
  });
  router.get("/:messId/billing/plans/:planId", setupView, async (req, res) => {
    res.json(await catalogue.getPlan(tenantOf(req), paramsOf(planParamsSchema, req, "Plan").planId));
  });
  router.post("/:messId/billing/plans/:planId/versions", setupManage, async (req, res) => {
    const { planId } = paramsOf(planParamsSchema, req, "Plan");
    res.status(201).json(await catalogue.createPlanVersion(tenantOf(req), planId, validate(createPlanVersionRequestSchema, req.body), actorOf(req)));
  });
  router.post("/:messId/billing/plans/:planId/archive", setupManage, async (req, res) => {
    res.json(await catalogue.setPlanArchived(tenantOf(req), paramsOf(planParamsSchema, req, "Plan").planId, true, actorOf(req)));
  });
  router.post("/:messId/billing/plans/:planId/restore", setupManage, async (req, res) => {
    res.json(await catalogue.setPlanArchived(tenantOf(req), paramsOf(planParamsSchema, req, "Plan").planId, false, actorOf(req)));
  });
  router.get("/:messId/billing/plans/:planId/versions/:version/breakdown", setupView, async (req, res) => {
    const { planId, version } = paramsOf(planVersionParamsSchema, req, "Plan version");
    res.json(await catalogue.planBreakdown(tenantOf(req), planId, version, validate(planBreakdownQuerySchema, req.query).month));
  });

  // ── Items ─────────────────────────────────────────────────────────────────
  router.get("/:messId/billing/items", setupView, async (req, res) => {
    res.json(await catalogue.listItems(tenantOf(req), validate(catalogueListQuerySchema, req.query)));
  });
  router.post("/:messId/billing/items", setupManage, async (req, res) => {
    res.status(201).json(await catalogue.createItem(tenantOf(req), validate(createItemRequestSchema, req.body), actorOf(req)));
  });
  router.get("/:messId/billing/items/:itemId", setupView, async (req, res) => {
    res.json(await catalogue.getItem(tenantOf(req), paramsOf(itemParamsSchema, req, "Item").itemId));
  });
  router.post("/:messId/billing/items/:itemId/versions", setupManage, async (req, res) => {
    const { itemId } = paramsOf(itemParamsSchema, req, "Item");
    res.status(201).json(await catalogue.createItemVersion(tenantOf(req), itemId, validate(createItemVersionRequestSchema, req.body), actorOf(req)));
  });
  router.post("/:messId/billing/items/:itemId/archive", setupManage, async (req, res) => {
    res.json(await catalogue.setItemArchived(tenantOf(req), paramsOf(itemParamsSchema, req, "Item").itemId, true, actorOf(req)));
  });
  router.post("/:messId/billing/items/:itemId/restore", setupManage, async (req, res) => {
    res.json(await catalogue.setItemArchived(tenantOf(req), paramsOf(itemParamsSchema, req, "Item").itemId, false, actorOf(req)));
  });

  // ── Subscriptions ─────────────────────────────────────────────────────────
  router.get("/:messId/billing/renewals", view, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await subscriptions.renewals(tenantOf(req)));
  });

  router.get("/:messId/billing/subscriptions", view, async (req, res) => {
    res.json(await subscriptions.list(tenantOf(req), validate(subscriptionsQuerySchema, req.query)));
  });
  router.post("/:messId/billing/subscriptions", manage, async (req, res) => {
    res.status(201).json(await subscriptions.create(tenantOf(req), validate(createSubscriptionRequestSchema, req.body), actorOf(req)));
  });
  router.get("/:messId/billing/subscriptions/:subscriptionId", view, async (req, res) => {
    res.json(await subscriptions.get(tenantOf(req), paramsOf(subscriptionParamsSchema, req, "Subscription").subscriptionId));
  });
  router.post("/:messId/billing/subscriptions/:subscriptionId/end", manage, async (req, res) => {
    const { subscriptionId } = paramsOf(subscriptionParamsSchema, req, "Subscription");
    res.json(await subscriptions.end(tenantOf(req), subscriptionId, validate(endSubscriptionRequestSchema, req.body).endsOn, actorOf(req)));
  });
  router.post("/:messId/billing/subscriptions/:subscriptionId/change-plan", manage, async (req, res) => {
    const { subscriptionId } = paramsOf(subscriptionParamsSchema, req, "Subscription");
    res.status(201).json(await subscriptions.changePlan(tenantOf(req), subscriptionId, validate(changePlanRequestSchema, req.body), actorOf(req)));
  });
  router.post("/:messId/billing/subscriptions/:subscriptionId/item-changes", manage, async (req, res) => {
    const { subscriptionId } = paramsOf(subscriptionParamsSchema, req, "Subscription");
    res.status(201).json(await subscriptions.addItemChange(tenantOf(req), subscriptionId, validate(itemChangeRequestSchema, req.body), actorOf(req)));
  });

  // ── Accounts, payments and the ledger (M4b) ─────────────────────────────────
  const memberOf = (req: Request) => paramsOf(accountParamsSchema, req, "Student").memberId;
  router.get("/:messId/billing/accounts", view, async (req, res) => {
    res.json(await ledger.listAccounts(tenantOf(req), validate(accountsQuerySchema, req.query).status));
  });
  router.get("/:messId/billing/accounts/:memberId", view, async (req, res) => {
    res.json(await ledger.getAccount(tenantOf(req), memberOf(req)));
  });
  router.post("/:messId/billing/accounts/:memberId/payments/check", record, async (req, res) => {
    res.json(await ledger.checkPayment(tenantOf(req), memberOf(req), validate(paymentCheckRequestSchema, req.body)));
  });
  router.post("/:messId/billing/accounts/:memberId/payments", record, async (req, res) => {
    const memberId = memberOf(req);
    const key = idempotencyKeyOf(req);
    sendRecorded(res, await ledger.recordPayment(tenantOf(req), memberId, key, validate(recordPaymentRequestSchema, req.body), actorOf(req)));
  });
  router.post("/:messId/billing/accounts/:memberId/refunds", record, async (req, res) => {
    const memberId = memberOf(req);
    const key = idempotencyKeyOf(req);
    sendRecorded(res, await ledger.recordRefund(tenantOf(req), memberId, key, validate(recordRefundRequestSchema, req.body), actorOf(req)));
  });
  router.post("/:messId/billing/accounts/:memberId/adjustments", manage, async (req, res) => {
    const memberId = memberOf(req);
    const key = idempotencyKeyOf(req);
    sendRecorded(res, await ledger.recordAdjustment(tenantOf(req), memberId, key, validate(ledgerAdjustmentRequestSchema, req.body), actorOf(req)));
  });
  router.get("/:messId/billing/ledger/recent", view, async (req, res) => {
    res.json(await ledger.recentEntries(tenantOf(req), validate(recentLedgerQuerySchema, req.query).limit));
  });
  router.post("/:messId/billing/ledger/:entryId/reverse", record, async (req, res) => {
    const { entryId } = paramsOf(ledgerEntryParamsSchema, req, "Ledger entry");
    const key = idempotencyKeyOf(req);
    sendRecorded(res, await ledger.reverseEntry(tenantOf(req), entryId, key, validate(reverseEntryRequestSchema, req.body), actorOf(req)));
  });

  // ── Billing engine (M4c) ──────────────────────────────────────────────────
  const cycleOf = (req: Request) => paramsOf(cycleParamsSchema, req, "Billing cycle").cycleId;
  router.get("/:messId/billing/cycles", view, async (req, res) => {
    res.json(await cycles.list(tenantOf(req)));
  });
  router.post("/:messId/billing/cycles/preview-open", manage, async (req, res) => {
    res.json(await cycles.previewOpen(tenantOf(req), validate(openCyclePreviewRequestSchema, req.body).month));
  });
  router.post("/:messId/billing/cycles/open", manage, async (req, res) => {
    res.status(201).json(await cycles.open(tenantOf(req), validate(openCycleRequestSchema, req.body), actorOf(req)));
  });
  router.post("/:messId/billing/cycles/:cycleId/preview-close", manage, async (req, res) => {
    res.json(await cycles.previewClose(tenantOf(req), cycleOf(req)));
  });
  router.post("/:messId/billing/cycles/:cycleId/close", manage, async (req, res) => {
    res.json(await cycles.close(tenantOf(req), cycleOf(req), actorOf(req)));
  });
  router.get("/:messId/billing/cycles/:cycleId/reconciliation", view, async (req, res) => {
    res.json(await cycles.reconciliation(tenantOf(req), cycleOf(req)));
  });
  router.get("/:messId/billing/payments/today", view, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await ledger.todayPayments(tenantOf(req)));
  });
  router.get("/:messId/billing/summary", view, async (req, res) => {
    res.json(await cycles.summary(tenantOf(req), validate(summaryQuerySchema, req.query).cycle));
  });
  router.get("/:messId/billing/statements/:statementId", view, async (req, res) => {
    res.json(await cycles.statement(tenantOf(req), paramsOf(statementParamsSchema, req, "Statement").statementId));
  });
  router.get("/:messId/billing/meal-adjustments", view, async (req, res) => {
    res.json(await adjustments.list(tenantOf(req), validate(mealAdjustmentsQuerySchema, req.query)));
  });
  router.post("/:messId/billing/meal-adjustments", manage, async (req, res) => {
    res.status(201).json(await adjustments.record(tenantOf(req), validate(recordMealAdjustmentRequestSchema, req.body), actorOf(req)));
  });
  router.post("/:messId/billing/meal-adjustments/:adjustmentId/cancel", manage, async (req, res) => {
    const { adjustmentId } = paramsOf(mealAdjustmentParamsSchema, req, "Meal adjustment");
    res.json(await adjustments.cancel(tenantOf(req), adjustmentId, validate(cancelMealAdjustmentRequestSchema, req.body), actorOf(req)));
  });
  router.post("/:messId/billing/cycles/:cycleId/uncovered-collections/:collectionId/dismiss", manage, async (req, res) => {
    const { cycleId, collectionId } = paramsOf(uncoveredCollectionParamsSchema, req, "Collection");
    const result = await cycles.dismissUncovered(tenantOf(req), cycleId, collectionId, validate(dismissUncoveredRequestSchema, req.body).reason, actorOf(req));
    if (result.replayed) res.set(IDEMPOTENT_REPLAY_HEADER, "true");
    res.status(result.replayed ? 200 : 201).json(result.body);
  });
  router.post("/:messId/billing/outbox/retry", manage, async (req, res) => {
    res.json(await outbox.retry(tenantOf(req).messId, authOf(req).userId));
  });

  return router;
}
