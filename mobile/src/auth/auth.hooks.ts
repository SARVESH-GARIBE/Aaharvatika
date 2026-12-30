import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { GoogleLoginRequest, LoginRequest } from "@aaharvatika/shared";
import { fetchMe, getGoogleConfig, googleLogin, login, logout } from "./auth.api";

export const ME_KEY = ["auth", "me"] as const;

/** Forget everything cached except the session query (clearing that would detach the observers watching it). */
export const dropCachedData = (qc: QueryClient) => qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "auth" });

export const useMe = () => useQuery({ queryKey: ME_KEY, queryFn: fetchMe, staleTime: 60_000, retry: false });

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: LoginRequest) => login(body),
    onSuccess: (me) => {
      dropCachedData(qc);
      qc.setQueryData(ME_KEY, me);
    },
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: logout,
    onSettled: () => {
      dropCachedData(qc);
      qc.setQueryData(ME_KEY, null);
    },
  });
}

export function useGoogleLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: GoogleLoginRequest) => googleLogin(body),
    onSuccess: (me) => {
      dropCachedData(qc);
      qc.setQueryData(ME_KEY, me);
    },
  });
}
export const useGoogleServerEnabled = (enabled: boolean) => useQuery({ queryKey: ["auth", "google-config"], queryFn: getGoogleConfig, enabled, retry: false, staleTime: 5 * 60_000, select: (c) => c.enabled });
