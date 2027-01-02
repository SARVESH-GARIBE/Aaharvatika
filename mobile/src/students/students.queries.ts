import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { getStudent, getStudentAccount, listStudents, STUDENT_PAGE_SIZE, type OnlyFilter, type StatusFilter } from "./students.api";

export const studentKeys = {
  list: (messId: string, q: string, status: StatusFilter, only: OnlyFilter = null) => ["mess", messId, "students", "list", q, status, only] as const,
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

export const useStudentList = (messId: string, q: string, status: StatusFilter, only: OnlyFilter = null) =>
  useInfiniteQuery({
    queryKey: studentKeys.list(messId, q, status, only),
    queryFn: ({ pageParam, signal }) => listStudents(messId, { q, status, only, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.offset + last.items.length < last.total ? last.offset + STUDENT_PAGE_SIZE : undefined),
    placeholderData: keepPreviousData,
  });

export const useStudent = (messId: string, id: string) => useQuery({ queryKey: studentKeys.one(messId, id), queryFn: ({ signal }) => getStudent(messId, id, signal) });

export const useStudentAccount = (messId: string, id: string, enabled: boolean) =>
  useQuery({ queryKey: studentKeys.account(messId, id), queryFn: ({ signal }) => getStudentAccount(messId, id, signal), enabled });
