import type { TodayResponse } from "@aaharvatika/shared";
import { api } from "../api/client";

/** Messwala: the mess's Today (meals, menus, counts, needs-attention). One read; the server does all the counting. */
export const getMessToday = (messId: string, signal?: AbortSignal) =>
  api<TodayResponse>(`/messes/${encodeURIComponent(messId)}/today`, signal ? { signal } : {});
