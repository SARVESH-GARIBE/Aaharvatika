import { z } from "zod";
import { MAX_IMPORT_ROWS } from "../student/student.contract.js";

/**
 * Student import: one file (PDF, scanned PDF, XLSX, CSV, JPG or PNG) is read into an editable list of students.
 * Nothing is written until the messwala confirms the rows they have checked. Only the name and the mobile number can
 * be saved today (there is nowhere else on a student to keep the rest); the other fields are read and checked so the
 * messwala sees them, and the report says plainly that they were not stored.
 */
export const STUDENT_IMPORT = { maxBytes: 6 * 1024 * 1024, maxRows: MAX_IMPORT_ROWS } as const;
const base64Of = (bytes: number) => Math.ceil(bytes / 3) * 4;

export const STUDENT_IMPORT_FORMATS = ["pdf", "pdf_scanned", "xlsx", "csv", "jpeg", "png"] as const;
export type StudentImportFormat = (typeof STUDENT_IMPORT_FORMATS)[number];

/** Every field the importer reads. `saved` fields are written to the student; the others are shown but not stored. */
export const STUDENT_IMPORT_FIELDS = [
  { key: "name", label: "Full name", saved: true },
  { key: "phone", label: "Mobile number", saved: true },
  { key: "email", label: "Email", saved: false },
  { key: "guardianName", label: "Parent/guardian name", saved: false },
  { key: "guardianPhone", label: "Parent/guardian mobile", saved: false },
  { key: "joiningDate", label: "Joining date", saved: false },
  { key: "mealPlan", label: "Meal plan", saved: false },
  { key: "monthlyFee", label: "Monthly fee", saved: false },
  { key: "room", label: "Room / hostel", saved: false },
  { key: "rollNumber", label: "Roll / ID number", saved: false },
] as const;
export type StudentImportFieldKey = (typeof STUDENT_IMPORT_FIELDS)[number]["key"];

const STUDENT_IMPORT_FIELD_KEYS = ["name", "phone", "email", "guardianName", "guardianPhone", "joiningDate", "mealPlan", "monthlyFee", "room", "rollNumber"] as const;

export const studentImportPreviewRequestSchema = z.object({
  fileName: z.string().trim().min(1).max(200),
  /** The file, base64 encoded. */
  data: z.string().min(1).max(base64Of(STUDENT_IMPORT.maxBytes)),
  /**
   * Optional: which field each column heading of a CSV/XLSX file means, chosen by the messwala when the automatic
   * match was wrong. Keys are the file's own headings; "" means "ignore this column". Unknown fields are refused.
   */
  mapping: z.record(z.string().max(200), z.union([z.literal(""), z.enum(STUDENT_IMPORT_FIELD_KEYS)])).refine((m) => Object.keys(m).length <= 100, "Too many columns").optional(),
});
export type StudentImportPreviewRequest = z.infer<typeof studentImportPreviewRequestSchema>;

const text = (max: number) => z.string().max(max).default("");
/** What the OCR engine read for one field, exactly as read, with its own 0-100 confidence (the weakest word in the field). */
export const studentImportOcrCellSchema = z.object({ text: z.string().max(500), confidence: z.number().min(0).max(100) });
export type StudentImportOcrCell = z.infer<typeof studentImportOcrCellSchema>;
/** A row as the messwala left it after editing. Everything is checked again on the server. */
export const studentImportRowSchema = z.object({
  row: z.number().int().min(1).max(1_000_000),
  name: text(500),
  phone: text(64),
  email: text(300),
  guardianName: text(300),
  guardianPhone: text(64),
  joiningDate: text(40),
  mealPlan: text(200),
  monthlyFee: text(40),
  room: text(200),
  rollNumber: text(60),
  /** Photos and scans only: the original OCR text and confidence of each field. Sent back unchanged so the server can tell an edited value from an unchecked one. */
  ocr: z.partialRecord(z.enum(STUDENT_IMPORT_FIELD_KEYS), studentImportOcrCellSchema).optional(),
  /** The messwala has compared this row with the original and accepts it as it is. */
  reviewed: z.boolean().optional(),
});
export type StudentImportRowInput = z.infer<typeof studentImportRowSchema>;

export const studentImportConfirmRequestSchema = z.object({
  rows: z.array(studentImportRowSchema).min(1, "There are no students to import").max(STUDENT_IMPORT.maxRows),
});
export type StudentImportConfirmRequest = z.infer<typeof studentImportConfirmRequestSchema>;

export type StudentImportFlagLevel = "MISSING" | "INVALID" | "CHECK";
export interface StudentImportFlag {
  field: StudentImportFieldKey;
  level: StudentImportFlagLevel;
  message: string;
}
/**
 * READY: can be imported. NEEDS_FIX: a required field is missing or invalid. DUPLICATE_IN_FILE: the same mobile number
 * appears earlier in the file. NEEDS_REVIEW: the values are valid but the OCR engine was unsure of at least one of them, so a person must correct it or confirm it against the original before the row can be imported. ALREADY_ENROLLED: this mess already has a student with that number (nothing is overwritten).
 */
export type StudentImportRowStatus = "READY" | "NEEDS_FIX" | "NEEDS_REVIEW" | "DUPLICATE_IN_FILE" | "ALREADY_ENROLLED";

export interface StudentImportRow extends StudentImportRowInput {
  status: StudentImportRowStatus;
  flags: StudentImportFlag[];
  /** For ALREADY_ENROLLED / DUPLICATE_IN_FILE: which row or student it matches. */
  matches: string | null;
}

export interface StudentImportCheckResponse {
  rows: StudentImportRow[];
  counts: StudentImportPreviewResponse["counts"];
}

export interface StudentImportPreviewResponse {
  format: StudentImportFormat;
  /** How the text was read: "table", "lines" or "ocr". */
  method: "table" | "lines" | "ocr";
  fileName: string;
  rows: StudentImportRow[];
  notes: string[];
  counts: { total: number; ready: number; needsFix: number; needsReview: number; duplicateInFile: number; alreadyEnrolled: number };
  /** Fields that were found in this file but cannot be stored yet. */
  notStored: StudentImportFieldKey[];
  /** CSV / XLSX only: each column heading and the field it was matched to (null = not recognised, left out). */
  columns?: { header: string; field: StudentImportFieldKey | null }[];
}

export type StudentImportOutcome = "ENROLLED" | "SKIPPED" | "FAILED";
export interface StudentImportReportRow {
  row: number;
  name: string;
  outcome: StudentImportOutcome;
  code: string;
  message: string;
  /** Fields on this row that were read but not stored. */
  notStored: StudentImportFieldKey[];
}
export interface StudentImportConfirmResponse {
  results: StudentImportReportRow[];
  totals: { enrolled: number; skipped: number; failed: number };
  notStored: StudentImportFieldKey[];
}
