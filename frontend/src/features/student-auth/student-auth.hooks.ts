import { useQuery } from "@tanstack/react-query";
import { fetchStudentMe } from "./student-auth.api";

export const STUDENT_ME_KEY = ["student", "me"] as const;

export const useStudentMe = (options: { enabled?: boolean } = {}) => useQuery({ queryKey: STUDENT_ME_KEY, queryFn: fetchStudentMe, staleTime: 60_000, enabled: options.enabled ?? true });
