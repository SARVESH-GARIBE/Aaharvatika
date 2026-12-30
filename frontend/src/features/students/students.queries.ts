import type { StudentServiceMode } from "@aaharvatika/shared";
import type { EnrollStudentRequest, StudentDetailResponse } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toApiQuery, type ListState } from "./list-state";
import { deactivateStudent, enrollStudent, getStudent, listStudents, markWrongNumber, reactivateStudent, setStudentServiceMode, type ListQuery } from "./students.api";

/**
 * Every key starts with the mess id, so one mess's students can never be served for another,
 * and leaving a mess can drop everything cached for it.
 */
export const studentKeys = {
  all: (messId: string) => ["mess", messId, "students"] as const,
  lists: (messId: string) => ["mess", messId, "students", "list"] as const,
  list: (messId: string, state: ListState) => ["mess", messId, "students", "list", toApiQuery(state)] as const,
  detail: (messId: string, studentId: string) => ["mess", messId, "students", "detail", studentId] as const,
};

export function useStudents(messId: string, state: ListState, enabled = true) {
  return useQuery({
    queryKey: studentKeys.list(messId, state),
    queryFn: ({ signal }) => listStudents(messId, toApiQuery(state), signal),
    enabled,
    // While the next page or filter loads, keep showing the old rows — but ONLY from the same
    // mess. (The built-in "keep previous data" would flash another mess's students.)
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[1] === messId ? previous : undefined),
  });
}

/** A quick filter to count: the list's status, WhatsApp and subscription filters, nothing else. */
export type CountFilter = Pick<ListQuery, "status" | "whatsapp" | "subscription">;

/**
 * How many students match a quick filter: a one-row read of the list, using only its total.
 * Kept under the list keys, so anything that refreshes the lists refreshes the counts too.
 */
export function useStudentCount(messId: string, filter: CountFilter, enabled = true) {
  const query: ListQuery = { ...filter, sort: "name", order: "asc", limit: 1, offset: 0 };
  return useQuery({
    queryKey: [...studentKeys.lists(messId), "count", filter] as const,
    queryFn: ({ signal }) => listStudents(messId, query, signal),
    enabled,
    select: (data) => data.total,
  });
}

export function useStudent(messId: string, studentId: string) {
  return useQuery({
    queryKey: studentKeys.detail(messId, studentId),
    queryFn: ({ signal }) => getStudent(messId, studentId, signal),
  });
}

export function useStudentActions(messId: string) {
  const client = useQueryClient();
  /** Show the server's answer at once, and refresh every list that may now look different. */
  const done = (student: StudentDetailResponse) => {
    client.setQueryData(studentKeys.detail(messId, student.id), student);
    void client.invalidateQueries({ queryKey: studentKeys.lists(messId) });
    // Records linked to this one (the wrong number and its replacement) show each other.
    for (const linked of [student.replacesStudentId, student.replacedByStudentId]) {
      if (linked) void client.invalidateQueries({ queryKey: studentKeys.detail(messId, linked) });
    }
  };
  return {
    enroll: useMutation({ mutationFn: (body: EnrollStudentRequest) => enrollStudent(messId, body), onSuccess: done }),
    deactivate: useMutation({ mutationFn: (id: string) => deactivateStudent(messId, id), onSuccess: done }),
    reactivate: useMutation({ mutationFn: (id: string) => reactivateStudent(messId, id), onSuccess: done }),
    markWrongNumber: useMutation({ mutationFn: (id: string) => markWrongNumber(messId, id), onSuccess: done }),
    setServiceMode: useMutation({ mutationFn: (v: { id: string; mode: StudentServiceMode }) => setStudentServiceMode(messId, v.id, v.mode), onSuccess: done }),
  };
}
