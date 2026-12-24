import { z } from "zod";

/**
 * Demo data import: a fictional sample PDF is read, checked and shown as a preview; only after an explicit
 * confirmation are records written, and only into a mess the server operator has listed as a demo mess.
 */
export const DEMO_IMPORT = { maxPdfBytes: 2 * 1024 * 1024 } as const;
export const DEMO_IMPORT_MODULES = ["students", "attendance", "payments", "menus", "expenses", "inventory"] as const;
export type DemoImportModule = (typeof DEMO_IMPORT_MODULES)[number];

/** The kinds of table a dataset holds; a file, or one sheet of a workbook, is one of these. */
export const DEMO_IMPORT_CATEGORIES = ["students", "attendance", "fees_payments", "menu", "expenses", "inventory"] as const;
export type DemoImportCategory = (typeof DEMO_IMPORT_CATEGORIES)[number];
export const DEMO_IMPORT_LIMITS = { maxFiles: 20, maxTotalBytes: 3 * 1024 * 1024 } as const;
const base64Of = (bytes: number) => Math.ceil(bytes / 3) * 4;

export const demoImportRequestSchema = z
  .object({
    /** One PDF (or any single supported file), base64 encoded. Sent again on confirm: the server never trusts a preview it did not just compute. */
    data: z.string().min(1).max(base64Of(DEMO_IMPORT.maxPdfBytes)).optional(),
    /** Several files at once: CSV, XLSX, ODS or ZIP, each base64 encoded. */
    files: z.array(z.object({ name: z.string().trim().min(1).max(200), data: z.string().min(1).max(base64Of(DEMO_IMPORT_LIMITS.maxTotalBytes)) })).max(DEMO_IMPORT_LIMITS.maxFiles).optional(),
    /** Corrections to what was detected, by table key ("file name|sheet name"): its category (null leaves it out) and which header holds each field. */
    mapping: z.record(z.string().max(300), z.object({ category: z.enum(DEMO_IMPORT_CATEGORIES).nullable().optional(), columns: z.record(z.string().max(60), z.string().max(200).nullable()).optional() })).default({}),
    /** Import everything valid and leave the rows with errors (and what depends on them) out. */
    skipInvalid: z.boolean().default(false),
    /** Attendance dated after today is stored with its date (a demo month ahead of today). Set false to leave it out. */
    includeFutureAttendance: z.boolean().default(true),
  })
  .refine((r) => r.data !== undefined || (r.files?.length ?? 0) > 0, "Choose at least one file");
export type DemoImportRequest = z.output<typeof demoImportRequestSchema>;

export type DemoRecordState = "NEW" | "DUPLICATE" | "ERROR";
export interface DemoImportIssue {
  severity: "ERROR" | "WARNING";
  module: DemoImportModule | "file";
  /** The record the problem is about (a student, expense or inventory id from the PDF), if any. */
  ref: string | null;
  message: string;
}
export interface DemoModuleCounts {
  found: number;
  new: number;
  duplicates: number;
  errors: number;
}

export interface DemoImportColumn {
  /** The field the importer needs, e.g. "student_id". */
  field: string;
  required: boolean;
  /** The header of the file that fills it, or null when none was found (the person can pick one). */
  header: string | null;
}
export interface DemoImportTable {
  /** "file name|sheet name" (sheet empty for a CSV): the key of a mapping correction. */
  key: string;
  label: string;
  category: DemoImportCategory | null;
  detectedBy: "name" | "headers" | "chosen" | null;
  headers: string[];
  rows: number;
  columns: DemoImportColumn[];
}
export interface DemoImportFile {
  name: string;
  format: "pdf" | "csv" | "xlsx" | "ods" | "zip";
  sizeBytes: number;
  /** The same bytes as an earlier file of this batch. */
  duplicateOf: string | null;
  tables: DemoImportTable[];
}

export interface DemoImportPreview {
  sha256: string;
  /** What was uploaded: one PDF, or spreadsheet files (CSV, XLSX, ODS, ZIP). */
  source: "pdf" | "files";
  /** What was uploaded, and how each file or sheet was understood. */
  files: DemoImportFile[];
  /** Money in the file, from its own rows: fees due, simulated cash collected, still pending, and expenses. */
  totals: { feesDuePaise: number; collectedPaise: number; pendingPaise: number; expensesPaise: number };
  pdf: { messName: string; period: string; /** The billing month as YYYY-MM. */ month: string; monthlyFeePaise: number };
  target: { messId: string; messName: string };
  /** Rows by module, one entry per module even when empty. */
  counts: Record<DemoImportModule, DemoModuleCounts>;
  students: { id: string; name: string; joinedOn: string; plan: string; paymentStatus: string; state: DemoRecordState }[];
  attendance: { studentId: string; name: string; days: string; present: number; absent: number; leave: number; future: number; state: DemoRecordState }[];
  payments: { studentId: string; name: string; chargePaise: number; paidPaise: number; state: DemoRecordState }[];
  menus: { day: string; breakfast: string; lunch: string; dinner: string; state: DemoRecordState }[];
  expenses: { id: string; description: string; category: string; amountPaise: number; date: string; state: DemoRecordState }[];
  inventory: { id: string; item: string; quantity: string; unit: string; minimum: string; expiresOn: string; alert: "LOW_STOCK" | "EXPIRING_SOON" | "OK"; state: DemoRecordState }[];
  issues: DemoImportIssue[];
  /** Something new can be written now (no errors, or errors left out with skipInvalid). */
  canImport: boolean;
  /** Every record is already in the mess. */
  nothingNew: boolean;
}

export interface DemoImportResult {
  /** Per module: written now, and left alone because they were already there or were invalid. */
  imported: Record<DemoImportModule, { created: number; skipped: number }>;
  issues: DemoImportIssue[];
}

export interface DemoImportStatus {
  enabled: boolean;
  /** The mess in the URL is a listed demo mess and may receive the import. */
  eligible: boolean;
}
