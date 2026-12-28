/**
 * Student exports (CSV, Excel, PDF): one row per student, with exactly what the student list shows. Pure functions over
 * the rows the list already returns, so the file can never disagree with the screen or reach another mess's students.
 */
import type { ListStudentsQuery, StudentResponse } from "@aaharvatika/shared";
import { toPdf } from "../../shared/files/pdf-table.js";
import { csvOf, xlsxOf, type Cell } from "../expenses/export.js";

export const STUDENT_HEADERS = ["Name", "Mobile number", "Status", "WhatsApp confirmed", "Enrolled on", "Deactivated on"] as const;
const STATUS: Record<StudentResponse["status"], string> = { ACTIVE: "Active", INACTIVE: "Deactivated", WRONG_NUMBER: "Wrong number" };
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : null);

export function studentRows(students: StudentResponse[]): Cell[][] {
  return students.map((s) => [s.name, s.phone, STATUS[s.status], s.whatsappConfirmed ? "Yes" : "No", day(s.enrolledAt) ? { date: day(s.enrolledAt)! } : null, day(s.deactivatedAt) ? { date: day(s.deactivatedAt)! } : null]);
}

export const toStudentCsv = (students: StudentResponse[]) => csvOf(STUDENT_HEADERS, studentRows(students));

export const toStudentXlsx = (students: StudentResponse[]) => xlsxOf([{ name: "Students", headers: STUDENT_HEADERS, rows: studentRows(students), widths: [32, 18, 14, 20, 14, 16] }]);

/** What was filtered, in words, for the file's heading. */
export function describeFilter(query: Pick<ListStudentsQuery, "status" | "whatsapp" | "q">): string {
  const status = { active: "Active students", inactive: "Deactivated students", wrong_number: "Wrong-number records", all: "All students" }[query.status];
  const extra = [query.whatsapp === "confirmed" ? "WhatsApp confirmed" : query.whatsapp === "unconfirmed" ? "WhatsApp not confirmed" : null, query.q ? `Search: ${query.q}` : null].filter(Boolean);
  return [status, ...extra].join(" - ");
}

export function toStudentPdf(students: StudentResponse[], info: { messName: string; filter: string; generated: string }): Buffer {
  return toPdf({
    title: `Students - ${info.messName}`,
    subtitle: [info.filter, `${students.length} student${students.length === 1 ? "" : "s"}`],
    headers: [...STUDENT_HEADERS],
    weights: [3.2, 1.8, 1.3, 1.6, 1.3, 1.4],
    rows: students.map((s) => [s.name, s.phone, STATUS[s.status], s.whatsappConfirmed ? "Yes" : "No", day(s.enrolledAt) ?? "", day(s.deactivatedAt) ?? ""]),
    generated: info.generated,
  });
}
