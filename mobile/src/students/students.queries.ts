import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { StudentServiceMode } from "@aaharvatika/shared";
import { getStudent, getStudentAccount, listStudents, setServiceMode, STUDENT_PAGE_SIZE, type StatusFilter } from "./students.api";

export const studentKeys = {
  list: (messId: string, q: string, status: StatusFilter, unclassified = false) => ["mess", messId, "students", "list", q, status, unclassified] as const,
  one: (messId: string, id: string) => ["mess", messId, "students", "one", id] as const,
  account: (messId: string, id: string) => ["mess", messId, "students", "account", id] as const,
};

/** The value after it has stopped changing for `ms` (so typing does not send a request per letter). */
export function useDebounced<T>(value: T, ms = 300): T {
  const [out, setOut] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setOut(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return out;
}

export const useStudentList = (messId: string, q: string, status: StatusFilter, unclassified = false) =>
  useInfiniteQuery({
    queryKey: studentKeys.list(messId, q, status, unclassified),
    queryFn: ({ pageParam, signal }) => listStudents(messId, { q, status, offset: pageParam, unclassified }, signal),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.offset + last.items.length < last.total ? last.offset + STUDENT_PAGE_SIZE : undefined),
    placeholderData: keepPreviousData,
  });

export const useStudent = (messId: string, id: string) => useQuery({ queryKey: studentKeys.one(messId, id), queryFn: ({ signal }) => getStudent(messId, id, signal) });

export const useStudentAccount = (messId: string, id: string, enabled: boolean) =>
  useQuery({ queryKey: studentKeys.account(messId, id), queryFn: ({ signal }) => getStudentAccount(messId, id, signal), enabled });

export function useSetServiceMode(messId: string, studentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (mode: StudentServiceMode) => setServiceMode(messId, studentId, mode),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["mess", messId, "students"] }),
  });
}
