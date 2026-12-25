import { useQuery } from "@tanstack/react-query";
import { accessFor, type Access } from "./gate";
import { fetchStudentMe } from "./auth.api";
import { STUDENT_ME_KEY, useMe } from "./auth.hooks";

/**
 * Who the signed-in person is. Staff come from /auth/me. A student has no staff membership, so when /auth/me shows
 * none, their own memberships (GET /student/me) decide between "student" and "unsupported".
 */
export function useAccess() {
  const me = useMe();
  const base = accessFor(me.data);
  const student = useQuery({ queryKey: STUDENT_ME_KEY, queryFn: fetchStudentMe, enabled: base === "unsupported", staleTime: 60_000, retry: false });
  const checkingStudent = base === "unsupported" && student.isPending;
  const access: Access = base === "unsupported" && (student.data?.memberships.length ?? 0) > 0 ? "student" : base;
  return { loading: me.isPending || checkingStudent, error: me.error, me: me.data ?? null, access, student: student.data ?? null };
}
