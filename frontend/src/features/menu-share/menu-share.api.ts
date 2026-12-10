import type { MenuShareResponse, PublicMenuResponse } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

const path = (messId: string) => `/messes/${encodeURIComponent(messId)}/menu-share`;

export const getMenuShare = (messId: string, signal?: AbortSignal) => api<MenuShareResponse>(path(messId), signal ? { signal } : {});
/** Turns the link on, or replaces it (the old link stops working). */
export const rotateMenuShare = (messId: string) => api<MenuShareResponse>(path(messId), { method: "POST", body: {} });
export const disableMenuShare = (messId: string) => api<MenuShareResponse>(path(messId), { method: "DELETE" });

/** The public student read: no session needed. */
export const getPublicMenu = (token: string, from: string | null, signal?: AbortSignal) =>
  api<PublicMenuResponse>(`/public/menus/${encodeURIComponent(token)}`, { ...(from ? { query: { from } } : {}), ...(signal ? { signal } : {}) });

/** The link students open: this site's own origin, so it works on any deployment. */
export const studentMenuUrl = (token: string) => `${window.location.origin}/menu/${token}`;
