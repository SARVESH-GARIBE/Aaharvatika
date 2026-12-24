import type { StudentAttendanceMonthResponse } from "@aaharvatika/shared";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Alert } from "../../components/ui/Alert";
import { DateInput } from "../../components/ui/DateInput";
import { ListSkeleton } from "../../components/ui/Skeleton";
import { api } from "../../lib/api-client";
import { describeError } from "../../lib/errors";

export const studentAttendanceKey = (messId: string) => ["mess", messId, "student-attendance"] as const;
const LETTER_STYLE: Record<string, string> = { P: "text-[#3b4a7a]", A: "bg-brand-50 text-brand-700 font-bold", L: "bg-[#fbf0d9] text-[#8a5a12] font-bold", "-": "text-stone-300" };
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
    <section aria-labelledby="student-attendance-heading" className="overflow-hidden rounded-3xl border border-[#efe6da] bg-white">
      <div className="flex flex-wrap items-center gap-3 border-b border-[#f3ece2] px-5 py-[1.125rem]">
        <div className="mr-auto">
          <h2 id="student-attendance-heading" className="font-display text-xl font-semibold text-charcoal">
            Student attendance
          </h2>
          <p className="mt-0.5 text-[0.8125rem] text-[#6b6158]">Read only, from the register PDF you imported.</p>
        </div>
        {data.data?.monthsWithRecords.length ? (
          <div role="group" aria-label="Months with records" className="inline-flex flex-wrap rounded-full bg-[#f3ece2] p-1">
            {data.data.monthsWithRecords.map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={m === shown}
                onClick={() => pick(m)}
                className={`rounded-full px-3 py-1 text-xs transition-colors ${m === shown ? "bg-white font-semibold text-brand-700 shadow-[0_1px_3px_rgba(37,37,37,0.12)]" : "font-medium text-[#5b524a] hover:text-charcoal"}`}
              >
                {new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", month: "short", year: "2-digit" })}
              </button>
            ))}
          </div>
        ) : null}
        <DateInput type="month" aria-label="Student attendance month" value={shown} onChange={(e) => e.target.value && pick(e.target.value)} className="min-h-9 rounded-full border border-[#efe6da] bg-white px-3 text-[0.8125rem] text-charcoal focus:ring-2 focus:ring-brand-100 focus:outline-none" />
      </div>
      {data.isPending ? (
        <div className="p-5">
          <ListSkeleton label="Loading student attendance…" rows={2} />
        </div>
      ) : data.isError ? (
        <div className="p-5">
          <Alert tone="error">{describeError(data.error).message}</Alert>
        </div>
      ) : data.data.students.length === 0 ? (
        <p className="px-5 py-8 text-center text-sm text-[#6b6158]">No student attendance recorded for {data.data.month}.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" aria-label={`Student attendance ${data.data.month}`}>
            <thead className="bg-cream text-left text-xs text-[#6b6158]">
              <tr>
                <th className="py-2 pr-3 pl-5 font-semibold">Student</th>
                {Array.from({ length: data.data.daysInMonth }, (_, i) => (
                  <th key={i} className="px-0.5 text-center font-medium tabular-nums">
                    {i + 1}
                  </th>
                ))}
                <th className="px-2 text-right font-medium">P</th>
                <th className="px-2 text-right font-medium">A</th>
                <th className="pr-5 pl-2 text-right font-medium">L</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#f3ece2] tabular-nums">
              {data.data.students.map((s) => (
                <tr key={s.memberId}>
                  <td className="whitespace-nowrap py-2 pr-3 pl-5 font-semibold">{s.name}</td>
                  {[...s.days].map((d, i) => (
                    <td key={i} title={`${s.name}, ${data.data.month}-${String(i + 1).padStart(2, "0")}: ${LETTER_TEXT[d]}`} className={`px-0.5 text-center ${LETTER_STYLE[d]}`}>
                      {d}
                    </td>
                  ))}
                  <td className="px-2 text-right">{s.present}</td>
                  <td className="px-2 text-right">{s.absent}</td>
                  <td className="pr-5 pl-2 text-right">{s.leave}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="px-5 py-3 text-xs text-[#6b6158]">P present, A absent, L on leave, - not recorded.{data.data.month > data.data.businessDate.slice(0, 7) ? " This month has not started yet; these are imported records." : ""}</p>
        </div>
      )}
    </section>
  );
}
