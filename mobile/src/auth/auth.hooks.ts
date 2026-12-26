import { prepareForSignIn, stopForSignOut } from "../delivery/tracking";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { LoginRequest, StudentLoginRequest } from "@aaharvatika/shared";
import { fetchMe, login, logout, studentLogin } from "./auth.api";

export const ME_KEY = ["auth", "me"] as const;
export const STUDENT_ME_KEY = ["auth", "student-me"] as const;

/** Forget everything cached except the session query (clearing that would detach the observers watching it). */
export const dropCachedData = (qc: QueryClient) => qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "auth" });

export const useMe = () => useQuery({ queryKey: ME_KEY, queryFn: fetchMe, staleTime: 60_000, retry: false });

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: LoginRequest) => login(body),
    onSuccess: async (me) => {
      // A new sign-in starts tracking clean: an earlier refusal is forgotten and another account's session is discarded.
      await prepareForSignIn(me.user.id);
      dropCachedData(qc);
      qc.setQueryData(ME_KEY, me);
    },
  });
}

export function useStudentLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: StudentLoginRequest) => studentLogin(body),
    onSuccess: async (me) => {
      dropCachedData(qc);
      qc.setQueryData(STUDENT_ME_KEY, me);
      await qc.invalidateQueries({ queryKey: ME_KEY });
    },
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    // Tracking ends BEFORE the session does, so its last upload can still be authorised.
    mutationFn: async () => {
      await stopForSignOut();
      return logout();
    },
    onSettled: () => {
      dropCachedData(qc);
      qc.setQueryData(ME_KEY, null);
      qc.setQueryData(STUDENT_ME_KEY, null);
    },
  });
}
