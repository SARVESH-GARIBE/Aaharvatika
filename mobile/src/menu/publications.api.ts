import type {
  MealVersionListResponse,
  MealVersionResponse,
  MenuShareResponse,
  PublicationDetailResponse,
  PublicationListResponse,
  WithdrawResponse,
} from "@aaharvatika/shared";
import { api } from "../api/client";

const mess = (messId: string) => `/messes/${encodeURIComponent(messId)}`;
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});
const versions = (messId: string, date: string, mealTypeId: string) => `${mess(messId)}/published-menus/${encodeURIComponent(date)}/meals/${encodeURIComponent(mealTypeId)}/versions`;

export const getMenuShare = (messId: string, signal?: AbortSignal) => api<MenuShareResponse>(`${mess(messId)}/menu-share`, sig(signal));
export const rotateMenuShare = (messId: string) => api<MenuShareResponse>(`${mess(messId)}/menu-share`, { method: "POST", body: {} });
export const disableMenuShare = (messId: string) => api<MenuShareResponse>(`${mess(messId)}/menu-share`, { method: "DELETE" });

export const withdrawMenus = (messId: string, body: { from: string; to: string; changeNote: string | null }) =>
  api<WithdrawResponse>(`${mess(messId)}/menu-publications/withdraw`, { method: "POST", body });
export const listPublications = (messId: string, offset: number, signal?: AbortSignal) =>
  api<PublicationListResponse>(`${mess(messId)}/menu-publications`, { query: { limit: 20, offset }, ...sig(signal) });
export const getPublication = (messId: string, id: string, signal?: AbortSignal) => api<PublicationDetailResponse>(`${mess(messId)}/menu-publications/${encodeURIComponent(id)}`, sig(signal));

export const listMealVersions = (messId: string, date: string, mealTypeId: string, signal?: AbortSignal) => api<MealVersionListResponse>(versions(messId, date, mealTypeId), sig(signal));
export const getMealVersion = (messId: string, date: string, mealTypeId: string, version: number, signal?: AbortSignal) =>
  api<MealVersionResponse>(`${versions(messId, date, mealTypeId)}/${version}`, sig(signal));
