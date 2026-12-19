import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createOwnerLinkCode, getOwnerLink, unlinkOwner } from "./owner-link.api";

/** The link belongs to the person, not to a mess, so its key does not start with a mess id. */
export const ownerLinkKey = ["whatsapp", "owner-link"] as const;

export const useOwnerLink = () => useQuery({ queryKey: ownerLinkKey, queryFn: ({ signal }) => getOwnerLink(signal), refetchInterval: 15_000 });

export function useOwnerLinkActions() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ownerLinkKey });
  return {
    makeCode: useMutation({ mutationFn: createOwnerLinkCode, onSuccess: refresh }),
    unlink: useMutation({ mutationFn: unlinkOwner, onSuccess: refresh }),
  };
}
