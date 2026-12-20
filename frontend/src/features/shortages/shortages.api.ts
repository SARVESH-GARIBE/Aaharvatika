import type { ReportShortageRequest, ShortageRecipientsResponse, ShortageListResponse, ShortageView } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const sig = (signal?: AbortSignal) => (signal ? { signal } : {});

// ── Kitchen: /kitchen/… only (the server takes the mess from the kitchen membership; no notice counts, no students). ──
export const reportShortage = (body: ReportShortageRequest) => api<ShortageView>("/kitchen/shortages", { method: "POST", body });
export const listKitchenShortages = (signal?: AbortSignal) => api<ShortageListResponse>("/kitchen/shortages", sig(signal));

// ── Messwala: /messes/:messId/shortages (shortages:authorize). ──
const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/shortages`;
export const listShortages = (messId: string, date: string | undefined, signal?: AbortSignal) => api<ShortageListResponse>(base(messId), { query: { date }, ...sig(signal) });
export const authorizeShortage = (messId: string, id: string) => api<ShortageView>(`${base(messId)}/${encodeURIComponent(id)}/authorize`, { method: "POST", body: {} });
export const dismissShortage = (messId: string, id: string) => api<ShortageView>(`${base(messId)}/${encodeURIComponent(id)}/dismiss`, { method: "POST", body: {} });
export const listShortageRecipients = (messId: string, id: string, signal?: AbortSignal) => api<ShortageRecipientsResponse>(`${base(messId)}/${encodeURIComponent(id)}/recipients`, sig(signal));
