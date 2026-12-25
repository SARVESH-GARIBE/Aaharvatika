import type { MealTypeListResponse, MealTypeResponse, MenuSettingsResponse, SaveTemplateRequest, ServiceWindowRequest, TemplateListResponse, TemplateResponse } from "@aaharvatika/shared";
import { api } from "../api/client";

export interface CreateTemplateRequest {
  name: string;
  description?: string | null;
  copyFromTemplateId?: string;
}

const mess = (id: string) => `/messes/${encodeURIComponent(id)}`;
const sig = (signal?: AbortSignal) => (signal ? { signal } : {});
const enc = encodeURIComponent;

export const listMealTypes = (m: string, signal?: AbortSignal) => api<MealTypeListResponse>(`${mess(m)}/meal-types`, { query: { includeArchived: "true" }, ...sig(signal) });
export const createMealType = (m: string, name: string) => api<MealTypeResponse>(`${mess(m)}/meal-types`, { method: "POST", body: { name } });
export const renameMealType = (m: string, id: string, name: string) => api<MealTypeResponse>(`${mess(m)}/meal-types/${enc(id)}`, { method: "PATCH", body: { name } });
export const archiveMealType = (m: string, id: string) => api<MealTypeResponse>(`${mess(m)}/meal-types/${enc(id)}/archive`, { method: "POST", body: {} });
export const restoreMealType = (m: string, id: string) => api<MealTypeResponse>(`${mess(m)}/meal-types/${enc(id)}/restore`, { method: "POST", body: {} });
export const reorderMealTypes = (m: string, ids: string[]) => api<MealTypeListResponse>(`${mess(m)}/meal-types/order`, { method: "PUT", body: { ids } });
export const setServiceWindow = (m: string, id: string, body: ServiceWindowRequest) => api<unknown>(`${mess(m)}/meal-types/${enc(id)}/service-window`, { method: "PUT", body });

export const listTemplates = (m: string, signal?: AbortSignal) => api<TemplateListResponse>(`${mess(m)}/menu-templates`, { query: { includeArchived: "true" }, ...sig(signal) });
export const getTemplate = (m: string, id: string, signal?: AbortSignal) => api<TemplateResponse>(`${mess(m)}/menu-templates/${enc(id)}`, sig(signal));
export const createTemplate = (m: string, body: CreateTemplateRequest) => api<TemplateResponse>(`${mess(m)}/menu-templates`, { method: "POST", body });
export const saveTemplate = (m: string, id: string, body: SaveTemplateRequest) => api<TemplateResponse>(`${mess(m)}/menu-templates/${enc(id)}`, { method: "PUT", body });
export const archiveTemplate = (m: string, id: string) => api<unknown>(`${mess(m)}/menu-templates/${enc(id)}/archive`, { method: "POST", body: {} });
export const restoreTemplate = (m: string, id: string) => api<unknown>(`${mess(m)}/menu-templates/${enc(id)}/restore`, { method: "POST", body: {} });
export const setDefaultTemplate = (m: string, defaultTemplateId: string | null) => api<MenuSettingsResponse>(`${mess(m)}/menu-settings`, { method: "PUT", body: { defaultTemplateId } });
