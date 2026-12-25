import type { MenuDayResponse, PreviewResponse, PublishResponse, SetOverrideRequest, WithdrawResponse } from "@aaharvatika/shared";
import { api } from "../api/client";

const mess = (id: string) => `/messes/${encodeURIComponent(id)}`;
export const getMenuDay = (messId: string, date: string, signal?: AbortSignal) => api<MenuDayResponse>(`${mess(messId)}/menu-days/${date}`, signal ? { signal } : {});
export const setOverride = (messId: string, date: string, mealTypeId: string, body: SetOverrideRequest) => api<unknown>(`${mess(messId)}/menu-days/${date}/overrides/${encodeURIComponent(mealTypeId)}`, { method: "PUT", body });
export const clearOverride = (messId: string, date: string, mealTypeId: string) => api<unknown>(`${mess(messId)}/menu-days/${date}/overrides/${encodeURIComponent(mealTypeId)}`, { method: "DELETE" });
export const previewDay = (messId: string, date: string, templateId: string | null) => api<PreviewResponse>(`${mess(messId)}/menu-publications/preview`, { method: "POST", body: { from: date, to: date, templateId, closedDays: "skip" } });
export const publishDay = (messId: string, date: string, templateId: string | null, digest: string) => api<PublishResponse>(`${mess(messId)}/menu-publications`, { method: "POST", body: { from: date, to: date, templateId, closedDays: "skip", digest } });
export const withdrawDay = (messId: string, date: string) => api<WithdrawResponse>(`${mess(messId)}/menu-publications/withdraw`, { method: "POST", body: { from: date, to: date } });
