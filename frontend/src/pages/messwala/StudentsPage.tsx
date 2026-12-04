import { PERMISSIONS } from "@aaharvatika/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { EnrollStudentDialog } from "../../features/students/EnrollStudentDialog";
import { hasActiveFilters, PAGE_SIZE, parseListState, toSearchParams, type ListState } from "../../features/students/list-state";
import { Pagination } from "../../features/students/Pagination";
import { StudentFilters } from "../../features/students/StudentFilters";
import { StudentList } from "../../features/students/StudentList";
import { useStudents } from "../../features/students/students.queries";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

export function StudentsPage() {
  const { membership } = useMess();
  const { messId, messStatus, role } = membership;
  const navigate = useNavigate();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const state = useMemo(() => parseListState(params), [params]);
  const [adding, setAdding] = useState(false);

  const canView = can(role, PERMISSIONS.STUDENTS_VIEW);
  const canManage = can(role, PERMISSIONS.STUDENTS_MANAGE);
  const active = messStatus === "ACTIVE";
  const students = useStudents(messId, state, canView && active);

  /** Any change except the page number goes back to page 1. */
  const change = useCallback(
    (patch: Partial<ListState>) => {
      setParams((current) => toSearchParams({ ...parseListState(current), ...patch, page: "page" in patch ? (patch.page ?? 1) : 1 }), { replace: true });
    },
    [setParams],
  );

  // A page that no longer exists (students were deactivated meanwhile) falls back to the last real one.
  const data = students.data;
  useEffect(() => {
    if (data && data.items.length === 0 && data.total > 0 && state.page > 1) {
      change({ page: Math.max(1, Math.ceil(data.total / PAGE_SIZE)) });
    }
  }, [data, state.page, change]);

  if (!canView) return <Alert tone="info" title="Students">Your role cannot see the student list.</Alert>;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Students</h1>
          {data ? <p className="text-sm text-slate-600">{data.total} {data.total === 1 ? "student" : "students"}{hasActiveFilters(state) ? " match" : ""}</p> : null}
        </div>
        {canManage && active ? (
          <Button variant="primary" onClick={() => setAdding(true)}>
            Add student
          </Button>
        ) : null}
      </div>

      {!active ? (
        <Alert tone="warning" title={messStatus === "SUSPENDED" ? "This mess is suspended" : "Waiting for approval"}>
          {messStatus === "SUSPENDED" ? "Students cannot be managed while a mess is suspended." : "Students can be added once this mess has been approved."}
        </Alert>
      ) : (
        <>
          <StudentFilters state={state} onChange={change} />

          <section aria-label="Student list" aria-busy={students.isFetching}>
            {students.isPending ? (
              <ListSkeleton label="Loading students…" />
            ) : students.isError ? (
              <div className="space-y-3">
                <Alert tone="error" title="Could not load students">
                  {describeError(students.error).message}
                </Alert>
                <Button onClick={() => void students.refetch()}>Try again</Button>
              </div>
            ) : data && data.items.length > 0 ? (
              <>
                <StudentList students={data.items} messId={messId} />
                <Pagination page={state.page} pageSize={PAGE_SIZE} total={data.total} shown={data.items.length} onPage={(page) => change({ page })} />
              </>
            ) : data && data.total === 0 ? (
              hasActiveFilters(state) ? (
                <div className="rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center">
                  <p className="font-medium">No students match these filters</p>
                  <p className="mt-1 text-sm text-slate-600">Try a different search, or show all students.</p>
                  <Button className="mt-4" onClick={() => setParams(new URLSearchParams(), { replace: true })}>
                    Clear filters
                  </Button>
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center">
                  <p className="font-medium">No students yet</p>
                  <p className="mt-1 text-sm text-slate-600">Add your first student with their name and mobile number.</p>
                  {canManage ? (
                    <Button variant="primary" className="mt-4" onClick={() => setAdding(true)}>
                      Add student
                    </Button>
                  ) : null}
                </div>
              )
            ) : null}
            {students.isFetching && !students.isPending ? <p className="mt-2 text-xs text-slate-500">Updating…</p> : null}
          </section>
        </>
      )}

      {adding ? (
        <EnrollStudentDialog
          messId={messId}
          onClose={() => setAdding(false)}
          onEnrolled={(student) => {
            setAdding(false);
            toast.show("success", `${student.name} was added.`);
            void navigate(`/m/${encodeURIComponent(messId)}/students/${encodeURIComponent(student.id)}`);
          }}
        />
      ) : null}
    </div>
  );
}
