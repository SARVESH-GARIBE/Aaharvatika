import type { ReportShortageRequest, ShortageListResponse, ShortageRecipientsResponse, ShortageView } from "@aaharvatika/shared";
import { api } from "../api/client";

const mess = (id: string) => `/messes/${encodeURIComponent(id)}/shortages`;
export const kitchenShortages = (signal?: AbortSignal) => api<ShortageListResponse>("/kitchen/shortages", signal ? { signal } : {});
export const reportShortage = (body: ReportShortageRequest) => api<ShortageView>("/kitchen/shortages", { method: "POST", body });
export const ownerShortages = (messId: string, signal?: AbortSignal) => api<ShortageListResponse>(mess(messId), signal ? { signal } : {});
export const shortageRecipients = (messId: string, id: string, signal?: AbortSignal) => api<ShortageRecipientsResponse>(`${mess(messId)}/${encodeURIComponent(id)}/recipients`, signal ? { signal } : {});
export const decideShortage = (messId: string, id: string, action: "authorize" | "dismiss") => api<ShortageView>(`${mess(messId)}/${encodeURIComponent(id)}/${action}`, { method: "POST", body: {} });
