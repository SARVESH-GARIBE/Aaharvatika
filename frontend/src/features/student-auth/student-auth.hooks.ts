import type { StudentDashboardLinkRequest, StudentLoginRequest } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchStudentMe, studentLogin, studentOpenLink } from "./student-auth.api";

export const STUDENT_ME_KEY = ["student", "me"] as const;

export const useStudentMe = (options: { enabled?: boolean } = {}) => useQuery({ queryKey: STUDENT_ME_KEY, queryFn: fetchStudentMe, staleTime: 60_000, enabled: options.enabled ?? true });

/** Signing in starts from an empty cache. The code lives only in the form while it is submitted: never in storage or a log. */
export function useStudentLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: StudentLoginRequest) => studentLogin(body),
    onSuccess: (session) => {
      client.clear();
      client.setQueryData(STUDENT_ME_KEY, session);
    },
  });
}

/** Opening a personal dashboard link signs the student in, like the code does. The token is used once and never kept. */
export function useStudentOpenLink() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: StudentDashboardLinkRequest) => studentOpenLink(body),
    onSuccess: (session) => {
      client.clear();
      client.setQueryData(STUDENT_ME_KEY, { memberships: session.memberships });
    },
  });
}
