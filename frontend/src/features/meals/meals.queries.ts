import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { collectMeal, getKitchenCollectionSummary, getMealCollection, listMealCollections, voidMealCollection } from "./meals.api";

/** Kitchen keys are never under ["mess", …] (the kitchen has no mess id); messwala keys always are. */
export const mealKeys = {
  kitchenSummary: ["kitchen", "collections", "summary"] as const,
  all: (messId: string) => ["mess", messId, "meal-collections"] as const,
  list: (messId: string, date: string, mealTypeId: string | undefined) => ["mess", messId, "meal-collections", "list", { date, mealTypeId: mealTypeId ?? null }] as const,
  detail: (messId: string, collectionId: string) => ["mess", messId, "meal-collections", "detail", collectionId] as const,
};

/** Counts move as other counters scan too, so the summary refreshes on its own. */
export const KITCHEN_SUMMARY_REFRESH_MS = 30_000;

export function useKitchenCollectionSummary() {
  return useQuery({
    queryKey: mealKeys.kitchenSummary,
    queryFn: ({ signal }) => getKitchenCollectionSummary(signal),
    refetchInterval: KITCHEN_SUMMARY_REFRESH_MS,
  });
}

/** One scan. A recorded collection refreshes the counts at once. */
export function useCollectMeal() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (token: string) => collectMeal(token),
    onSuccess: () => void client.invalidateQueries({ queryKey: mealKeys.kitchenSummary }),
  });
}

export function useMealCollections(messId: string, date: string, mealTypeId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: mealKeys.list(messId, date, mealTypeId),
    queryFn: ({ signal }) => listMealCollections(messId, { date, mealTypeId }, signal),
    // Same mess only: every key starts with this mess id, and the layout drops a mess's cache on leaving it.
    placeholderData: keepPreviousData,
    enabled,
  });
}

export function useMealCollection(messId: string, collectionId: string) {
  return useQuery({ queryKey: mealKeys.detail(messId, collectionId), queryFn: ({ signal }) => getMealCollection(messId, collectionId, signal) });
}

/** Appends a void (the collection itself never changes) and refreshes the history and the detail. */
export function useVoidCollection(messId: string, collectionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (reason: string) => voidMealCollection(messId, collectionId, reason),
    onSuccess: (view) => {
      client.setQueryData(mealKeys.detail(messId, collectionId), view);
      void client.invalidateQueries({ queryKey: mealKeys.all(messId) });
    },
  });
}
