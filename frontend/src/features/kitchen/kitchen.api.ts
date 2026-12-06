import type { PublishedMenusResponse } from "@aaharvatika/shared";
import { api } from "../../lib/api-client";

/**
 * The Kitchen Staff Interface talks ONLY to /kitchen/... routes. No mess id is ever sent: the server takes
 * the mess from the signed-in account's kitchen membership.
 */
export const getKitchenMenus = (signal?: AbortSignal) => api<PublishedMenusResponse>("/kitchen/published-menus", signal ? { signal } : {});
