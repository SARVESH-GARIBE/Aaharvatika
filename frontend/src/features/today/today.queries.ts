import type { TodayResponse } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getKitchenToday, getMessToday, setCookingStatus } from "./today.api";

/** Counts move while meals are served (scans, skips), so Today refreshes on its own. */
export const TODAY_REFRESH_MS = 60_000;

export const todayKeys = {
  mess: (messId: string) => ["mess", messId, "today"] as const,
  kitchen: ["kitchen", "today"] as const,
};

export const useMessToday = (messId: string, enabled = true) =>
  useQuery({ queryKey: todayKeys.mess(messId), queryFn: ({ signal }) => getMessToday(messId, signal), refetchInterval: TODAY_REFRESH_MS, enabled });

export const useKitchenToday = () => useQuery({ queryKey: todayKeys.kitchen, queryFn: ({ signal }) => getKitchenToday(signal), refetchInterval: TODAY_REFRESH_MS });

/**
 * Kitchen: set a meal's cooking status. The answer is written into the cached Today at once; the screen then re-reads
 * (other kitchen devices and the messwala hear about it through the live stream).
 */
export function useSetCooking() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: setCookingStatus,
    onSuccess: ({ mealTypeId, date, status, updatedAt, updatedByName }) => {
      client.setQueryData<TodayResponse>(todayKeys.kitchen, (data) =>
        data && data.date === date ? { ...data, meals: data.meals.map((m) => (m.mealTypeId === mealTypeId ? { ...m, cooking: { status, updatedAt, updatedByName } } : m)) } : data,
      );
    },
    onSettled: () => client.invalidateQueries({ queryKey: todayKeys.kitchen }),
  });
}
