import type { CookingView, SetCookingStatusRequest, TodayResponse } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const sig = (signal?: AbortSignal) => (signal ? { signal } : {});

/** Messwala: the mess's Today (meals, counts, preparation, needs attention). */
export const getMessToday = (messId: string, signal?: AbortSignal) => api<TodayResponse>(`/messes/${encodeURIComponent(messId)}/today`, sig(signal));

/** Kitchen: the same read, for the caller's own kitchen (no mess id is ever sent), without billing items. */
export const getKitchenToday = (signal?: AbortSignal) => api<TodayResponse>("/kitchen/today", sig(signal));

/** Kitchen: set one of today's meals to Not started / Cooking / Ready (one step at a time). */
export const setCookingStatus = (body: SetCookingStatusRequest) =>
  api<CookingView & { mealTypeId: string; date: string; changed: boolean }>("/kitchen/cooking", { method: "POST", body });
