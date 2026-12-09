import { useQuery } from "@tanstack/react-query";
import { getKitchenToday, getMessToday } from "./today.api";

/** Counts move while meals are served (scans, skips), so Today refreshes on its own. */
export const TODAY_REFRESH_MS = 60_000;

export const todayKeys = {
  mess: (messId: string) => ["mess", messId, "today"] as const,
  kitchen: ["kitchen", "today"] as const,
};

export const useMessToday = (messId: string) =>
  useQuery({ queryKey: todayKeys.mess(messId), queryFn: ({ signal }) => getMessToday(messId, signal), refetchInterval: TODAY_REFRESH_MS });

export const useKitchenToday = () => useQuery({ queryKey: todayKeys.kitchen, queryFn: ({ signal }) => getKitchenToday(signal), refetchInterval: TODAY_REFRESH_MS });
