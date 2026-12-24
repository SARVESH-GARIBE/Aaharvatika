import type { AttendanceDayResponse, AttendanceMonthResponse, AttendanceRecordView, CorrectAttendanceRequest, MarkAttendanceRequest } from "@aaharvatika/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api-client";

const m = (messId: string) => `/messes/${encodeURIComponent(messId)}/attendance`;
const key = (messId: string) => ["mess", messId, "attendance"] as const;

export const useAttendanceDay = (messId: string, date: string | undefined, enabled = true) =>
  useQuery({ queryKey: [...key(messId), "day", date ?? "today"], queryFn: ({ signal }) => api<AttendanceDayResponse>(m(messId), { query: { date }, signal }), enabled });

export const useAttendanceMonth = (messId: string, month: string | undefined) =>
  useQuery({ queryKey: [...key(messId), "month", month ?? "current"], queryFn: ({ signal }) => api<AttendanceMonthResponse>(`${m(messId)}/month`, { query: { month }, signal }) });

export const attendanceCsvPath = (messId: string) => `${m(messId)}/month.csv`;

export function useAttendanceActions(messId: string) {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: key(messId) });
  return {
    mark: useMutation({ mutationFn: (body: MarkAttendanceRequest) => api<AttendanceRecordView>(m(messId), { method: "POST", body }), onSettled: refresh }),
    correct: useMutation({
      mutationFn: (v: { id: string } & CorrectAttendanceRequest) =>
        api<AttendanceRecordView>(`${m(messId)}/records/${encodeURIComponent(v.id)}`, { method: "PUT", body: { status: v.status, reason: v.reason } }),
      onSuccess: refresh,
    }),
  };
}
