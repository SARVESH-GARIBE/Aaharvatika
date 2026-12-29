import type { CollectResponse, KitchenConfirm, KitchenStudentSearchResponse, KitchenCollectionSummary, OwnAttendanceResponse, PublishedMenusResponse, SetCookingStatusRequest, TodayResponse } from "@aaharvatika/shared";
import { api } from "../api/client";

/** The kitchen routes have no mess id: the server takes the mess from the signed-in user's own kitchen membership. */
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});

export const getKitchenToday = (signal?: AbortSignal) => api<TodayResponse>("/kitchen/today", sig(signal));
export const getKitchenSummary = (signal?: AbortSignal) => api<KitchenCollectionSummary>("/kitchen/collections/summary", sig(signal));
export const searchStudents = (q: string, signal?: AbortSignal) => api<KitchenStudentSearchResponse>("/kitchen/students", { query: { q }, ...sig(signal) });
export const confirmMeal = (body: KitchenConfirm) => api<CollectResponse>("/kitchen/dine-in/collections", { method: "POST", body });
export const setCooking = (body: SetCookingStatusRequest) => api<unknown>("/kitchen/cooking", { method: "POST", body });
export const getKitchenMenus = (signal?: AbortSignal) => api<PublishedMenusResponse>("/kitchen/published-menus", sig(signal));
export const getOwnAttendance = (signal?: AbortSignal) => api<OwnAttendanceResponse>("/kitchen/attendance", sig(signal));
export const checkIn = () => api<unknown>("/kitchen/attendance", { method: "POST", body: {} });
export const checkOut = () => api<unknown>("/kitchen/attendance/checkout", { method: "POST", body: {} });
