import { IMAGES } from "../../lib/images";
import { ATTENDANCE_STATUSES, PERMISSIONS, type AttendanceRecordView, type AttendanceStatus } from "@aaharvatika/shared";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { Alert } from "../../components/ui/Alert";
import { Badge, type BadgeTone } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { DateInput } from "../../components/ui/DateInput";
import { EmptyState } from "../../components/ui/EmptyState";
import { PageHeader } from "../../components/ui/PageHeader";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { useToast } from "../../components/ui/Toast";
import { buttonClass, cardClass, inputClass } from "../../components/ui/styles";
import { attendanceCsvPath, useAttendanceActions, useAttendanceDay, useAttendanceMonth } from "../../features/attendance/attendance.queries";
import { StudentAttendance } from "../../features/attendance/StudentAttendance";
import { can } from "../../features/auth/permissions";
import { FormDialog, Select, TextInput } from "../../features/billing/ui";
import { formatMenuDate } from "../../features/menu-days/day-state";
import { buildUrl } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { useMess } from "../../routes/mess-context";

const clock = (instant: string) => new Date(instant).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });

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

function Attendance({ messId }: { messId: string }) {
  const [params, setParams] = useSearchParams();
  const date = params.get("date") ?? undefined;
  const day = useAttendanceDay(messId, date);
  const actions = useAttendanceActions(messId);
  const toast = useToast();
  const [correcting, setCorrecting] = useState<AttendanceRecordView | null>(null);
  const shown = day.data?.date ?? date ?? "";
  const set = (k: string, v: string) => setParams((p) => (p.set(k, v), p), { replace: true });

  return (
    <div className="space-y-4">
      <PageHeader
        title="Staff attendance"
        description={day.data ? formatMenuDate(day.data.date) : null}
        actions={<DateInput aria-label="Date" value={shown} max={day.data?.businessDate} onChange={(e) => e.target.value && set("date", e.target.value)} className={`${inputClass} w-auto`} />}
      />
      {day.isPending ? (
        <ListSkeleton label="Loading attendance…" rows={3} />
      ) : day.isError ? (
        <Alert tone="error">{describeError(day.error).message}</Alert>
      ) : day.data.staff.length === 0 ? (
        <EmptyState title="No kitchen staff yet" image={IMAGES.emptyStates.emptyPlate} />
      ) : (
        <ul aria-label="Staff" className={`${cardClass} divide-y divide-line`}>
          {day.data.staff.map((s) => (
            <li key={s.memberId} aria-label={s.name} className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-sm">
              <span className="font-medium">{s.name}</span>
              {!s.active ? <Badge tone="neutral">Inactive</Badge> : null}
              <span className="ml-auto flex flex-wrap items-center gap-2">
                {s.record ? (
                  <>
                    <Badge tone={STATUS[s.record.status].tone}>{STATUS[s.record.status].text}</Badge>
                    {s.record.checkInAt ? (
                      <span className="text-xs text-slate-600">{`in ${clock(s.record.checkInAt)}${s.record.checkOutAt ? ` · out ${clock(s.record.checkOutAt)}` : ""}`}</span>
                    ) : null}
                    {s.record.corrected ? <span className="text-xs text-slate-600">corrected</span> : null}
                    <Button size="xs" onClick={() => setCorrecting(s.record)}>
                      Correct
                    </Button>
                  </>
                ) : s.active ? (
                  ATTENDANCE_STATUSES.map((st) => (
                    <Button
                      key={st}
                      size="xs"
                      disabled={actions.mark.isPending}
                      onClick={() =>
                        actions.mark.mutate(
                          { date: day.data.date, memberId: s.memberId, status: st },
                          { onError: (e) => toast.show("error", describeError(e).message) },
                        )
                      }
                    >
                      {STATUS[st].text}
                    </Button>
                  ))
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      )}
      <StudentAttendance messId={messId} />
      <MonthSummary messId={messId} month={params.get("month") ?? undefined} onMonth={(v) => set("month", v)} />
      {correcting ? <CorrectDialog messId={messId} record={correcting} onClose={() => setCorrecting(null)} /> : null}
    </div>
  );
}

function MonthSummary({ messId, month, onMonth }: { messId: string; month: string | undefined; onMonth: (v: string) => void }) {
  const data = useAttendanceMonth(messId, month);
  const shown = data.data?.month ?? month ?? "";
  return (
    <section aria-labelledby="month-heading" className={`${cardClass} p-4`}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 id="month-heading" className="text-sm font-semibold">
          Monthly summary
        </h2>
        <DateInput type="month" aria-label="Month" value={shown} onChange={(e) => e.target.value && onMonth(e.target.value)} className={`${inputClass} w-auto`} />
        <a href={buildUrl(attendanceCsvPath(messId), { month: shown || undefined })} download className={`${buttonClass("secondary", "sm")} ml-auto`}>
          CSV
        </a>
      </div>
      {data.isPending ? (
        <ListSkeleton label="Loading summary…" rows={2} />
      ) : data.isError ? (
        <Alert tone="error">{describeError(data.error).message}</Alert>
      ) : data.data.summary.length === 0 ? (
        <p className="text-sm text-slate-600">No attendance marked this month.</p>
      ) : (
        <>
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-slate-600">
              <tr>
                <th className="py-1 font-medium">Staff</th>
                <th className="py-1 text-right font-medium">Present</th>
                <th className="py-1 text-right font-medium">Absent</th>
                <th className="py-1 text-right font-medium">On leave</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line tabular-nums">
              {data.data.summary.map((s) => (
                <tr key={s.memberId}>
                  <td className="py-1.5">{s.name}</td>
                  <td className="py-1.5 text-right">{s.present}</td>
                  <td className="py-1.5 text-right">{s.absent}</td>
                  <td className="py-1.5 text-right">{s.onLeave}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <details className="mt-3 text-sm">
            <summary className="cursor-pointer font-medium text-brand-700">History ({data.data.records.length})</summary>
            <ul aria-label="Attendance history" className="mt-2 divide-y divide-line">
              {data.data.records.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-2 py-1.5">
                  <span className="w-24 text-slate-600">{formatMenuDate(r.date, "short")}</span>
                  <span>{r.name}</span>
                  <Badge tone={STATUS[r.status].tone}>{STATUS[r.status].text}</Badge>
                  <span className="ml-auto text-xs text-slate-600">
                    {r.markedByName}
                    {r.corrected ? " · corrected" : ""}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
    </section>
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
