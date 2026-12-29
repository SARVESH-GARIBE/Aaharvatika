import type { MealCollectionListResponse, VoidCollectionRequest } from "@aaharvatika/shared";
import { api } from "../api/client";

const mess = (messId: string) => `/messes/${encodeURIComponent(messId)}`;
export const listCollections = (messId: string, date: string, signal?: AbortSignal) => api<MealCollectionListResponse>(`${mess(messId)}/meal-collections`, { query: { date }, ...(signal ? { signal } : {}) });
export const voidCollection = (messId: string, id: string, body: VoidCollectionRequest) => api<unknown>(`${mess(messId)}/meal-collections/${encodeURIComponent(id)}/void`, { method: "POST", body });
