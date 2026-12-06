import type { CollectResponse, KitchenCollectionSummary, MealCollectionListResponse, MealCollectionView } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const withSignal = (signal?: AbortSignal) => (signal ? { signal } : {});

// ── Kitchen: /kitchen/… only. No mess id is ever sent; the server takes it from the kitchen membership. ──

/** Records one collection from the scanned pass token. The server decides everything (D5, D6, D11). */
export const collectMeal = (token: string) => api<CollectResponse>("/kitchen/collections", { method: "POST", body: { token } });

/** Active collection COUNTS per published meal of the mess's today (the kitchen never sees who collected). */
export const getKitchenCollectionSummary = (signal?: AbortSignal) =>
  api<KitchenCollectionSummary>("/kitchen/collections/summary", withSignal(signal));

// ── Messwala: /messes/:messId/meal-collections (meals:view, meals:void). ──

const collections = (messId: string) => `/messes/${encodeURIComponent(messId)}/meal-collections`;

export const listMealCollections = (messId: string, query: { date: string; mealTypeId?: string | undefined }, signal?: AbortSignal) =>
  api<MealCollectionListResponse>(collections(messId), { query: { date: query.date, mealTypeId: query.mealTypeId }, ...withSignal(signal) });

export const getMealCollection = (messId: string, collectionId: string, signal?: AbortSignal) =>
  api<MealCollectionView>(`${collections(messId)}/${encodeURIComponent(collectionId)}`, withSignal(signal));

export const voidMealCollection = (messId: string, collectionId: string, reason: string) =>
  api<MealCollectionView>(`${collections(messId)}/${encodeURIComponent(collectionId)}/void`, { method: "POST", body: { reason } });
