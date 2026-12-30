import type { KitchenQrSettings, KitchenQrShareResponse, KitchenQrView } from "@aaharvatika/shared";
import { api } from "../api/client";

const base = (messId: string) => `/messes/${encodeURIComponent(messId)}/kitchen-qr`;

export const getOwnerQr = (messId: string, signal?: AbortSignal) => api<KitchenQrView>(base(messId), signal ? { signal } : {});
export const makeOwnerQr = (messId: string) => api<KitchenQrView>(base(messId), { method: "POST", body: {} });
export const revokeOwnerQr = (messId: string) => api<KitchenQrView>(base(messId), { method: "DELETE" });
export const shareOwnerQr = (messId: string) => api<KitchenQrShareResponse>(`${base(messId)}/share`, { method: "POST", body: {} });
export const setOwnerQrSettings = (messId: string, body: KitchenQrSettings) => api<KitchenQrView>(`${base(messId)}/settings`, { method: "PUT", body });
