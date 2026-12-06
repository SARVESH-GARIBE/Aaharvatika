import type { MealTypeListResponse, SaveTemplateRequest, TemplateListResponse, TemplateResponse } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const mess = (messId: string) => `/messes/${encodeURIComponent(messId)}`;
const base = (messId: string) => `${mess(messId)}/menu-templates`;
const one = (messId: string, templateId: string) => `${base(messId)}/${encodeURIComponent(templateId)}`;
const withSignal = (signal?: AbortSignal) => (signal ? { signal } : {});

export interface CreateTemplateBody {
  name: string;
  description: string | null;
  copyFromTemplateId?: string;
}

export const listTemplates = (messId: string, includeArchived: boolean, signal?: AbortSignal) =>
  api<TemplateListResponse>(base(messId), { query: { includeArchived }, ...withSignal(signal) });

export const getTemplate = (messId: string, templateId: string, signal?: AbortSignal) =>
  api<TemplateResponse>(one(messId, templateId), withSignal(signal));

export const createTemplate = (messId: string, body: CreateTemplateBody) =>
  api<TemplateResponse>(base(messId), { method: "POST", body });

export const saveTemplate = (messId: string, templateId: string, body: SaveTemplateRequest) =>
  api<TemplateResponse>(one(messId, templateId), { method: "PUT", body });

export const archiveTemplate = (messId: string, templateId: string) =>
  api<TemplateResponse>(`${one(messId, templateId)}/archive`, { method: "POST", body: {} });

export const restoreTemplate = (messId: string, templateId: string) =>
  api<TemplateResponse>(`${one(messId, templateId)}/restore`, { method: "POST", body: {} });

/** The grid's columns: the mess's ACTIVE meal types, in display order. */
export const listActiveMealTypes = (messId: string, signal?: AbortSignal) =>
  api<MealTypeListResponse>(`${mess(messId)}/meal-types`, { query: { includeArchived: false }, ...withSignal(signal) });
