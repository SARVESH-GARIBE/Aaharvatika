import {
  createExpenseSchema,
  EXPENSE_CATEGORY_LABELS,
  expensesQuerySchema,
  expenseSummaryQuerySchema,
  PERMISSIONS,
  receiptUploadSchema,
  stockExpenseLineSchema,
  updateExpenseSchema,
  voidExpenseSchema,
} from "@aaharvatika/shared";
import express, { Router, type Request } from "express";
import { rateLimit } from "express-rate-limit";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { AppError } from "../../shared/errors/app-error.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { Actor } from "../mess/mess.service.js";
import { exportFileName, exportFormat, exportHeaders } from "../../shared/files/export-name.js";
import { toCsv, toExpensePdf, toXlsx } from "./export.js";
import type { ExpenseService } from "./expense.service.js";

/** The one route with a large body: the app's ordinary JSON parser skips it, and it is parsed only after the permission check. */
export const RECEIPT_UPLOAD_PATH = /^\/api\/v1\/messes\/[^/]+\/expenses\/receipts\/?$/i;

const actorOf = (req: Request): Actor => ({ userId: authOf(req).userId, ipAddress: req.ip });
const param = (req: Request, name: string) => String(req.params[name] ?? "");

/**
 * Expenses, mounted at /api/v1/messes. Messwala only (`expenses:manage`).
 *
 * POST /:messId/expenses/receipts { mimeType, data }     store a photo and read it (saves no expense) → 201
 * GET  /:messId/expenses/receipts/:receiptId/image       the photo                                     → 200
 * GET  /:messId/expenses?from&to&category&vendor         history                                       → 200
 * GET  /:messId/expenses/export?format=csv|xlsx|pdf&from&to&category&vendor   unvoided expenses, item by item → file
 * GET  /:messId/expenses/summary?month                                                                 → 200
 * POST /:messId/expenses                                  the REVIEWED expense                          → 201
 * GET  /:messId/expenses/:expenseId                       with items and history                        → 200
 * PUT  /:messId/expenses/:expenseId { expectedVersion }   correction                                    → 200
 * POST /:messId/expenses/:expenseId/void { reason }                                                     → 200
 * POST /:messId/expenses/:expenseId/lines/:lineId/stock { itemId, quantity }   add to inventory, once   → 201
 */
export function expenseRouter(prisma: PrismaClient, expenses: ExpenseService): Router {
  const router = Router();
  router.use(requireAuth);
  const manage = requireMessAccess(prisma, PERMISSIONS.EXPENSES_MANAGE, { allowPending: true });
  // Reading a photo costs processor time.
  const scans = rateLimit({
    windowMs: 10 * 60_000, limit: 20, standardHeaders: "draft-8", legacyHeaders: false,
    keyGenerator: (req) => `user:${req.auth?.userId ?? "none"}`,
    handler: (_req, _res, next) => next(new AppError(429, "TOO_MANY_REQUESTS", "Too many receipts. Please wait a few minutes")),
  });

  router.post("/:messId/expenses/receipts", manage, scans, express.json({ limit: "6mb" }), async (req, res) => {
    res.status(201).json(await expenses.scan(tenantOf(req), validate(receiptUploadSchema, req.body), actorOf(req)));
  });
  router.get("/:messId/expenses/receipts/:receiptId/image", manage, async (req, res) => {
    const image = await expenses.image(tenantOf(req), param(req, "receiptId"));
    res.set({ "Content-Type": image.mimeType, "Content-Disposition": "inline", "Cache-Control": "private, no-store" }).send(image.data);
  });
  router.get("/:messId/expenses", manage, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await expenses.list(tenantOf(req), validate(expensesQuerySchema, req.query)));
  });
  // Registered before /:expenseId so "export" is never read as an id.
  router.get("/:messId/expenses/export", manage, async (req, res) => {
    const format = exportFormat(req.query["format"]);
    const { format: _format, ...filters } = req.query;
    const query = validate(expensesQuerySchema, filters);
    const tenant = tenantOf(req);
    const bills = await expenses.exportBills(tenant, query);
    const name = exportFileName("expenses", format, query);
    res.set(exportHeaders(name, format));
    if (format === "xlsx") res.send(toXlsx(bills));
    else if (format === "pdf") {
      const mess = await prisma.mess.findUnique({ where: { id: tenant.messId }, select: { name: true } });
      const period = query.from && query.to ? `${query.from} to ${query.to}` : query.from ? `From ${query.from}` : query.to ? `Until ${query.to}` : "All dates";
      const filter = [query.category ? `Category: ${EXPENSE_CATEGORY_LABELS[query.category]}` : null, query.vendor ? `Vendor: ${query.vendor}` : null].filter(Boolean).join(" - ");
      res.send(toExpensePdf(bills, { messName: mess?.name ?? "Mess", period: filter ? `${period} - ${filter}` : period, generated: new Date().toISOString().slice(0, 10) }));
    } else res.send(toCsv(bills));
  });
  router.get("/:messId/expenses/summary", manage, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await expenses.summary(tenantOf(req), validate(expenseSummaryQuerySchema, req.query).month));
  });
  router.post("/:messId/expenses", manage, async (req, res) => {
    res.status(201).json(await expenses.create(tenantOf(req), validate(createExpenseSchema, req.body), actorOf(req)));
  });
  router.get("/:messId/expenses/:expenseId", manage, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await expenses.get(tenantOf(req), param(req, "expenseId")));
  });
  router.put("/:messId/expenses/:expenseId", manage, async (req, res) => {
    res.json(await expenses.update(tenantOf(req), param(req, "expenseId"), validate(updateExpenseSchema, req.body), actorOf(req)));
  });
  router.post("/:messId/expenses/:expenseId/void", manage, async (req, res) => {
    res.json(await expenses.void(tenantOf(req), param(req, "expenseId"), validate(voidExpenseSchema, req.body).reason, actorOf(req)));
  });
  router.post("/:messId/expenses/:expenseId/lines/:lineId/stock", manage, async (req, res) => {
    res.status(201).json(await expenses.stock(tenantOf(req), param(req, "expenseId"), param(req, "lineId"), validate(stockExpenseLineSchema, req.body), actorOf(req)));
  });
  return router;
}
