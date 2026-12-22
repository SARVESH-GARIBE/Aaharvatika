import { z } from "zod";

export const studentAttendanceQuerySchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Pick a month").optional(),
});
export type StudentAttendanceQuery = z.output<typeof studentAttendanceQuerySchema>;

export interface StudentAttendanceRow {
  memberId: string;
  name: string;
  /** One letter per day of the month: P present, A absent, L on leave, "-" nothing recorded. */
  days: string;
  present: number;
  absent: number;
  leave: number;
}
export interface StudentAttendanceMonthResponse {
  /** YYYY-MM */
  month: string;
  daysInMonth: number;
  /** The mess's own today, so the page can tell recorded days that are still ahead. */
  businessDate: string;
  students: StudentAttendanceRow[];
  /** Months that hold any recorded attendance, newest first: the month picker offers these. */
  monthsWithRecords: string[];
}
