import { z } from "zod";
import { isRealCalendarDate } from "../menu/menu.contract.js";

/**
 * Inventory (messwala only; kitchen staff have no access, so purchase costs never reach them). Ingredients are
 * counted in one fixed unit; stock changes only through append-only movements, each keeping the balance after it.
 * Quantities travel as decimal STRINGS ("2.5") with at most 3 decimals and are stored as thousandths (no rounding).
 * Nothing is deducted automatically: every movement is recorded by a person.
 */

export const STOCK_UNITS = ["KG", "GRAM", "LITRE", "MILLILITRE", "PIECE", "PACKET"] as const;
export type StockUnit = (typeof STOCK_UNITS)[number];
/** Counted units take whole numbers only. */
export const WHOLE_UNITS: readonly StockUnit[] = ["PIECE", "PACKET"];
export const STOCK_UNIT_LABELS: Record<StockUnit, string> = { KG: "kg", GRAM: "g", LITRE: "litre", MILLILITRE: "ml", PIECE: "pieces", PACKET: "packets" };

export const STOCK_MOVEMENT_KINDS = ["PURCHASE", "STOCK_IN", "USAGE", "WASTAGE", "ADJUSTMENT"] as const;
export type StockMovementKind = (typeof STOCK_MOVEMENT_KINDS)[number];

export const INVENTORY_LIMITS = {
  /** Largest single quantity or balance, in units. */
  maxQuantity: 1_000_000,
  /** How far back a movement may be dated. */
  maxDaysBack: 31,
  pageSize: 30,
  maxPageSize: 100,
} as const;

/** "2.5" → 2500 thousandths; null when it is not a plain non-negative decimal with at most 3 decimals. */
export function parseQuantity(text: string): number | null {
  const m = /^(\d{1,7})(?:\.(\d{1,3}))?$/.exec(text.trim());
  if (!m) return null;
  return Number(m[1]) * 1000 + Number((m[2] ?? "").padEnd(3, "0"));
}

/** 2500 → "2.5"; −1250 → "-1.25". */
export function formatQuantity(milli: number): string {
  const sign = milli < 0 ? "-" : "";
  const abs = Math.abs(milli);
  const frac = String(abs % 1000).padStart(3, "0").replace(/0+$/, "");
  return `${sign}${Math.trunc(abs / 1000)}${frac ? `.${frac}` : ""}`;
}

const quantityText = z
  .string()
  .trim()
  .refine((v) => parseQuantity(v) !== null, "Enter a number with at most 3 decimals")
  .refine((v) => (parseQuantity(v) ?? 0) <= INVENTORY_LIMITS.maxQuantity * 1000, `At most ${INVENTORY_LIMITS.maxQuantity.toLocaleString("en-IN")}`);
const positiveQuantity = quantityText.refine((v) => (parseQuantity(v) ?? 0) > 0, "Enter more than 0");
const dateString = z.string().refine(isRealCalendarDate, "Enter a real date as YYYY-MM-DD");
const reason = z.string().trim().min(3, "Give a reason (at least 3 characters)").max(300, "At most 300 characters");
const name = z.string().trim().min(1, "Enter a name").max(80, "At most 80 characters");

export const createInventoryItemSchema = z.object({
  name,
  unit: z.enum(STOCK_UNITS),
  /** Optional: at or below this the ingredient shows as low. */
  lowStockLevel: quantityText.nullable().default(null),
});
export type CreateInventoryItemRequest = z.output<typeof createInventoryItemSchema>;

export const updateInventoryItemSchema = z
  .object({ name: name.optional(), lowStockLevel: quantityText.nullable().optional(), archived: z.boolean().optional() })
  .refine((v) => v.name !== undefined || v.lowStockLevel !== undefined || v.archived !== undefined, { message: "Nothing to change" });
export type UpdateInventoryItemRequest = z.output<typeof updateInventoryItemSchema>;

const occurredOn = { occurredOn: dateString };
/** Stock coming in may carry the batch's expiry date (tracked separately; balances do not depend on it). */
const expiresOn = { expiresOn: dateString.nullable().optional() };
export const recordStockMovementSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("PURCHASE"),
    quantity: positiveQuantity,
    ...occurredOn,
    ...expiresOn,
    costPaise: z.number().int().min(0).max(100_000_000_000).nullable().default(null),
    supplier: z.string().trim().max(120).transform((v) => v || null).nullable().default(null),
    reason: z.string().trim().max(300).transform((v) => v || null).nullable().default(null),
  }),
  z.object({ kind: z.literal("STOCK_IN"), quantity: positiveQuantity, ...occurredOn, ...expiresOn, reason: z.string().trim().max(300).transform((v) => v || null).nullable().default(null) }),
  z.object({ kind: z.literal("USAGE"), quantity: positiveQuantity, ...occurredOn, reason: z.string().trim().max(300).transform((v) => v || null).nullable().default(null) }),
  z.object({ kind: z.literal("WASTAGE"), quantity: positiveQuantity, ...occurredOn, reason }),
  /** A physical count: the balance becomes `countedQuantity` (the difference is recorded). */
  z.object({ kind: z.literal("ADJUSTMENT"), countedQuantity: quantityText, ...occurredOn, reason }),
]);
export type RecordStockMovementRequest = z.output<typeof recordStockMovementSchema>;

export const inventoryItemsQuerySchema = z.object({ archived: z.enum(["exclude", "include"]).default("exclude") });

export const stockMovementsQuerySchema = z.object({
  itemId: z.uuid({ message: "Invalid ingredient id" }).optional(),
  kind: z.enum(STOCK_MOVEMENT_KINDS).optional(),
  /** Opaque cursor from `nextCursor`. */
  before: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(INVENTORY_LIMITS.maxPageSize).default(INVENTORY_LIMITS.pageSize),
});
export type StockMovementsQuery = z.output<typeof stockMovementsQuerySchema>;

export const inventoryItemParamsSchema = z.object({ itemId: z.uuid() });

export interface InventoryItemView {
  id: string;
  name: string;
  unit: StockUnit;
  /** Decimal strings in the item's unit. */
  balance: string;
  lowStockLevel: string | null;
  /** lowStockLevel is set and balance ≤ lowStockLevel. */
  low: boolean;
  archived: boolean;
  lastMovementAt: string | null;
}

export interface InventoryItemsResponse {
  businessDate: string;
  timeZone: string;
  items: InventoryItemView[];
  lowCount: number;
}

export interface StockMovementView {
  id: string;
  itemId: string;
  itemName: string;
  unit: StockUnit;
  kind: StockMovementKind;
  /** Signed: "+5", "-1.25". */
  quantity: string;
  balanceAfter: string;
  occurredOn: string;
  costPaise: number | null;
  supplier: string | null;
  reason: string | null;
  recordedBy: string | null;
  createdAt: string;
}

export interface StockMovementsResponse {
  items: StockMovementView[];
  nextCursor: string | null;
}

export interface RecordStockMovementResponse {
  item: InventoryItemView;
  movement: StockMovementView;
}

/** A batch within this many days of its expiry date is "expiring soon". */
export const EXPIRY_WARNING_DAYS = 7;
export const discardBatchSchema = z.object({ quantity: positiveQuantity, reason });
export type DiscardBatchRequest = z.output<typeof discardBatchSchema>;

export interface InventoryBatchView {
  id: string;
  itemId: string;
  itemName: string;
  unit: StockUnit;
  /** What that purchase brought in (not what is left: stock is not tracked per batch). */
  quantity: string;
  /** The ingredient's total stock now. */
  inStock: string;
  receivedOn: string;
  expiresOn: string;
  state: "EXPIRED" | "EXPIRING" | "LATER";
}
export interface InventoryBatchesResponse {
  businessDate: string;
  /** Batches not yet marked used or discarded, soonest expiry first. */
  items: InventoryBatchView[];
}
