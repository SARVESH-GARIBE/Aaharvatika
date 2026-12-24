import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createInventoryItem,
  getInventoryItem,
  listBatches,
  listInventory,
  listStockMovements,
  recordStockMovement,
  updateInventoryItem,
} from "./inventory.api";

const root = (messId: string) => ["mess", messId, "inventory"] as const;
export const inventoryKeys = {
  root,
  list: (messId: string, archived: boolean) => [...root(messId), "items", { archived }] as const,
  item: (messId: string, itemId: string) => [...root(messId), "item", itemId] as const,
  movements: (messId: string, itemId: string | undefined) => [...root(messId), "movements", itemId ?? "all"] as const,
  batches: (messId: string) => [...root(messId), "batches"] as const,
};

export const useInventory = (messId: string, archived: boolean, enabled = true) =>
  useQuery({ queryKey: inventoryKeys.list(messId, archived), queryFn: ({ signal }) => listInventory(messId, archived, signal), enabled });

export const useInventoryItem = (messId: string, itemId: string) =>
  useQuery({ queryKey: inventoryKeys.item(messId, itemId), queryFn: ({ signal }) => getInventoryItem(messId, itemId, signal) });

/** Purchases with an expiry date that are not yet used up or discarded, soonest first. */
export const useBatches = (messId: string) => useQuery({ queryKey: inventoryKeys.batches(messId), queryFn: ({ signal }) => listBatches(messId, signal) });

export const useStockMovements = (messId: string, itemId?: string) =>
  useInfiniteQuery({
    queryKey: inventoryKeys.movements(messId, itemId),
    queryFn: ({ pageParam, signal }) => listStockMovements(messId, { itemId, before: pageParam }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

/** Every write refreshes the whole inventory (balances, low flags and history all change together). */
function useInventoryWrite<V, R>(messId: string, fn: (v: V) => Promise<R>) {
  const client = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => client.invalidateQueries({ queryKey: root(messId) }) });
}

export const useCreateInventoryItem = (messId: string) => useInventoryWrite(messId, (body: Parameters<typeof createInventoryItem>[1]) => createInventoryItem(messId, body));
export const useUpdateInventoryItem = (messId: string, itemId: string) =>
  useInventoryWrite(messId, (body: Parameters<typeof updateInventoryItem>[2]) => updateInventoryItem(messId, itemId, body));
export const useRecordStock = (messId: string) =>
  useInventoryWrite(messId, ({ itemId, body }: { itemId: string; body: Parameters<typeof recordStockMovement>[2] }) => recordStockMovement(messId, itemId, body));
