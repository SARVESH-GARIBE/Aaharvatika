import type {
  DiscardBatchRequest,
  InventoryBatchesResponse,
  CreateInventoryItemRequest,
  InventoryItemsResponse,
  InventoryItemView,
  RecordStockMovementRequest,
  RecordStockMovementResponse,
  StockMovementsResponse,
  UpdateInventoryItemRequest,
} from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/inventory`;
const item = (messId: string, itemId: string) => `${base(messId)}/items/${encodeURIComponent(itemId)}`;
const withSignal = (signal?: AbortSignal) => (signal ? { signal } : {});

export const listInventory = (messId: string, archived: boolean, signal?: AbortSignal) =>
  api<InventoryItemsResponse>(`${base(messId)}/items`, { query: { archived: archived ? "include" : "exclude" }, ...withSignal(signal) });
export const getInventoryItem = (messId: string, itemId: string, signal?: AbortSignal) => api<InventoryItemView>(item(messId, itemId), withSignal(signal));
export const createInventoryItem = (messId: string, body: Partial<CreateInventoryItemRequest>) => api<InventoryItemView>(`${base(messId)}/items`, { method: "POST", body });
export const updateInventoryItem = (messId: string, itemId: string, body: Partial<UpdateInventoryItemRequest>) =>
  api<InventoryItemView>(item(messId, itemId), { method: "PATCH", body });
/** Body as the user filled it in; the server validates (see recordStockMovementSchema). */
export const recordStockMovement = (messId: string, itemId: string, body: Record<string, unknown> & Pick<RecordStockMovementRequest, "kind" | "occurredOn">) =>
  api<RecordStockMovementResponse>(`${item(messId, itemId)}/movements`, { method: "POST", body });
export const listStockMovements = (messId: string, q: { itemId?: string | undefined; before?: string | undefined }, signal?: AbortSignal) =>
  api<StockMovementsResponse>(`${base(messId)}/movements`, { query: { itemId: q.itemId, before: q.before, limit: 30 }, ...withSignal(signal) });

export const listBatches = (messId: string, signal?: AbortSignal) => api<InventoryBatchesResponse>(`${base(messId)}/batches`, withSignal(signal));
export const markBatchUsed = (messId: string, batchId: string) => api<void>(`${base(messId)}/batches/${encodeURIComponent(batchId)}/used`, { method: "POST", body: {} });
export const discardBatch = (messId: string, batchId: string, body: DiscardBatchRequest) => api<void>(`${base(messId)}/batches/${encodeURIComponent(batchId)}/discard`, { method: "POST", body });
