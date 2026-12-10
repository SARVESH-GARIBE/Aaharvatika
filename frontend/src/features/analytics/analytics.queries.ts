import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getAnalytics, type AnalyticsParams } from "./analytics.api";

/** Keeps the previous figures on screen while a new period loads (no layout jump). */
export const useAnalytics = (messId: string, p: AnalyticsParams) =>
  useQuery({
    queryKey: ["mess", messId, "analytics", p.from ?? null, p.to ?? null, p.granularity ?? null],
    queryFn: ({ signal }) => getAnalytics(messId, p, signal),
    placeholderData: keepPreviousData,
  });
