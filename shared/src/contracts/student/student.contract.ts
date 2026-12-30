import { z } from "zod";

/**
 * Indian mobile numbers, normalized to E.164 (+91 and 10 digits starting 6–9).
 * Accepted: "98765 43210", "+91 98765 43210", "91 98765-43210". Spaces, hyphens, dots and
 * brackets are removed. A leading trunk "0" or a "(0)" is rejected, not repaired: dropping it
 * would be a guess, and a wrong number gives another person access to a student's data.
 * Format cannot show that a valid number is the RIGHT one; see the wrong-number process.
 */
export function normalizeIndianPhone(input: string): string | null {
  if (input.length > 32 || /\(\s*0\s*\)/.test(input)) return null;
  const compact = input.replace(/[\s\-().]/g, "");
  const match = /^(?:\+91|91)?([6-9]\d{9})$/.exec(compact);
  return match ? `+91${match[1]}` : null;
}

export const indianPhoneSchema = z
  .string()
  .max(32, "Phone number is too long")
  .transform((value) => normalizeIndianPhone(value) ?? "")
  .refine((value) => value !== "", "Enter a 10-digit Indian mobile number, e.g. 98765 43210 or +91 98765 43210");

/** Control characters and text-direction overrides (which can disguise a name) are refused. */
export const studentNameSchema = z
  .string()
  .trim()
  .min(1, "Name is required")
  .max(100, "Name is too long")
  .refine((value) => !/[\p{Cc}‪-‮⁦-⁩]/u.test(value), "Name contains invalid characters")
  .transform((value) => value.replace(/ {2,}/g, " "));

export const studentParamsSchema = z.object({
  messId: z.uuid({ message: "Invalid mess id" }),
  studentId: z.uuid({ message: "Invalid student id" }),
});

/**
 * Enrolls a student in the mess in the URL. There is no mess id and no role in the body:
 * the mess comes from the verified URL and the role is always STUDENT.
 */
export const enrollStudentRequestSchema = z.object({
  name: studentNameSchema,
  phone: indianPhoneSchema,
  /** The wrong-number student this one corrects. Links the records; moves no history. */
  replacesStudentId: z.uuid({ message: "Invalid student id" }).optional(),
  /** Required if this number was marked wrong in this mess before: starts a NEW, empty record. */
  acknowledgePreviousWrongNumber: z.literal(true).optional(),
});
export type EnrollStudentRequest = z.infer<typeof enrollStudentRequestSchema>;

export const STUDENT_STATUS_FILTERS = ["active", "inactive", "wrong_number", "all"] as const;

export const listStudentsQuerySchema = z.object({
  /** Searches the name (any part, any case) and, if it looks like a number, the phone. */
  q: z
    .string()
    .trim()
    .max(100)
    .transform((value) => (value === "" ? undefined : value))
    .optional(),
  /** active (default) · inactive = deactivated · wrong_number = retired · all */
  status: z.enum(STUDENT_STATUS_FILTERS).default("active"),
  whatsapp: z.enum(["confirmed", "unconfirmed"]).optional(),
  /**
   * none = active students (not deactivated, not a wrong number) with no subscription covering the mess's today —
   * the Today dashboard's "Without a subscription". Combines with the other filters (so with status ≠ active it
   * matches nobody).
   */
  subscription: z.enum(["none"]).optional(),
  /** unclassified = no service mode chosen yet (the messwala has not decided dine-in or tiffin for them). */
  serviceMode: z.enum(["unclassified", "dine_in", "tiffin"]).optional(),
  sort: z.enum(["name", "enrolled"]).default("name"),
  order: z.enum(["asc", "desc"]).default("asc"),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export type ListStudentsQuery = z.infer<typeof listStudentsQuerySchema>;

export type StudentStatus = "ACTIVE" | "INACTIVE" | "WRONG_NUMBER";

export const STUDENT_SERVICE_MODES = ["DINE_IN", "TIFFIN"] as const;
export type StudentServiceMode = (typeof STUDENT_SERVICE_MODES)[number];
/** The messwala chooses; nothing is ever defaulted or back-filled. */
export const setServiceModeRequestSchema = z.object({ serviceMode: z.enum(STUDENT_SERVICE_MODES) });
export type SetServiceModeRequest = z.infer<typeof setServiceModeRequestSchema>;

export interface StudentResponse {
  /** The student's membership id in THIS mess. The global user id is never exposed. */
  id: string;
  /** The name this mess uses for the student. */
  name: string;
  /** E.164, e.g. +919876543210. */
  phone: string;
  status: StudentStatus;
  /** Whether the number's holder has confirmed this membership over WhatsApp. */
  whatsappConfirmed: boolean;
  whatsappConfirmedAt: string | null;
  enrolledAt: string;
  deactivatedAt: string | null;
  wrongNumberAt: string | null;
  /**
   * How this student is served. DINE_IN eats at the mess and may collect through the Kitchen QR (never WhatsApp).
   * TIFFIN is delivered and uses WhatsApp (never the Kitchen QR). null = not classified yet: students added before
   * this existed. They keep working as before, but cannot collect through the Kitchen QR until the messwala chooses.
   */
  serviceMode: StudentServiceMode | null;
  /** The wrong-number record this student replaced, if any. */
  replacesStudentId: string | null;
  /** The student who replaced this wrong-number record, if any. */
  replacedByStudentId: string | null;
}

export type StudentHistoryAction = "enrolled" | "deactivated" | "reactivated" | "marked_wrong_number" | "renamed";

export interface StudentHistoryEntry {
  action: StudentHistoryAction;
  at: string;
  /** Name of the messwala who did it. */
  by: string | null;
  /** "renamed" only: the name before and after (the server sends null for other actions). */
  previousName?: string | null;
  newName?: string | null;
}

/** Corrects the name THIS mess uses for a student. The phone number (the identity) never changes here. */
export const renameStudentRequestSchema = z.object({ name: studentNameSchema });
export type RenameStudentRequest = z.infer<typeof renameStudentRequestSchema>;

/** Most rows one import request may carry (a larger file is sent in several requests). */
export const MAX_IMPORT_ROWS = 500;

/**
 * CSV bulk enrollment. The browser parses the file; every row is validated and enrolled ON ITS OWN by the server,
 * with exactly the single-enrollment rules, so one bad row never fails the others. `line` is the CSV line number,
 * echoed back so the messwala can find the row.
 */
export const importStudentsRequestSchema = z.object({
  rows: z
    .array(
      z.object({
        line: z.number().int().min(1).max(1_000_000),
        name: z.string().max(500),
        phone: z.string().max(64),
      }),
    )
    .min(1, "The file has no student rows")
    .max(MAX_IMPORT_ROWS, `At most ${MAX_IMPORT_ROWS} students per import`),
});
export type ImportStudentsRequest = z.infer<typeof importStudentsRequestSchema>;

export type ImportRowStatus = "ENROLLED" | "SKIPPED" | "FAILED";

export interface ImportRowResult {
  line: number;
  status: ImportRowStatus;
  /** ENROLLED · ALREADY_ENROLLED · ALREADY_ENROLLED_INACTIVE · DUPLICATE_IN_FILE · INVALID_NAME · INVALID_PHONE · PHONE_PREVIOUSLY_WRONG · … */
  code: string;
  message: string;
  /** The student record in this mess (enrolled now, or already there). */
  studentId: string | null;
}

export interface ImportStudentsResponse {
  results: ImportRowResult[];
  totals: { enrolled: number; skipped: number; failed: number };
}

export interface StudentDetailResponse extends StudentResponse {
  /** This mess's audit trail for the student, oldest first. */
  history: StudentHistoryEntry[];
}

export interface StudentListResponse {
  items: StudentResponse[];
  /** Students matching the filters, before paging. */
  total: number;
  limit: number;
  offset: number;
  /** Active students with no service mode chosen yet, whatever the filters (the number to show as a prompt). */
  unclassified?: number;
  /** With subscription=none: the mess's date the coverage was checked on. */
  subscriptionDate?: string;
}
