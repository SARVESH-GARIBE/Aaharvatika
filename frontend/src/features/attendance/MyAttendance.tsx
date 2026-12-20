import type { OwnAttendanceResponse } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { api } from "../../lib/api-client";
import { describeError } from "../../lib/errors";
import { Section } from "../billing/ui";

const KEY = ["kitchen", "attendance"] as const;
const time = (instant: string) => new Date(instant).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
const LABEL = { PRESENT: "Present", ABSENT: "Absent", ON_LEAVE: "On leave" } as const;

/** A staff member's own attendance. They can mark themselves present once; only the messwala corrects. */
export function MyAttendance() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: ({ signal }) => api<OwnAttendanceResponse>("/kitchen/attendance", { signal }) });
  const out = useMutation({
    mutationFn: () => api<OwnAttendanceResponse>("/kitchen/attendance/checkout", { method: "POST", body: {} }),
    onSuccess: (data) => qc.setQueryData(KEY, data),
    onError: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  const mark = useMutation({
    mutationFn: () => api<OwnAttendanceResponse>("/kitchen/attendance", { method: "POST", body: {} }),
    onSuccess: (data) => qc.setQueryData(KEY, data),
    onError: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  return (
    <Section title="My attendance">
      {q.isPending ? <p className="text-sm text-slate-600">Loading…</p> : null}
      {q.isError ? (
        <div className="space-y-2">
          <Alert tone="error">{describeError(q.error).message}</Alert>
          <Button onClick={() => void q.refetch()}>Try again</Button>
        </div>
      ) : null}
      {q.data ? (
        <div className="space-y-2 text-sm">
          <p className="font-medium">{`Today: ${q.data.today ? LABEL[q.data.today] : "not marked"}`}</p>
          {q.data.today === null ? (
            <Button variant="primary" disabled={mark.isPending} onClick={() => mark.mutate()}>
              Mark me present
            </Button>
          ) : null}
          {q.data.checkInAt ? <p className="text-slate-600">{`Checked in ${time(q.data.checkInAt)}${q.data.checkOutAt ? `, out ${time(q.data.checkOutAt)}` : ""}`}</p> : null}
          {q.data.checkInAt && !q.data.checkOutAt && q.data.today === "PRESENT" ? (
            <Button disabled={out.isPending} onClick={() => out.mutate()}>
              Check out
            </Button>
          ) : null}
          {out.isError ? <p className="text-red-800">{describeError(out.error).message}</p> : null}
          {mark.isError ? <p className="text-red-800">{describeError(mark.error).message}</p> : null}
          <p className="text-slate-600">{`This month: present ${q.data.month.present}, absent ${q.data.month.absent}, on leave ${q.data.month.onLeave}`}</p>
        </div>
      ) : null}
    </Section>
  );
}
