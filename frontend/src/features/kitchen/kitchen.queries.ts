import { useQuery } from "@tanstack/react-query";
import { getKitchenMenus } from "./kitchen.api";

/** Never under ["mess", …]: the kitchen has no mess id. Cleared on sign-out and on 401 like everything else. */
export const kitchenKeys = {
  menus: ["kitchen", "published-menus"] as const,
};

/** A minute between refreshes, so a newly published or now-final menu appears without reloading. */
export const KITCHEN_REFRESH_MS = 60_000;

export function useKitchenMenus() {
  return useQuery({
    queryKey: kitchenKeys.menus,
    queryFn: ({ signal }) => getKitchenMenus(signal),
    refetchInterval: KITCHEN_REFRESH_MS,
  });
}
