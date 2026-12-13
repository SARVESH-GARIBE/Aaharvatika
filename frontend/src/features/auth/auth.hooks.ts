import type { LoginRequest, RegisterRequest, ResendCodeRequest, VerifyEmailRequest } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ME_KEY } from "../../lib/query-client";
import { fetchMe, login, logout, register, resendCode, startRegistration, verifyEmail } from "./auth.api";

export function useMe() {
  return useQuery({ queryKey: ME_KEY, queryFn: fetchMe, staleTime: 60_000 });
}

/** Signing in starts from an empty cache: nothing from a previous user may linger. */
export function useLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: LoginRequest) => login(body),
    onSuccess: (me) => {
      client.clear();
      client.setQueryData(ME_KEY, me);
    },
  });
}

/** Signing out empties the cache whatever the server answers, so no student data stays in memory. */
export function useLogout() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: logout,
    onSettled: () => {
      client.clear();
      client.setQueryData(ME_KEY, null);
    },
  });
}

/** Creating an account signs it in, starting from an empty cache. */
export function useRegister() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: RegisterRequest) => register(body),
    onSuccess: (me) => {
      client.clear();
      client.setQueryData(ME_KEY, me);
    },
  });
}

/** Email OTP sign-up: send the code, resend it, then verify (creates the account and signs in). */
export const useStartRegistration = () => useMutation({ mutationFn: (body: RegisterRequest) => startRegistration(body) });
export const useResendCode = () => useMutation({ mutationFn: (body: ResendCodeRequest) => resendCode(body) });
export function useVerifyEmail() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: VerifyEmailRequest) => verifyEmail(body),
    onSuccess: (me) => {
      client.clear();
      client.setQueryData(ME_KEY, me);
    },
  });
}
