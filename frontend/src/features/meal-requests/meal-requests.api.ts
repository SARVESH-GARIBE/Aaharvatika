import type { CreateMealAlternativeRequest, DecideMealRequestRequest, KitchenMealRequestListResponse, MealRequestListResponse } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const m = (messId: string) => `/messes/${encodeURIComponent(messId)}`;

export const listMealRequests = (messId: string, signal?: AbortSignal) => api<MealRequestListResponse>(`${m(messId)}/meal-requests`, signal ? { signal } : {});
export const decideMealRequest = (messId: string, id: string, body: DecideMealRequestRequest) =>
  api<MealRequestListResponse>(`${m(messId)}/meal-requests/${encodeURIComponent(id)}/decision`, { method: "POST", body });
export const addMealAlternative = (messId: string, body: CreateMealAlternativeRequest) => api<{ id: string }>(`${m(messId)}/meal-alternatives`, { method: "POST", body });
export const retireMealAlternative = (messId: string, id: string) => api<void>(`${m(messId)}/meal-alternatives/${encodeURIComponent(id)}`, { method: "DELETE" });
export const listKitchenMealRequests = (signal?: AbortSignal) => api<KitchenMealRequestListResponse>("/kitchen/meal-requests", signal ? { signal } : {});
