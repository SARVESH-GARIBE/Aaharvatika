import { buttonClass } from "../../components/ui/styles";
import { PERMISSIONS } from "@aaharvatika/shared";
import { useCallback, useEffect, useMemo, useState, type ComponentType, type SVGProps } from "react";
import { useNavigate, useSearchParams, Link } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useToast } from "../../components/ui/Toast";
import { can } from "../../features/auth/permissions";
import { useDemoImportStatus } from "../../features/demo-import/demo-import.api";
import { EnrollStudentDialog } from "../../features/students/EnrollStudentDialog";
import { hasActiveFilters, PAGE_SIZE, parseListState, toSearchParams, type ListState } from "../../features/students/list-state";
import { Pagination } from "../../features/students/Pagination";
import { formatMenuDate } from "../../features/menu-days/day-state";
import { StudentFilters } from "../../features/students/StudentFilters";
import { StudentList, type StudentLayout } from "../../features/students/StudentList";
import { useStudentCount, useStudents, type CountFilter } from "../../features/students/students.queries";
import { ClockIcon, GridIcon, ListIcon, PlusIcon, UploadIcon, UserOffIcon, UsersIcon, WarningIcon } from "../../components/ui/icons";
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
  const [layout, setLayout] = useState<StudentLayout>(readLayout);
  const changeLayout = (next: StudentLayout) => {
    setLayout(next);
    try {
      localStorage.setItem(LAYOUT_KEY, next);
    } catch {
      // Storage can be off (private mode): the choice then lasts until the page is left.
    }
  };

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
    <div className="space-y-[1.375rem]">
      <div className="flex flex-wrap items-end gap-3.5">
        <div className="mr-auto min-w-0">
          <p className="truncate text-[0.8125rem] font-semibold text-brand-700">{membership.messName}</p>
          <h1 className="mt-1 font-display text-[2.5rem] leading-[1.05] font-semibold tracking-[-0.02em] text-charcoal">Students</h1>
        </div>
        {canManage && active ? (
          <>
            <Link to={`/m/${encodeURIComponent(messId)}/students/import`} className={buttonClass("secondary")}>
              <UploadIcon className="size-[1.0625rem]" />
              Import CSV
            </Link>
            {demoImport?.enabled && demoImport.eligible ? (
              <Link to={`/m/${encodeURIComponent(messId)}/demo-import`} className={buttonClass("secondary")}>
                Import Full Dataset
              </Link>
            ) : null}
            <Button variant="primary" onClick={() => setAdding(true)}>
              <PlusIcon className="size-[1.0625rem]" strokeWidth="2.2" />
              Add student
            </Button>
          </>
        ) : null}
      </div>

      {!active ? (
        <Alert tone="warning" title={messStatus === "SUSPENDED" ? "This mess is suspended" : "This mess is not active"}>
          {messStatus === "SUSPENDED" ? "Students cannot be managed while a mess is suspended." : "Students can be added once this mess is active."}
        </Alert>
      ) : (
        <>
          <QuickFilters messId={messId} state={state} onChange={change} />
          {canManage && data?.unclassified ? (
            <Alert tone="info" title={`${data.unclassified} ${data.unclassified === 1 ? "student has" : "students have"} no meal service chosen yet`}>
              Choose dine-in (Kitchen QR) or tiffin (WhatsApp) on each student's page. Nothing is chosen for them.{" "}
              {state.serviceMode === "unclassified" ? (
                <button type="button" className="font-medium underline underline-offset-2" onClick={() => change({ serviceMode: null })}>Show everyone</button>
              ) : (
                <button type="button" className="font-medium underline underline-offset-2" onClick={() => change({ status: "active", serviceMode: "unclassified" })}>Show them</button>
              )}
            </Alert>
          ) : null}
          <StudentFilters state={state} onChange={change} trailing={<LayoutSwitch layout={layout} onChange={changeLayout} />} />
          <p className="-mt-2 min-h-5 text-sm text-[#5b524a]">
            {data ? `${data.total} ${data.total === 1 ? "student" : "students"}${hasActiveFilters(state) ? " match" : ""}` : ""}
          </p>
          {data?.subscriptionDate ? (
            <p className="-mt-2 text-sm text-[#5b524a]">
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
                <StudentList students={data.items} messId={messId} layout={layout} groupByLetter={state.sort === "name"} />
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

const LAYOUT_KEY = "aaharvatika.students.layout";

function readLayout(): StudentLayout {
  try {
    return localStorage.getItem(LAYOUT_KEY) === "list" ? "list" : "cards";
  } catch {
    return "cards";
  }
}

function LayoutSwitch({ layout, onChange }: { layout: StudentLayout; onChange: (layout: StudentLayout) => void }) {
  const option = (value: StudentLayout, label: string, Icon: ComponentType<SVGProps<SVGSVGElement>>) => (
    <button
      type="button"
      aria-label={label}
      aria-pressed={layout === value}
      onClick={() => onChange(value)}
      className={`grid h-10 w-11 place-items-center rounded-full transition-colors duration-150 ${
        layout === value ? "bg-white text-brand-700 shadow-[0_1px_3px_rgba(37,37,37,0.12)]" : "text-[#6b6158] hover:text-charcoal"
      }`}
    >
      <Icon className="size-[1.125rem]" />
    </button>
  );
  return (
    <div role="group" aria-label="Layout" className="flex gap-0.5 rounded-full bg-[#f3ece2] p-1">
      {option("cards", "Cards", GridIcon)}
      {option("list", "List", ListIcon)}
    </div>
  );
}

interface Tile {
  label: string;
  hint: string;
  filter: CountFilter;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  tone: string;
  /** Is the list showing exactly this tile's students right now? */
  picked: (state: ListState) => boolean;
}

const TILES: Tile[] = [
  {
    label: "Active students",
    hint: "Eating at your mess",
    filter: { status: "active" },
    icon: UsersIcon,
    tone: "bg-brand-50 text-brand-700",
    picked: (s) => s.status === "active" && s.whatsapp === null && s.subscription === null,
  },
  {
    label: "Waiting for WhatsApp",
    hint: "Have not confirmed their number",
    filter: { status: "active", whatsapp: "unconfirmed" },
    icon: ClockIcon,
    tone: "bg-[#fdf6e9] text-[#a8731a]",
    picked: (s) => s.status === "active" && s.whatsapp === "unconfirmed" && s.subscription === null,
  },
  {
    label: "No subscription",
    hint: "Active, but no plan today",
    filter: { status: "active", subscription: "none" },
    icon: WarningIcon,
    tone: "bg-brand-50 text-brand-700",
    picked: (s) => s.status === "active" && s.whatsapp === null && s.subscription === "none",
  },
  {
    label: "Deactivated",
    hint: "No longer eating here",
    filter: { status: "inactive" },
    icon: UserOffIcon,
    tone: "bg-[#f3ece2] text-[#5b524a]",
    picked: (s) => s.status === "inactive" && s.whatsapp === null && s.subscription === null,
  },
];

/** The four counts at the top. Each is also a shortcut: it sets the filters (search and sort stay). */
function QuickFilters({ messId, state, onChange }: { messId: string; state: ListState; onChange: (patch: Partial<ListState>) => void }) {
  return (
    <div role="group" aria-label="Quick filters" className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
      {TILES.map((tile) => (
        <QuickFilterTile
          key={tile.label}
          messId={messId}
          tile={tile}
          picked={tile.picked(state)}
          onPick={() => onChange({ status: tile.filter.status, whatsapp: tile.filter.whatsapp ?? null, subscription: tile.filter.subscription ?? null, serviceMode: null })}
        />
      ))}
    </div>
  );
}

function QuickFilterTile({ messId, tile, picked, onPick }: { messId: string; tile: Tile; picked: boolean; onPick: () => void }) {
  const count = useStudentCount(messId, tile.filter);
  const Icon = tile.icon;
  return (
    <button
      type="button"
      aria-pressed={picked}
      onClick={onPick}
      className={`flex flex-col gap-2.5 rounded-3xl border px-5 py-[1.125rem] text-left transition-[background-color,box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:shadow-[0_18px_30px_-24px_rgba(37,37,37,0.45)] ${
        picked ? "border-leaf bg-leaf text-white" : "border-[#efe6da] bg-white text-charcoal"
      }`}
    >
      <span className="flex items-center justify-between gap-2">
        <span className={`text-[0.8125rem] font-semibold ${picked ? "text-[#e3efe0]" : "text-[#5b524a]"}`}>{tile.label}</span>
        <span aria-hidden="true" className={`grid size-[2.125rem] shrink-0 place-items-center rounded-xl ${picked ? "bg-white/12 text-white" : tile.tone}`}>
          <Icon className="size-[1.0625rem]" />
        </span>
      </span>
      <span className="font-display text-4xl leading-none font-semibold tabular-nums">
        {count.data ?? <span className={picked ? "text-white/50" : "text-stone-300"}>–</span>}
      </span>
      <span className={`text-xs ${picked ? "text-[#e3efe0]" : "text-[#6b6158]"}`}>{tile.hint}</span>
    </button>
  );
}
