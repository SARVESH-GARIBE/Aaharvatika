import type {
  CreateInventoryItemRequest,
  DiscardBatchRequest,
  InventoryBatchesResponse,
  InventoryItemsResponse,
  InventoryItemView,
  RecordStockMovementRequest,
  RecordStockMovementResponse,
  StockMovementsResponse,
} from "@aaharvatika/shared";
import { api } from "../api/client";

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/inventory`;
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});

export const listItems = (messId: string, signal?: AbortSignal) => api<InventoryItemsResponse>(`${base(messId)}/items`, sig(signal));
export const listBatches = (messId: string, signal?: AbortSignal) => api<InventoryBatchesResponse>(`${base(messId)}/batches`, sig(signal));
export const listMovements = (messId: string, itemId: string, signal?: AbortSignal) =>
  api<StockMovementsResponse>(`${base(messId)}/movements`, { query: { itemId, limit: 30 }, ...sig(signal) });
export const createItem = (messId: string, body: CreateInventoryItemRequest) => api<InventoryItemView>(`${base(messId)}/items`, { method: "POST", body });
export const recordMovement = (messId: string, itemId: string, body: RecordStockMovementRequest) =>
  api<RecordStockMovementResponse>(`${base(messId)}/items/${encodeURIComponent(itemId)}/movements`, { method: "POST", body });
export const markBatchUsed = (messId: string, batchId: string) => api<void>(`${base(messId)}/batches/${encodeURIComponent(batchId)}/used`, { method: "POST", body: {} });
export const discardBatch = (messId: string, batchId: string, body: DiscardBatchRequest) =>
  api<void>(`${base(messId)}/batches/${encodeURIComponent(batchId)}/discard`, { method: "POST", body });
