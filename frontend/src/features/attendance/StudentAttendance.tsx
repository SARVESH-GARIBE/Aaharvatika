import type { StudentAttendanceMonthResponse } from "@aaharvatika/shared";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Alert } from "../../components/ui/Alert";
import { DateInput } from "../../components/ui/DateInput";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { cardClass, inputClass } from "../../components/ui/styles";
import { api } from "../../lib/api-client";
import { describeError } from "../../lib/errors";

export const studentAttendanceKey = (messId: string) => ["mess", messId, "student-attendance"] as const;
const LETTER_STYLE: Record<string, string> = { P: "text-brand-700", A: "text-danger-700 font-semibold", L: "text-amber-700 font-semibold", "-": "text-slate-300" };
const LETTER_TEXT: Record<string, string> = { P: "Present", A: "Absent", L: "On leave", "-": "Not recorded" };

/** Student attendance for one month: names, every day's P / A / L and the totals. Read only; it fills from the PDF import. */
export function StudentAttendance({ messId }: { messId: string }) {
  const [month, setMonth] = useState<string | undefined>(undefined);
  const [chosen, setChosen] = useState(false);
  const data = useQuery({
    queryKey: [...studentAttendanceKey(messId), month ?? "current"],
    queryFn: ({ signal }) => api<StudentAttendanceMonthResponse>(`/messes/${encodeURIComponent(messId)}/student-attendance`, { query: { month }, signal }),
  });
  // Until a month is picked, an empty current month falls back to the newest month that has records, so nothing seems missing.
  const latest = data.data?.monthsWithRecords[0];
  useEffect(() => {
    if (!chosen && data.data && data.data.students.length === 0 && latest && latest !== data.data.month) setMonth(latest);
  }, [chosen, data.data, latest]);
  const pick = (m: string) => (setChosen(true), setMonth(m));
  const shown = data.data?.month ?? month ?? "";

  return (
    <section aria-labelledby="student-attendance-heading" className={`${cardClass} p-4`}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 id="student-attendance-heading" className="text-sm font-semibold">
          Student attendance
        </h2>
        <DateInput type="month" aria-label="Student attendance month" value={shown} onChange={(e) => e.target.value && pick(e.target.value)} className={`${inputClass} w-auto`} />
        {data.data?.monthsWithRecords.length ? (
          <span className="flex flex-wrap items-center gap-1 text-xs text-slate-600">
            Months with records:
            {data.data.monthsWithRecords.map((m) => (
              <button key={m} type="button" onClick={() => pick(m)} className={`rounded-md border px-1.5 py-0.5 ${m === shown ? "border-brand-600 bg-brand-50 text-brand-700" : "border-line"}`}>
                {m}
              </button>
            ))}
          </span>
        ) : null}
      </div>
      {data.isPending ? (
        <ListSkeleton label="Loading student attendance…" rows={2} />
      ) : data.isError ? (
        <Alert tone="error">{describeError(data.error).message}</Alert>
      ) : data.data.students.length === 0 ? (
        <p className="text-sm text-slate-600">No student attendance recorded for {data.data.month}.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" aria-label={`Student attendance ${data.data.month}`}>
            <thead className="text-left text-xs text-slate-600">
              <tr>
                <th className="py-1 pr-3 font-medium">Student</th>
                {Array.from({ length: data.data.daysInMonth }, (_, i) => (
                  <th key={i} className="px-0.5 text-center font-medium tabular-nums">
                    {i + 1}
                  </th>
                ))}
                <th className="px-2 text-right font-medium">P</th>
                <th className="px-2 text-right font-medium">A</th>
                <th className="px-2 text-right font-medium">L</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line tabular-nums">
              {data.data.students.map((s) => (
                <tr key={s.memberId}>
                  <td className="whitespace-nowrap py-1 pr-3 font-medium">{s.name}</td>
                  {[...s.days].map((d, i) => (
                    <td key={i} title={`${s.name}, ${data.data.month}-${String(i + 1).padStart(2, "0")}: ${LETTER_TEXT[d]}`} className={`px-0.5 text-center ${LETTER_STYLE[d]}`}>
                      {d}
                    </td>
                  ))}
                  <td className="px-2 text-right">{s.present}</td>
                  <td className="px-2 text-right">{s.absent}</td>
                  <td className="px-2 text-right">{s.leave}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-slate-600">P present, A absent, L on leave, - not recorded.{data.data.month > data.data.businessDate.slice(0, 7) ? " This month has not started yet; these are imported records." : ""}</p>
        </div>
      )}
    </section>
  );
}
