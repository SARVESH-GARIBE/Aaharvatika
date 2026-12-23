import { buttonClass } from "../../components/ui/styles";
import { PERMISSIONS } from "@aaharvatika/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams, Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { useDemoImportStatus } from "../../features/demo-import/demo-import.api";
import { EnrollStudentDialog } from "../../features/students/EnrollStudentDialog";
import { hasActiveFilters, PAGE_SIZE, parseListState, toSearchParams, type ListState } from "../../features/students/list-state";
import { Pagination } from "../../features/students/Pagination";
import { formatMenuDate } from "../../features/menu-days/day-state";
import { StudentFilters } from "../../features/students/StudentFilters";
import { StudentList } from "../../features/students/StudentList";
import { useStudents } from "../../features/students/students.queries";
import { describeError } from "../../lib/errors";
import { IMAGES } from "../../lib/images";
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
  const demoImport = useDemoImportStatus(messId).data;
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
      <PageHeader
        title="Students"
        description={
          <span className="inline-block min-h-5">
            {data ? `${data.total} ${data.total === 1 ? "student" : "students"}${hasActiveFilters(state) ? " match" : ""}` : ""}
          </span>
        }
        actions={
          canManage && active ? (
            <>
              <Link to={`/m/${encodeURIComponent(messId)}/students/import`} className={buttonClass("secondary")}>
                Import Students (CSV)
              </Link>
              {demoImport?.enabled && demoImport.eligible ? (
                <Link to={`/m/${encodeURIComponent(messId)}/demo-import`} className={buttonClass("secondary")}>
                  Import Full Dataset
                </Link>
              ) : null}
              <Button variant="primary" onClick={() => setAdding(true)}>
                Add student
              </Button>
            </>
          ) : null
        }
      />

      {!active ? (
        <Alert tone="warning" title={messStatus === "SUSPENDED" ? "This mess is suspended" : "This mess is not active"}>
          {messStatus === "SUSPENDED" ? "Students cannot be managed while a mess is suspended." : "Students can be added once this mess is active."}
        </Alert>
      ) : (
        <>
          <StudentFilters state={state} onChange={change} />
          {data?.subscriptionDate ? (
            <p className="text-sm text-slate-600">
              Active students with no subscription covering {formatMenuDate(data.subscriptionDate)} (today at this mess).
            </p>
          ) : null}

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
                <EmptyState title="No students match these filters" action={<Button onClick={() => setParams(new URLSearchParams(), { replace: true })}>Clear filters</Button>} />
              ) : (
                <EmptyState
                  title="No students yet"
                  image={IMAGES.emptyStates.studentsMess}
                  action={
                    canManage ? (
                      <Button variant="primary" onClick={() => setAdding(true)}>
                        Add student
                      </Button>
                    ) : null
                  }
                 />
              )
            ) : null}
            {students.isFetching && !students.isPending ? <p className="mt-2 text-xs text-slate-600">Updating…</p> : null}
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
