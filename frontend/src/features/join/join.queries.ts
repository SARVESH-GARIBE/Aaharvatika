import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../../lib/api-client";
import * as joinApi from "./join.api";

const linkKey = (messId: string) => ["mess", messId, "join-link"] as const;
const requestsKey = (messId: string) => ["mess", messId, "join-requests"] as const;

export const useJoinLink = (messId: string) => useQuery({ queryKey: linkKey(messId), queryFn: ({ signal }) => joinApi.getJoinLink(messId, signal) });

export function useJoinLinkActions(messId: string) {
  const client = useQueryClient();
  const onSuccess = (data: Awaited<ReturnType<typeof joinApi.getJoinLink>>) => client.setQueryData(linkKey(messId), data);
  return {
    rotate: useMutation({ mutationFn: () => joinApi.rotateJoinLink(messId), onSuccess }),
    disable: useMutation({ mutationFn: () => joinApi.disableJoinLink(messId), onSuccess }),
  };
}

/** Refreshes every 30 seconds: students send their WhatsApp message while this page is open. */
export const useJoinRequests = (messId: string) =>
  useQuery({ queryKey: requestsKey(messId), queryFn: ({ signal }) => joinApi.listJoinRequests(messId, signal), refetchInterval: 30_000 });

export function useJoinRequestActions(messId: string) {
  const client = useQueryClient();
  // Also after a failure: the request may already have been decided or have expired.
  const onSettled = () => client.invalidateQueries({ queryKey: ["mess", messId] });
  return {
    approve: useMutation({ mutationFn: (id: string) => joinApi.approveJoinRequest(messId, id), onSettled }),
    reject: useMutation({ mutationFn: (id: string) => joinApi.rejectJoinRequest(messId, id), onSettled }),
  };
}

export const useJoinInfo = (token: string) =>
  useQuery({
    queryKey: ["join-info", token],
    queryFn: ({ signal }) => joinApi.getJoinInfo(token, signal),
    retry: (count, error) => count < 2 && !(error instanceof ApiError && error.status === 404),
  });

export const useSubmitJoinRequest = (token: string) => useMutation({ mutationFn: (body: { name: string; phone: string }) => joinApi.submitJoinRequest(token, body) });
