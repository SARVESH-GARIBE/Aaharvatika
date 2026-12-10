import type { AnalyticsGranularity, AnalyticsResponse } from "@aaharvatika/shared";
import { api, buildUrl } from "../../lib/api-client";

export interface AnalyticsParams {
  from?: string | undefined;
  to?: string | undefined;
  granularity?: AnalyticsGranularity | undefined;
}

const path = (messId: string) => `/messes/${encodeURIComponent(messId)}/analytics`;
const query = (p: AnalyticsParams) => ({ from: p.from, to: p.to, granularity: p.granularity });

export const getAnalytics = (messId: string, p: AnalyticsParams, signal?: AbortSignal) =>
  api<AnalyticsResponse>(path(messId), { query: query(p), ...(signal ? { signal } : {}) });

/** The CSV of the same period: a plain link, so the browser downloads it with the session cookie. */
export const analyticsCsvUrl = (messId: string, p: AnalyticsParams) => buildUrl(`${path(messId)}.csv`, query(p));
