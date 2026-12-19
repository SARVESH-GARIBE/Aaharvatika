import {
  createInventoryItemSchema,
  discardBatchSchema,
  inventoryItemsQuerySchema,
  PERMISSIONS,
  recordStockMovementSchema,
  stockMovementsQuerySchema,
  updateInventoryItemSchema,
} from "@aaharvatika/shared";
import { Router, type Request } from "express";
import type { PrismaClient } from "../../config/database.js";
import { requireAuth } from "../../middleware/authenticate.js";
import { requireMessAccess } from "../../middleware/require-mess-access.js";
import { authOf, tenantOf, validate } from "../../shared/http/validate.js";
import type { Actor } from "../mess/mess.service.js";
import type { InventoryService } from "./inventory.service.js";

const actorOf = (req: Request): Actor => ({ userId: authOf(req).userId, ipAddress: req.ip });
const itemIdOf = (req: Request) => String(req.params["itemId"] ?? "");

/**
 * Inventory, mounted at /api/v1/messes. Messwala only (`inventory:manage`, also while the mess awaits approval);
 * kitchen staff get 403 and have no other inventory route, so purchase costs never reach them.
 *
 * GET   /:messId/inventory/items?archived=exclude|include            ingredients with balance and low flag → 200
 * POST  /:messId/inventory/items { name, unit, lowStockLevel? }       → 201
 * GET   /:messId/inventory/items/:itemId                              → 200
 * PATCH /:messId/inventory/items/:itemId { name?, lowStockLevel?, archived? }   the unit never changes → 200
 * POST  /:messId/inventory/items/:itemId/movements                    purchase, stock in, usage, wastage, count → 201
 * GET   /:messId/inventory/movements?itemId&kind&before&limit         stock history, newest first → 200
 */
export function inventoryRouter(prisma: PrismaClient, inventory: InventoryService): Router {
  const router = Router();
  router.use(requireAuth);
  const manage = requireMessAccess(prisma, PERMISSIONS.INVENTORY_MANAGE, { allowPending: true });

  router.get("/:messId/inventory/items", manage, async (req, res) => {
    const { archived } = validate(inventoryItemsQuerySchema, req.query);
    res.set("Cache-Control", "no-store").json(await inventory.list(tenantOf(req), archived));
  });
  router.post("/:messId/inventory/items", manage, async (req, res) => {
    res.status(201).json(await inventory.create(tenantOf(req), validate(createInventoryItemSchema, req.body), actorOf(req)));
  });
  router.get("/:messId/inventory/items/:itemId", manage, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await inventory.get(tenantOf(req), itemIdOf(req)));
  });
  router.patch("/:messId/inventory/items/:itemId", manage, async (req, res) => {
    res.json(await inventory.update(tenantOf(req), itemIdOf(req), validate(updateInventoryItemSchema, req.body), actorOf(req)));
  });
  router.post("/:messId/inventory/items/:itemId/movements", manage, async (req, res) => {
    res.status(201).json(await inventory.record(tenantOf(req), itemIdOf(req), validate(recordStockMovementSchema, req.body), actorOf(req)));
  });
  router.get("/:messId/inventory/batches", manage, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await inventory.batches(tenantOf(req)));
  });
  router.post("/:messId/inventory/batches/:batchId/used", manage, async (req, res) => {
    await inventory.clearBatch(tenantOf(req), String(req.params["batchId"] ?? ""), null, actorOf(req));
    res.status(204).end();
  });
  router.post("/:messId/inventory/batches/:batchId/discard", manage, async (req, res) => {
    await inventory.clearBatch(tenantOf(req), String(req.params["batchId"] ?? ""), validate(discardBatchSchema, req.body), actorOf(req));
    res.status(204).end();
  });
  router.get("/:messId/inventory/movements", manage, async (req, res) => {
    res.set("Cache-Control", "no-store").json(await inventory.movements(tenantOf(req), validate(stockMovementsQuerySchema, req.query)));
  });
  return router;
}
