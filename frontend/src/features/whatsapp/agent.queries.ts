import type { WhatsAppAgentStatusResponse } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api-client";

const path = (messId: string) => `/messes/${messId}/whatsapp-agent`;
const key = (messId: string) => ["mess", messId, "whatsapp", "agent"] as const;

export const useAgentStatus = (messId: string) =>
  useQuery({ queryKey: key(messId), queryFn: ({ signal }) => api<WhatsAppAgentStatusResponse>(path(messId), { signal }), refetchInterval: 30_000 });

export function useSetAgent(messId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) => api<WhatsAppAgentStatusResponse>(path(messId), { method: "PUT", body: { enabled } }),
    onSuccess: (data) => qc.setQueryData(key(messId), data),
  });
}
