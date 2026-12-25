import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createItem, discardBatch, listBatches, listItems, listMovements, markBatchUsed, recordMovement } from "./inventory.api";

export const inventoryKeys = {
  all: (messId: string) => ["mess", messId, "inventory"] as const,
  items: (messId: string) => ["mess", messId, "inventory", "items"] as const,
  batches: (messId: string) => ["mess", messId, "inventory", "batches"] as const,
  movements: (messId: string, itemId: string) => ["mess", messId, "inventory", "movements", itemId] as const,
};

export const useItems = (messId: string) => useQuery({ queryKey: inventoryKeys.items(messId), queryFn: ({ signal }) => listItems(messId, signal) });
export const useBatches = (messId: string) => useQuery({ queryKey: inventoryKeys.batches(messId), queryFn: ({ signal }) => listBatches(messId, signal) });
export const useMovements = (messId: string, itemId: string) =>
  useQuery({ queryKey: inventoryKeys.movements(messId, itemId), queryFn: ({ signal }) => listMovements(messId, itemId, signal) });

/** Any stock change makes balances, expiry states and history stale together, so they are all refetched. */
export function useInventoryMutation<V, R>(messId: string, fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: inventoryKeys.all(messId) }) });
}

export const useCreateItem = (messId: string) => useInventoryMutation(messId, (body: Parameters<typeof createItem>[1]) => createItem(messId, body));
export const useRecordMovement = (messId: string, itemId: string) => useInventoryMutation(messId, (body: Parameters<typeof recordMovement>[2]) => recordMovement(messId, itemId, body));
export const useMarkUsed = (messId: string) => useInventoryMutation(messId, (batchId: string) => markBatchUsed(messId, batchId));
export const useDiscard = (messId: string) => useInventoryMutation(messId, (v: { batchId: string; body: Parameters<typeof discardBatch>[2] }) => discardBatch(messId, v.batchId, v.body));
