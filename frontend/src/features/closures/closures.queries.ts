import type { CreateClosureRequest, CreateWeeklyOffRequest } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as closuresApi from "./closures.api";

export const closureKeys = {
  list: (messId: string) => ["mess", messId, "closures"] as const,
};

export const useClosures = (messId: string, enabled = true) => useQuery({ queryKey: closureKeys.list(messId), queryFn: ({ signal }) => closuresApi.listClosures(messId, signal), enabled });

/**
 * A closure changes what is published, served and billed: refresh every cached read of this mess (menus, published
 * menus, collections, billing) rather than guess which ones it touched.
 */
export function useClosureActions(messId: string) {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: ["mess", messId] });
  return {
    create: useMutation({ mutationFn: (body: CreateClosureRequest) => closuresApi.createClosure(messId, body), onSuccess: refresh }),
    lift: useMutation({ mutationFn: (v: { id: string; reason: string }) => closuresApi.liftClosure(messId, v.id, v.reason), onSuccess: refresh }),
    createWeeklyOff: useMutation({ mutationFn: (body: CreateWeeklyOffRequest) => closuresApi.createWeeklyOff(messId, body), onSuccess: refresh }),
    endWeeklyOff: useMutation({ mutationFn: (v: { id: string; effectiveUntil: string }) => closuresApi.endWeeklyOff(messId, v.id, v.effectiveUntil), onSuccess: refresh }),
  };
}
