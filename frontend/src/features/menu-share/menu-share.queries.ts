import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../../lib/api-client";
import * as shareApi from "./menu-share.api";

const shareKey = (messId: string) => ["mess", messId, "menu-share"] as const;

export const useMenuShare = (messId: string) => useQuery({ queryKey: shareKey(messId), queryFn: ({ signal }) => shareApi.getMenuShare(messId, signal) });

export function useMenuShareActions(messId: string) {
  const client = useQueryClient();
  const onSuccess = (data: Awaited<ReturnType<typeof shareApi.getMenuShare>>) => client.setQueryData(shareKey(messId), data);
  return {
    rotate: useMutation({ mutationFn: () => shareApi.rotateMenuShare(messId), onSuccess }),
    disable: useMutation({ mutationFn: () => shareApi.disableMenuShare(messId), onSuccess }),
  };
}

/** Published menus refresh every 5 minutes: a withdrawal or closure shows without a reload. */
export const usePublicMenu = (token: string, from: string | null) =>
  useQuery({
    queryKey: ["public-menu", token, from],
    queryFn: ({ signal }) => shareApi.getPublicMenu(token, from, signal),
    placeholderData: keepPreviousData,
    refetchInterval: 5 * 60_000,
    retry: (count, error) => count < 2 && !(error instanceof ApiError && error.status === 404),
  });
