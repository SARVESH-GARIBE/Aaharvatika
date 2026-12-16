import {
  EXPIRY_WARNING_DAYS,
  formatQuantity,
  INVENTORY_LIMITS,
  type DiscardBatchRequest,
  type InventoryBatchesResponse,
  parseQuantity,
  STOCK_UNIT_LABELS,
  WHOLE_UNITS,
  type CreateInventoryItemRequest,
  type InventoryItemsResponse,
  type InventoryItemView,
  type RecordStockMovementRequest,
  type RecordStockMovementResponse,
  type StockMovementsQuery,
  type StockMovementsResponse,
  type StockMovementView,
  type UpdateInventoryItemRequest,
} from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { readMessToday } from "../billing/billing-tx.js";
import type { Actor } from "../mess/mess.service.js";
import { addDays } from "../menus/domain/calendar.js";
import { alertBatchesInTx } from "./expiry.js";
import { createNotifications } from "../notifications/notify.js";

/**
 * Mess inventory (messwala only). The database keeps each ingredient's balance from its append-only movements (see
 * migration 20261210200000_inventory); this service validates input, gives clear errors before the database's own
 * checks would refuse, and audits every change in the same transaction. Nothing is ever deducted automatically.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ITEM_NOT_FOUND = () => AppError.notFound("Ingredient not found");

type ItemRow = { id: string; name: string; unit: InventoryItemView["unit"]; balanceMilli: bigint; lowStockMilli: bigint | null; archivedAt: Date | null };
const ITEM_SELECT = { id: true, name: true, unit: true, balanceMilli: true, lowStockMilli: true, archivedAt: true } as const;

function itemView(i: ItemRow, lastMovementAt: Date | null): InventoryItemView {
  const balance = Number(i.balanceMilli);
  const low = i.lowStockMilli === null ? null : Number(i.lowStockMilli);
  // Same rule as isLow().
  return {
    id: i.id,
    name: i.name,
    unit: i.unit,
    balance: formatQuantity(balance),
    lowStockLevel: low === null ? null : formatQuantity(low),
    low: isLow(balance, low, i.archivedAt !== null),
    archived: i.archivedAt !== null,
    lastMovementAt: lastMovementAt?.toISOString() ?? null,
  };
}

const MOVEMENT_SELECT = {
  id: true,
  itemId: true,
  kind: true,
  quantityMilli: true,
  balanceAfterMilli: true,
  occurredOn: true,
  costPaise: true,
  supplier: true,
  reason: true,
  createdAt: true,
  item: { select: { name: true, unit: true } },
  recorder: { select: { name: true } },
} as const;
type MovementRow = Prisma.StockMovementGetPayload<{ select: typeof MOVEMENT_SELECT }>;

function movementView(m: MovementRow): StockMovementView {
  const q = Number(m.quantityMilli);
  return {
    id: m.id,
    itemId: m.itemId,
    itemName: m.item.name,
    unit: m.item.unit,
    kind: m.kind,
    quantity: `${q > 0 ? "+" : ""}${formatQuantity(q)}`,
    balanceAfter: formatQuantity(Number(m.balanceAfterMilli)),
    occurredOn: m.occurredOn.toISOString().slice(0, 10),
    costPaise: m.costPaise === null ? null : Number(m.costPaise),
    supplier: m.supplier,
    reason: m.reason,
    recordedBy: m.recorder.name,
    createdAt: m.createdAt.toISOString(),
  };
}

const encodeCursor = (at: Date, id: string) => Buffer.from(`${at.toISOString()}|${id}`, "utf8").toString("base64url");
function decodeCursor(cursor: string): { at: Date; id: string } {
  const [iso, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const at = new Date(iso ?? "");
  if (!id || !UUID.test(id) || Number.isNaN(at.getTime())) throw new AppError(400, "INVALID_CURSOR", "Invalid page cursor");
  return { at, id };
}

/** Whole numbers only for counted units (pieces, packets). */
function checkUnit(unit: InventoryItemView["unit"], milli: number, field: string): void {
  if (WHOLE_UNITS.includes(unit) && milli % 1000 !== 0) {
    throw AppError.badRequest(`Use whole numbers for ${unit === "PIECE" ? "pieces" : "packets"}`, { field });
  }
}

/** Low = active, with a level set, and the balance at or below it (the same rule as `itemView().low`). */
function isLow(balanceMilli: number, lowMilli: number | null, archived: boolean): boolean {
  return !archived && lowMilli !== null && balanceMilli <= lowMilli;
}

/**
 * Inventory alert (dashboard S6): one notification when an ingredient CROSSES into low stock — called inside the
 * transaction that changed it, while the ingredient row is locked, with its state before and after. Staying low
 * never alerts again; going back above the level and dropping again does. Messwala audience only: kitchen staff
 * never receive inventory details. Not marked read for whoever caused it: it is an alert about the stock, not a
 * record of their action.
 */
async function alertIfNowLow(
  tx: Prisma.TransactionClient,
  messId: string,
  item: { id: string; name: string; unit: InventoryItemView["unit"] },
  before: { balance: number; low: number | null; archived: boolean },
  after: { balance: number; low: number | null; archived: boolean },
  eventKey: string,
): Promise<void> {
  if (isLow(before.balance, before.low, before.archived) || !isLow(after.balance, after.low, after.archived)) return;
  const unit = STOCK_UNIT_LABELS[item.unit];
  await createNotifications(tx, messId, `inventory-low:${item.id}:${eventKey}`, [
    {
      audience: "MESSWALA",
      kind: "inventory_low",
      severity: "WARNING",
      important: true,
      title: `Low stock: ${item.name}`,
      body: `${formatQuantity(after.balance)} ${unit} left (low at ${formatQuantity(after.low!)} ${unit}).`,
      link: `/m/${messId}/inventory/${item.id}`,
    },
  ]);
}

/**
 * One stock movement inside the caller's transaction (also used by Expenses, so a purchase line and its stock are
 * saved together or not at all). The caller checks the movement's date; returns the movement id.
 */
export async function recordStockInTx(tx: Prisma.TransactionClient, tenant: TenantContext, itemId: string, input: RecordStockMovementRequest, actor: Actor): Promise<string> {
  // Lock the ingredient so the balance checked here is the one the movement applies to.
  const [row] = await tx.$queryRaw<{ id: string; name: string; unit: InventoryItemView["unit"]; balance_milli: bigint; low_stock_milli: bigint | null; archived_at: Date | null }[]>`
    SELECT id, name, unit, balance_milli, low_stock_milli, archived_at FROM inventory_items WHERE mess_id = ${tenant.messId}::uuid AND id = ${itemId}::uuid FOR UPDATE`;
  if (!row) throw ITEM_NOT_FOUND();
  if (row.archived_at) throw AppError.conflict("INGREDIENT_ARCHIVED", "This ingredient is archived. Restore it to record stock");
  const balance = Number(row.balance_milli);

  let delta: number;
  if (input.kind === "ADJUSTMENT") {
    const counted = parseQuantity(input.countedQuantity)!;
    checkUnit(row.unit, counted, "countedQuantity");
    delta = counted - balance;
    if (delta === 0) throw AppError.conflict("STOCK_COUNT_UNCHANGED", "The count matches the current stock: nothing to adjust");
  } else {
    const q = parseQuantity(input.quantity)!;
    checkUnit(row.unit, q, "quantity");
    delta = input.kind === "USAGE" || input.kind === "WASTAGE" ? -q : q;
    if (balance + delta < 0) {
      throw new AppError(409, "INSUFFICIENT_STOCK", `Only ${formatQuantity(balance)} in stock`, { available: formatQuantity(balance) });
    }
  }
  if (balance + delta > INVENTORY_LIMITS.maxQuantity * 1000) throw AppError.badRequest("That would take the stock above the largest amount recorded");

  const purchase = input.kind === "PURCHASE" ? input : null;
  const created = await tx.stockMovement.create({
    data: {
      messId: tenant.messId,
      itemId: row.id,
      kind: input.kind,
      quantityMilli: BigInt(delta),
      balanceAfterMilli: 0n, // set by the database from the locked balance
      occurredOn: new Date(`${input.occurredOn}T00:00:00.000Z`),
      costPaise: purchase?.costPaise === null || purchase === null ? null : BigInt(purchase.costPaise),
      supplier: purchase?.supplier ?? null,
      reason: input.reason ?? null,
      recordedBy: actor.userId,
    },
    select: { id: true },
  });
  // Expiry is a reminder beside the movement; it never changes a balance.
  if ((input.kind === "PURCHASE" || input.kind === "STOCK_IN") && input.expiresOn) {
    if (input.expiresOn < input.occurredOn) throw new AppError(400, "EXPIRY_BEFORE_PURCHASE", "The expiry date cannot be before the purchase date");
    if (input.expiresOn > addDays(input.occurredOn, 3650)) throw AppError.badRequest("Check the expiry date", { field: "expiresOn" });
    const batch = await tx.inventoryBatch.create({
      data: { messId: tenant.messId, itemId: row.id, movementId: created.id, quantityMilli: BigInt(delta), expiresOn: new Date(`${input.expiresOn}T00:00:00.000Z`) },
      select: { id: true },
    });
    await alertBatchesInTx(tx, { batchId: batch.id });
  }
  await recordAudit(tx, {
    action: "inventory.stock_recorded",
    actorUserId: actor.userId,
    messId: tenant.messId,
    targetType: "inventory_item",
    targetId: row.id,
    metadata: {
      ingredient: row.name,
      kind: input.kind,
      quantity: `${delta > 0 ? "+" : ""}${formatQuantity(delta)}`,
      unit: row.unit,
      occurredOn: input.occurredOn,
      ...((input.kind === "PURCHASE" || input.kind === "STOCK_IN") && input.expiresOn ? { expiresOn: input.expiresOn } : {}),
      ...(purchase && purchase.costPaise !== null ? { costPaise: purchase.costPaise } : {}),
      ...(input.reason ? { reason: input.reason } : {}),
    },
    ipAddress: actor.ipAddress,
  });
  const lowLevel = row.low_stock_milli === null ? null : Number(row.low_stock_milli);
  await alertIfNowLow(tx, tenant.messId, row, { balance, low: lowLevel, archived: false }, { balance: balance + delta, low: lowLevel, archived: false }, `movement:${created.id}`);
  return created.id;
}

export function createInventoryService(prisma: PrismaClient, options: { clock?: () => Date } = {}) {
  async function lastMovements(messId: string, itemIds: string[]): Promise<Map<string, Date>> {
    if (itemIds.length === 0) return new Map();
    const rows = await prisma.stockMovement.groupBy({ by: ["itemId"], where: { messId, itemId: { in: itemIds } }, _max: { createdAt: true } });
    return new Map(rows.flatMap((r) => (r._max.createdAt ? [[r.itemId, r._max.createdAt] as const] : [])));
  }

  async function findItem(messId: string, itemId: string): Promise<ItemRow> {
    if (!UUID.test(itemId)) throw ITEM_NOT_FOUND();
    const item = await prisma.inventoryItem.findUnique({ where: { messId_id: { messId, id: itemId } }, select: ITEM_SELECT });
    if (!item) throw ITEM_NOT_FOUND();
    return item;
  }

  async function nameTaken(messId: string, name: string, exceptId?: string): Promise<void> {
    const other = await prisma.inventoryItem.findFirst({
      where: { messId, name: { equals: name, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true },
    });
    if (other) throw AppError.conflict("INGREDIENT_NAME_TAKEN", "An ingredient with this name already exists (it may be archived)");
  }

  return {
    async list(tenant: TenantContext, archived: "exclude" | "include"): Promise<InventoryItemsResponse> {
      const { businessDate, timeZone } = await readMessToday(prisma, tenant.messId, options);
      const rows = await prisma.inventoryItem.findMany({
        where: { messId: tenant.messId, ...(archived === "exclude" ? { archivedAt: null } : {}) },
        select: ITEM_SELECT,
        orderBy: [{ archivedAt: { sort: "asc", nulls: "first" } }, { name: "asc" }],
      });
      const last = await lastMovements(tenant.messId, rows.map((r) => r.id));
      const items = rows.map((r) => itemView(r, last.get(r.id) ?? null));
      return { businessDate, timeZone, items, lowCount: items.filter((i) => i.low).length };
    },

    async get(tenant: TenantContext, itemId: string): Promise<InventoryItemView> {
      const item = await findItem(tenant.messId, itemId);
      return itemView(item, (await lastMovements(tenant.messId, [item.id])).get(item.id) ?? null);
    },

    async create(tenant: TenantContext, input: CreateInventoryItemRequest, actor: Actor): Promise<InventoryItemView> {
      const low = input.lowStockLevel === null ? null : parseQuantity(input.lowStockLevel)!;
      if (low !== null) checkUnit(input.unit, low, "lowStockLevel");
      await nameTaken(tenant.messId, input.name);
      const item = await prisma.$transaction(async (tx) => {
        const created = await tx.inventoryItem.create({
          data: { messId: tenant.messId, name: input.name, unit: input.unit, lowStockMilli: low === null ? null : BigInt(low), createdBy: actor.userId },
          select: ITEM_SELECT,
        });
        await recordAudit(tx, {
          action: "inventory.item_created",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "inventory_item",
          targetId: created.id,
          metadata: { name: created.name, unit: created.unit, ...(low === null ? {} : { lowStockLevel: formatQuantity(low) }) },
          ipAddress: actor.ipAddress,
        });
        return created;
      });
      return itemView(item, null);
    },

    async update(tenant: TenantContext, itemId: string, input: UpdateInventoryItemRequest, actor: Actor): Promise<InventoryItemView> {
      const item = await findItem(tenant.messId, itemId);
      const low = input.lowStockLevel === undefined ? undefined : input.lowStockLevel === null ? null : parseQuantity(input.lowStockLevel)!;
      if (typeof low === "number") checkUnit(item.unit, low, "lowStockLevel");
      if (input.name !== undefined && input.name.toLowerCase() !== item.name.toLowerCase()) await nameTaken(tenant.messId, input.name, item.id);
      const updated = await prisma.$transaction(async (tx) => {
        // Locked like a stock movement, so the low-stock check sees the balance no concurrent movement is changing.
        const [cur] = await tx.$queryRaw<{ balance_milli: bigint; low_stock_milli: bigint | null; archived_at: Date | null }[]>`
          SELECT balance_milli, low_stock_milli, archived_at FROM inventory_items WHERE mess_id = ${tenant.messId}::uuid AND id = ${item.id}::uuid FOR UPDATE`;
        if (!cur) throw ITEM_NOT_FOUND();
        const data = {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(low !== undefined ? { lowStockMilli: low === null ? null : BigInt(low) } : {}),
          ...(input.archived !== undefined && input.archived !== (cur.archived_at !== null) ? { archivedAt: input.archived ? new Date() : null } : {}),
        };
        if (Object.keys(data).length === 0) return null;
        const row = await tx.inventoryItem.update({ where: { messId_id: { messId: tenant.messId, id: item.id } }, data, select: { ...ITEM_SELECT, updatedAt: true } });
        const changes: Record<string, string | boolean> = {};
        if ("name" in data) changes["name"] = row.name;
        if ("lowStockMilli" in data) changes["lowStockLevel"] = low === null || low === undefined ? "none" : formatQuantity(low);
        if ("archivedAt" in data) changes["archived"] = row.archivedAt !== null;
        await recordAudit(tx, {
          action: "inventory.item_updated",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "inventory_item",
          targetId: row.id,
          metadata: { ingredient: item.name, ...changes },
          ipAddress: actor.ipAddress,
        });
        // Raising the level above the stock, or restoring a low ingredient, is a crossing too.
        const level = (v: bigint | null) => (v === null ? null : Number(v));
        await alertIfNowLow(
          tx,
          tenant.messId,
          row,
          { balance: Number(cur.balance_milli), low: level(cur.low_stock_milli), archived: cur.archived_at !== null },
          { balance: Number(row.balanceMilli), low: level(row.lowStockMilli), archived: row.archivedAt !== null },
          `update:${row.updatedAt.toISOString()}`,
        );
        return row;
      });
      if (!updated) return this.get(tenant, itemId);
      return itemView(updated, (await lastMovements(tenant.messId, [updated.id])).get(updated.id) ?? null);
    },

    async record(tenant: TenantContext, itemId: string, input: RecordStockMovementRequest, actor: Actor): Promise<RecordStockMovementResponse> {
      if (!UUID.test(itemId)) throw ITEM_NOT_FOUND();
      const { businessDate } = await readMessToday(prisma, tenant.messId, options);
      if (input.occurredOn > businessDate) throw new AppError(400, "STOCK_DATE_IN_FUTURE", "A stock movement cannot be dated in the future");
      if (input.occurredOn < addDays(businessDate, -INVENTORY_LIMITS.maxDaysBack)) {
        throw new AppError(400, "STOCK_DATE_TOO_OLD", `Record stock from the last ${INVENTORY_LIMITS.maxDaysBack} days only`);
      }

      const movementId = await prisma.$transaction((tx) => recordStockInTx(tx, tenant, itemId, input, actor));

      const movement = await prisma.stockMovement.findUniqueOrThrow({ where: { id: movementId }, select: MOVEMENT_SELECT });
      return { item: await this.get(tenant, itemId), movement: movementView(movement) };
    },

    async batches(tenant: TenantContext): Promise<InventoryBatchesResponse> {
      const { businessDate } = await readMessToday(prisma, tenant.messId, options);
      const soon = addDays(businessDate, EXPIRY_WARNING_DAYS);
      const rows = await prisma.inventoryBatch.findMany({
        where: { messId: tenant.messId, status: "ACTIVE" },
        orderBy: [{ expiresOn: "asc" }, { id: "asc" }],
        take: 500,
        select: { id: true, itemId: true, quantityMilli: true, expiresOn: true, item: { select: { name: true, unit: true, balanceMilli: true } }, movement: { select: { occurredOn: true } } },
      });
      return {
        businessDate,
        items: rows.map((b) => {
          const expiresOn = b.expiresOn.toISOString().slice(0, 10);
          return {
            id: b.id, itemId: b.itemId, itemName: b.item.name, unit: b.item.unit,
            quantity: formatQuantity(Number(b.quantityMilli)), inStock: formatQuantity(Number(b.item.balanceMilli)),
            receivedOn: b.movement.occurredOn.toISOString().slice(0, 10), expiresOn,
            state: expiresOn < businessDate ? "EXPIRED" as const : expiresOn <= soon ? "EXPIRING" as const : "LATER" as const,
          };
        }),
      };
    },

    /** Clears a batch: USED changes no stock; DISCARDED records the thrown-away quantity as wastage, together. */
    async clearBatch(tenant: TenantContext, batchId: string, discard: DiscardBatchRequest | null, actor: Actor): Promise<void> {
      const missing = () => AppError.notFound("Batch not found");
      if (!UUID.test(batchId)) throw missing();
      const { businessDate } = await readMessToday(prisma, tenant.messId, options);
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM inventory_batches WHERE mess_id = ${tenant.messId}::uuid AND id = ${batchId}::uuid FOR UPDATE`;
        const batch = await tx.inventoryBatch.findFirst({ where: { id: batchId, messId: tenant.messId }, select: { itemId: true, status: true, quantityMilli: true, expiresOn: true, item: { select: { name: true } } } });
        if (!batch) throw missing();
        if (batch.status !== "ACTIVE") throw AppError.conflict("BATCH_ALREADY_CLEARED", "This batch is already cleared");
        let discardMovementId: string | null = null;
        if (discard) {
          if (parseQuantity(discard.quantity)! > Number(batch.quantityMilli)) throw AppError.badRequest("That is more than this batch brought in", { field: "quantity" });
          discardMovementId = await recordStockInTx(tx, tenant, batch.itemId, { kind: "WASTAGE", quantity: discard.quantity, occurredOn: businessDate, reason: discard.reason }, actor);
        }
        const status = discard ? "DISCARDED" : "USED";
        await tx.inventoryBatch.update({ where: { id: batchId }, data: { status, discardMovementId, clearedAt: new Date(), clearedBy: actor.userId } });
        await recordAudit(tx, {
          action: "inventory.batch_cleared",
          actorUserId: actor.userId,
          messId: tenant.messId,
          targetType: "inventory_item",
          targetId: batch.itemId,
          metadata: { ingredient: batch.item.name, expiresOn: batch.expiresOn.toISOString().slice(0, 10), status, ...(discard ? { discarded: discard.quantity, reason: discard.reason } : {}) },
          ipAddress: actor.ipAddress,
        });
      });
    },

    async movements(tenant: TenantContext, q: StockMovementsQuery): Promise<StockMovementsResponse> {
      if (q.itemId) await findItem(tenant.messId, q.itemId);
      const cursor = q.before ? decodeCursor(q.before) : null;
      const rows = await prisma.stockMovement.findMany({
        where: {
          messId: tenant.messId,
          ...(q.itemId ? { itemId: q.itemId } : {}),
          ...(q.kind ? { kind: q.kind } : {}),
          ...(cursor ? { OR: [{ createdAt: { lt: cursor.at } }, { createdAt: cursor.at, id: { lt: cursor.id } }] } : {}),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: q.limit + 1,
        select: MOVEMENT_SELECT,
      });
      const page = rows.slice(0, q.limit);
      const last = page.at(-1);
      return { items: page.map(movementView), nextCursor: rows.length > q.limit && last ? encodeCursor(last.createdAt, last.id) : null };
    },
  };
}

export type InventoryService = ReturnType<typeof createInventoryService>;
