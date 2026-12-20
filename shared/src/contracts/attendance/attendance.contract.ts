import { z } from "zod";
import { isRealCalendarDate } from "../menu/menu.contract.js";

export const ATTENDANCE_STATUSES = ["PRESENT", "ABSENT", "ON_LEAVE"] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

const dateString = z.string().refine(isRealCalendarDate, "Enter a real date as YYYY-MM-DD");
const monthString = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Enter a month as YYYY-MM");
const status = z.enum(ATTENDANCE_STATUSES, { message: "Choose Present, Absent or On leave" });

export const attendanceDayQuerySchema = z.object({ date: dateString.optional() });
export const attendanceMonthQuerySchema = z.object({ month: monthString.optional() });
export const markAttendanceSchema = z.object({ date: dateString, memberId: z.uuid(), status });
export const correctAttendanceSchema = z.object({ status, reason: z.string().trim().min(3, "Give a reason").max(200) });

export type MarkAttendanceRequest = z.infer<typeof markAttendanceSchema>;
export type CorrectAttendanceRequest = z.infer<typeof correctAttendanceSchema>;

export interface AttendanceRecordView {
  id: string;
  memberId: string;
  name: string;
  date: string;
  status: AttendanceStatus;
  markedByName: string;
  /** Times the staff member checked in and out themselves; absent for a mark the messwala made. */
  checkInAt?: string | null;
  checkOutAt?: string | null;
  updatedAt: string;
  corrected: boolean;
}

/** One date: every active kitchen staff member (plus anyone marked that day), with their record if any. */
export interface AttendanceDayResponse {
  date: string;
  businessDate: string;
  staff: { memberId: string; name: string; active: boolean; record: AttendanceRecordView | null }[];
}

/** One month: per-member counts and every record (history), oldest first. */
export interface AttendanceMonthResponse {
  month: string;
  summary: { memberId: string; name: string; present: number; absent: number; onLeave: number }[];
  records: AttendanceRecordView[];
}

/** A kitchen staff member's own attendance: today and this month. */
export interface OwnAttendanceResponse {
  date: string;
  today: AttendanceStatus | null;
  checkInAt?: string | null;
  checkOutAt?: string | null;
  month: { month: string; present: number; absent: number; onLeave: number; records: { date: string; status: AttendanceStatus }[] };
}
