import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../../lib/api-client";
import { ME_KEY } from "../../lib/query-client";
import * as api from "./staff-invitation.api";

const key = (messId: string) => ["mess", messId, "staff-invitations"] as const;

export const useStaffInvitations = (messId: string) => useQuery({ queryKey: key(messId), queryFn: ({ signal }) => api.listStaffInvitations(messId, signal) });

export function useStaffInvitationActions(messId: string) {
  const client = useQueryClient();
  const onSuccess = () => void client.invalidateQueries({ queryKey: key(messId) });
  return {
    create: useMutation({ mutationFn: (v: { name: string; phone: string; role?: "KITCHEN_STAFF" | "DELIVERY_PARTNER" }) => api.createStaffInvitation(messId, v), onSuccess }),
    revoke: useMutation({ mutationFn: (id: string) => api.revokeStaffInvitation(messId, id), onSuccess }),
  };
}

/** A missing, withdrawn or malformed link (404) is final; anything else may be a passing failure. */
export const useStaffInvitation = (token: string) =>
  useQuery({
    queryKey: ["staff-invitation", token],
    queryFn: ({ signal }) => api.getStaffInvitation(token, signal),
    retry: (count, error) => count < 2 && !(error instanceof ApiError && [404, 409, 410].includes(error.status)),
  });

/** Joining changes who this account is a member of, so the account (and its memberships) is read again. */
export function useAcceptStaffInvitation(token: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => api.acceptStaffInvitation(token),
    // Awaited: the next screen needs the new membership already in the account.
    onSuccess: () => client.invalidateQueries({ queryKey: ME_KEY }),
  });
}
