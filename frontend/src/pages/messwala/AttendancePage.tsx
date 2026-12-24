import { IMAGES } from "../../lib/images";
import { ATTENDANCE_STATUSES, PERMISSIONS, type AttendanceRecordView, type AttendanceStatus } from "@aaharvatika/shared";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { type BadgeTone } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { DateInput } from "../../components/ui/DateInput";
import { EmptyState } from "../../components/ui/EmptyState";
import { ArrowLeftIcon, ArrowRightIcon, CalendarIcon, CheckIcon, ClockIcon, CloseIcon, ArrowDownIcon } from "../../components/ui/icons";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useToast } from "../../components/ui/Toast";
import { attendanceCsvPath, useAttendanceActions, useAttendanceDay, useAttendanceMonth } from "../../features/attendance/attendance.queries";
import { StudentAttendance } from "../../features/attendance/StudentAttendance";
import { can } from "../../features/auth/permissions";
import { Avatar, BillingHeader, FilterTile, Panel, Pill, TileRow, type PillTone } from "../../features/billing/look";
import { FormDialog, Select, TextInput } from "../../features/billing/ui";
import { formatMenuDate } from "../../features/menu-days/day-state";
import { buildUrl } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

export const STATUS: Record<AttendanceStatus, { text: string; tone: BadgeTone }> = {
  PRESENT: { text: "Present", tone: "success" },
  ABSENT: { text: "Absent", tone: "danger" },
  ON_LEAVE: { text: "On leave", tone: "warning" },
};

/** Kitchen staff attendance, messwala only: mark a day once, correct with a reason, monthly summary and CSV. */
export function AttendancePage() {
  const { membership } = useMess();
  if (!can(membership.role, PERMISSIONS.ATTENDANCE_MANAGE)) return <Alert tone="info">Your role cannot see staff attendance.</Alert>;
  if (membership.messStatus !== "ACTIVE") return <Alert tone="warning">Attendance is available once this mess is active.</Alert>;
  return <Attendance messId={membership.messId} />;
}

type DayFilter = "all" | "none" | AttendanceStatus;

const MARK_PILL: Record<AttendanceStatus, PillTone> = { PRESENT: "blue", ABSENT: "due", ON_LEAVE: "amber" };
const MARK_TEXT: Record<AttendanceStatus, string> = { PRESENT: "text-[#3b4a7a]", ABSENT: "text-brand-700", ON_LEAVE: "text-[#8a5a12]" };
const DOT: Record<AttendanceStatus | "none", string> = { PRESENT: "bg-[#3b4a7a]", ABSENT: "bg-brand-600", ON_LEAVE: "bg-[#e8b85c]", none: "bg-[#efe6da]" };

const shiftDay = (date: string, by: number) => new Date(Date.parse(`${date}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);
const monthName = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", month: "long", year: "numeric" });

function Attendance({ messId }: { messId: string }) {
  const [params, setParams] = useSearchParams();
  const date = params.get("date") ?? undefined;
  const day = useAttendanceDay(messId, date);
  const actions = useAttendanceActions(messId);
  const toast = useToast();
  const [correcting, setCorrecting] = useState<AttendanceRecordView | null>(null);
  const [filter, setFilter] = useState<DayFilter>("all");
  const shown = day.data?.date ?? date ?? "";
  const set = (k: string, v: string) => setParams((p) => (p.set(k, v), p), { replace: true });
  const staff = day.data?.staff ?? [];
  const count = (f: Exclude<DayFilter, "all">) => (day.data ? staff.filter((s) => (f === "none" ? s.active && !s.record : s.record?.status === f)).length : undefined);
  const pick = (f: DayFilter) => setFilter((now) => (now === f ? "all" : f));
  const rows = staff.filter((s) => filter === "all" || (filter === "none" ? s.active && !s.record : s.record?.status === filter));
  const isToday = !!day.data && day.data.date === day.data.businessDate;
  const left = count("none") ?? 0;
  const titles: Record<DayFilter, string> = { all: isToday ? "Mark today" : "Mark this day", none: "Not marked", PRESENT: "Present", ABSENT: "Absent", ON_LEAVE: "On leave" };

  return (
    <div className="space-y-6">
      <BillingHeader
        title="Attendance"
        description="Mark staff once a day. Every change after that keeps its reason."
        actions={
          <div role="group" aria-label="Day" className="flex items-center gap-1 rounded-full border border-[#efe6da] bg-white p-1">
            <button type="button" aria-label="Previous day" disabled={!shown} onClick={() => set("date", shiftDay(shown, -1))} className="grid size-10 place-items-center rounded-full text-charcoal hover:bg-[#f3ece2] disabled:opacity-40">
              <ArrowLeftIcon className="size-4" />
            </button>
            <DateInput aria-label="Date" value={shown} max={day.data?.businessDate} onChange={(e) => e.target.value && set("date", e.target.value)} className="min-h-10 rounded-full border-0 bg-transparent px-2 text-sm font-semibold text-charcoal focus:ring-2 focus:ring-brand-100 focus:outline-none" />
            {isToday ? <span className="pr-2 text-sm text-[#6b6158]">Today</span> : null}
            <button type="button" aria-label="Next day" disabled={!day.data || isToday} onClick={() => set("date", shiftDay(shown, 1))} className="grid size-10 place-items-center rounded-full text-charcoal hover:bg-[#f3ece2] disabled:opacity-40">
              <ArrowRightIcon className="size-4" />
            </button>
          </div>
        }
      />

      <TileRow label={isToday ? "Today" : "This day"}>
        <FilterTile label="Not marked" value={count("none")} hint={day.data ? (left ? "Mark before the day ends" : "Everyone is marked") : undefined} icon={ClockIcon} tone="stone" picked={filter === "none"} onPick={() => pick("none")} />
        <FilterTile label="Present" value={count("PRESENT")} hint={day.data ? `of ${staff.length} staff` : undefined} icon={CheckIcon} tone="blue" picked={filter === "PRESENT"} onPick={() => pick("PRESENT")} />
        <FilterTile label="Absent" value={count("ABSENT")} hint={day.data ? formatMenuDate(day.data.date, "short") : undefined} icon={CloseIcon} tone="brand" picked={filter === "ABSENT"} onPick={() => pick("ABSENT")} />
        <FilterTile label="On leave" value={count("ON_LEAVE")} hint={day.data ? formatMenuDate(day.data.date, "short") : undefined} icon={CalendarIcon} tone="amber" picked={filter === "ON_LEAVE"} onPick={() => pick("ON_LEAVE")} />
      </TileRow>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Panel title={titles[filter]} bodyClass="" actions={day.data && staff.length ? <span className="text-[0.8125rem] text-[#6b6158]">{left ? `${staff.length - left} of ${staff.length} marked` : `All ${staff.length} marked`}</span> : null}>
          {day.isPending ? (
            <div className="px-5 pb-5">
              <ListSkeleton label="Loading attendance…" rows={3} />
            </div>
          ) : day.isError ? (
            <div className="px-5 pb-5">
              <Alert tone="error">{describeError(day.error).message}</Alert>
            </div>
          ) : staff.length === 0 ? (
            <EmptyState title="No kitchen staff yet" image={IMAGES.emptyStates.emptyPlate} />
          ) : rows.length === 0 ? (
            <p className="border-t border-[#f3ece2] px-5 py-8 text-center text-sm text-[#6b6158]">Nobody here.</p>
          ) : (
            <ul aria-label="Staff" className="divide-y divide-[#f3ece2] border-t border-[#f3ece2]">
              {rows.map((s) => (
                <li key={s.memberId} aria-label={s.name} className="flex flex-wrap items-center gap-3 px-5 py-3.5 transition-colors hover:bg-cream/60">
                  <Avatar id={s.memberId} name={s.name} />
                  <div className="min-w-0 flex-[1_1_9rem]">
                    <p className="truncate text-[0.9375rem] font-semibold text-charcoal">{s.name}</p>
                    <p className="text-xs text-[#6b6158]">
                      {!s.active ? "Inactive" : s.record ? `Marked by ${s.record.markedByName}${s.record.corrected ? " · corrected" : ""}` : "Not marked yet"}
                    </p>
                  </div>
                  {s.record ? (
                    <span className="flex items-center gap-1">
                      <Pill tone={MARK_PILL[s.record.status]} className="px-3 text-[0.8125rem]">
                        {STATUS[s.record.status].text}
                      </Pill>
                      <Button size="xs" variant="ghost" onClick={() => setCorrecting(s.record)}>
                        Correct
                      </Button>
                    </span>
                  ) : s.active ? (
                    <span className="flex flex-wrap gap-1.5">
                      {ATTENDANCE_STATUSES.map((st) => (
                        <button
                          key={st}
                          type="button"
                          disabled={actions.mark.isPending}
                          onClick={() =>
                            actions.mark.mutate(
                              { date: day.data!.date, memberId: s.memberId, status: st },
                              { onError: (e) => toast.show("error", describeError(e).message) },
                            )
                          }
                          className={`min-h-10 rounded-full border border-[#efe6da] bg-white px-3.5 text-[0.8125rem] font-semibold transition-colors hover:bg-cream disabled:opacity-50 ${MARK_TEXT[st]}`}
                        >
                          {STATUS[st].text}
                        </button>
                      ))}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <p className="rounded-b-3xl bg-cream px-5 py-3 text-xs text-[#6b6158]">A day is marked once. Correct asks for a reason and shows in the month history.</p>
        </Panel>

        <MonthSummary messId={messId} month={params.get("month") ?? undefined} businessDate={day.data?.businessDate} onMonth={(v) => set("month", v)} />
      </div>

      <StudentAttendance messId={messId} />
      {correcting ? <CorrectDialog messId={messId} record={correcting} onClose={() => setCorrecting(null)} /> : null}
    </div>
  );
}

function MonthSummary({ messId, month, businessDate, onMonth }: { messId: string; month: string | undefined; businessDate: string | undefined; onMonth: (v: string) => void }) {
  const data = useAttendanceMonth(messId, month);
  const shown = data.data?.month ?? month ?? "";
  const current = !!businessDate && shown === businessDate.slice(0, 7);
  const days = shown ? new Date(Date.UTC(Number(shown.slice(0, 4)), Number(shown.slice(5, 7)), 0)).getUTCDate() : 0;
  const marks = new Map<string, AttendanceStatus>();
  for (const r of data.data?.records ?? []) marks.set(`${r.memberId}:${r.date}`, r.status);
  return (
    <Panel
      title={shown ? `${current ? `${monthName(shown).split(" ")[0]} so far` : monthName(shown)}` : "Monthly summary"}
      actions={
        <>
          <DateInput type="month" aria-label="Month" value={shown} onChange={(e) => e.target.value && onMonth(e.target.value)} className="min-h-9 rounded-full border border-[#efe6da] bg-white px-3 text-[0.8125rem] text-charcoal focus:ring-2 focus:ring-brand-100 focus:outline-none" />
          <a href={buildUrl(attendanceCsvPath(messId), { month: shown || undefined })} download className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-[#efe6da] px-3.5 text-[0.8125rem] font-semibold text-charcoal hover:bg-[#f3ece2]">
            <ArrowDownIcon className="size-3.5" />
            Download CSV
          </a>
        </>
      }
    >
      {data.isPending ? (
        <ListSkeleton label="Loading summary…" rows={2} />
      ) : data.isError ? (
        <Alert tone="error">{describeError(data.error).message}</Alert>
      ) : data.data.summary.length === 0 ? (
        <p className="text-sm text-[#6b6158]">No attendance marked this month.</p>
      ) : (
        <div className="space-y-4">
          <div aria-hidden="true" className="flex flex-wrap gap-3.5 text-xs text-[#5b524a]">
            {(["PRESENT", "ABSENT", "ON_LEAVE", "none"] as const).map((k) => (
              <span key={k} className="inline-flex items-center gap-1.5">
                <span className={`size-2.5 rounded-[3px] ${DOT[k]}`} />
                {k === "none" ? "Not marked" : STATUS[k].text}
              </span>
            ))}
          </div>
          <ul aria-label="Month by person" className="space-y-3.5">
            {data.data.summary.map((s) => (
              <li key={s.memberId} aria-label={s.name} className="space-y-1.5">
                <div className="flex items-baseline gap-2 text-sm">
                  <strong className="mr-auto truncate">{s.name}</strong>
                  <span className="text-[0.8125rem] text-[#5b524a] tabular-nums">{`${s.present} present · ${s.absent} absent · ${s.onLeave} leave`}</span>
                </div>
                <div aria-hidden="true" className="flex gap-0.5">
                  {Array.from({ length: days }, (_, i) => {
                    const d = `${shown}-${String(i + 1).padStart(2, "0")}`;
                    const mark = marks.get(`${s.memberId}:${d}`);
                    const future = !!businessDate && d > businessDate;
                    return <span key={d} title={`${formatMenuDate(d, "short")}: ${mark ? STATUS[mark].text : "Not marked"}`} className={`h-4.5 flex-1 rounded-[3px] ${future ? "border border-dashed border-[#efe6da]" : DOT[mark ?? "none"]}`} />;
                  })}
                </div>
              </li>
            ))}
          </ul>
          <details className="border-t border-[#f3ece2] pt-3 text-sm">
            <summary className="flex min-h-8 cursor-pointer items-center font-semibold text-charcoal">History ({data.data.records.length})</summary>
            <ul aria-label="Attendance history" className="mt-2 divide-y divide-[#f3ece2]">
              {data.data.records.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-2 py-2">
                  <span className="w-24 text-[#6b6158]">{formatMenuDate(r.date, "short")}</span>
                  <span className="font-medium">{r.name}</span>
                  <Pill tone={MARK_PILL[r.status]}>{STATUS[r.status].text}</Pill>
                  <span className="ml-auto text-xs text-[#6b6158]">
                    {r.markedByName}
                    {r.corrected ? " · corrected" : ""}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}
    </Panel>
  );
}

function CorrectDialog({ messId, record, onClose }: { messId: string; record: AttendanceRecordView; onClose: () => void }) {
  const { correct } = useAttendanceActions(messId);
  const toast = useToast();
  const [status, setStatus] = useState<AttendanceStatus>(record.status);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <FormDialog
      title={`Correct ${record.name}, ${formatMenuDate(record.date, "short")}`}
      onClose={onClose}
      pending={correct.isPending}
      error={correct.error}
      submitLabel="Save correction"
      onSubmit={() => {
        if (reason.trim().length < 3) return setError("Give a reason");
        setError(null);
        correct.mutate(
          { id: record.id, status, reason: reason.trim() },
          {
            onSuccess: () => {
              toast.show("success", "Attendance corrected.");
              onClose();
            },
          },
        );
      }}
    >
      <Select label="Status" value={status} onChange={(v) => setStatus(v as AttendanceStatus)} options={ATTENDANCE_STATUSES.map((s) => ({ value: s, label: STATUS[s].text }))} />
      <TextInput label="Reason" value={reason} onChange={setReason} error={error} />
    </FormDialog>
  );
}
