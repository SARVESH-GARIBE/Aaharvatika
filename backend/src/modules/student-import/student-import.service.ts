import {
  normalizeIndianPhone,
  STUDENT_IMPORT,
  STUDENT_IMPORT_FIELDS,
  studentNameSchema,
  type StudentImportConfirmRequest,
  type StudentImportCheckResponse,
  type StudentImportConfirmResponse,
  type StudentImportFieldKey,
  type StudentImportFlag,
  type StudentImportPreviewRequest,
  type StudentImportPreviewResponse,
  type StudentImportRow,
  type StudentImportRowInput,
} from "@aaharvatika/shared";
import type { Logger } from "pino";
import type { PrismaClient } from "../../config/database.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import type { OcrEngine } from "../expenses/receipt-ocr.js";
import type { Actor } from "../mess/mess.service.js";
import type { StudentService } from "../students/student.service.js";
import { extract, type Values } from "./extract.js";
import { digitsIfLookalikes, EMAIL_PATTERN, FIELD_KEYS, ocrMinimum, parseDate, parseFeePaise } from "./fields.js";
import type { RawRow } from "./lines.js";

const NOT_STORED = STUDENT_IMPORT_FIELDS.filter((f) => !f.saved).map((f) => f.key);
const EMPTY: Omit<StudentImportRowInput, "row"> = { name: "", phone: "", email: "", guardianName: "", guardianPhone: "", joiningDate: "", mealPlan: "", monthlyFee: "", room: "", rollNumber: "" };
const MAX_FEE_PAISE = 500_000_00;

export const toInput = (row: number, values: Values, ocr?: RawRow["ocr"]): StudentImportRowInput => ({ row, ...EMPTY, ...Object.fromEntries(FIELD_KEYS.map((k) => [k, (values[k] ?? "").trim()])), ...(ocr && Object.keys(ocr).length ? { ocr } : {}) });

interface Known {
  /** E.164 phone → how this mess already knows it. */
  enrolled: Map<string, { name: string | null; state: "ACTIVE" | "INACTIVE" | "WRONG_NUMBER" }>;
}

/** The students this mess already has among these phone numbers. Only this mess is searched. */
async function knownIn(prisma: PrismaClient, messId: string, phones: string[]): Promise<Known> {
  const enrolled: Known["enrolled"] = new Map();
  if (!phones.length) return { enrolled };
  const members = await prisma.messMember.findMany({
    where: { messId, role: "STUDENT", user: { phone: { in: phones } } },
    select: { displayName: true, deactivatedAt: true, wrongNumberAt: true, user: { select: { phone: true } } },
  });
  for (const m of members) {
    if (!m.user.phone) continue;
    const state = m.wrongNumberAt ? "WRONG_NUMBER" : m.deactivatedAt ? "INACTIVE" : "ACTIVE";
    const old = enrolled.get(m.user.phone);
    if (!old || state === "ACTIVE") enrolled.set(m.user.phone, { name: m.displayName, state });
  }
  return { enrolled };
}

/** One row, checked. Required: a valid name and mobile number. Everything else is optional and only flagged, never repaired or invented. */
export function checkRow(input: StudentImportRowInput, seen: Map<string, number>, known: Known): StudentImportRow {
  const flags: StudentImportFlag[] = [];
  const flag = (field: StudentImportFieldKey, level: StudentImportFlag["level"], message: string) => flags.push({ field, level, message });
  const row: StudentImportRow = { ...input, status: "READY", flags, matches: null };

  const name = studentNameSchema.safeParse(input.name);
  if (!input.name.trim()) flag("name", "MISSING", "The name is missing");
  else if (!name.success) flag("name", "INVALID", name.error.issues[0]?.message ?? "The name is not valid");
  else {
    row.name = name.data;
    if (/\d/.test(name.data)) flag("name", "CHECK", "The name contains a digit. Check it");
    else if (name.data.length < 3) flag("name", "CHECK", "The name is very short. Check it");
  }

  const phone = input.phone.trim() ? normalizeIndianPhone(input.phone) : null;
  if (!input.phone.trim()) flag("phone", "MISSING", "The mobile number is missing");
  else if (!phone) {
    // A scan often reads 0 as O or 1 as l. The reading is only suggested; the value is never changed for the messwala.
    const maybe = input.ocr?.phone ? digitsIfLookalikes(input.phone) : null;
    const suggestion = maybe ? normalizeIndianPhone(maybe) : null;
    flag("phone", "INVALID", suggestion ? `Not a valid 10-digit Indian mobile number. It contains letters; if they are digits it would be ${suggestion.slice(3)}. Compare with the original and type it in` : "Not a valid 10-digit Indian mobile number (e.g. 98765 43210)");
  }
  else row.phone = phone;

  if (input.email.trim()) {
    const email = input.email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(email) || email.length > 254) flag("email", "INVALID", "Not a valid email address");
    else row.email = email;
  }
  if (input.guardianPhone.trim()) {
    const g = normalizeIndianPhone(input.guardianPhone);
    if (!g) flag("guardianPhone", "INVALID", "Not a valid 10-digit Indian mobile number");
    else {
      row.guardianPhone = g;
      if (g === phone) flag("guardianPhone", "CHECK", "Same as the student's number");
    }
  }
  if (input.joiningDate.trim()) {
    const d = parseDate(input.joiningDate);
    if (!d) flag("joiningDate", "INVALID", "Not a date I can read with certainty. Use DD/MM/YYYY or YYYY-MM-DD");
    else {
      row.joiningDate = d;
      const year = +d.slice(0, 4);
      const now = new Date().getUTCFullYear();
      if (year < 2000 || year > now + 1) flag("joiningDate", "CHECK", "This date looks unlikely. Check it");
      // Read day first (Indian convention). In a scan a 5 and a 6, or a 1 and a 7, are easily swapped, so a date that is valid either way round is pointed out.
      const dm = /^(\d{1,2})[/.-](\d{1,2})[/.-]\d{4}$/.exec(input.joiningDate.trim());
      if (input.ocr?.joiningDate && dm && +dm[1]! <= 12 && +dm[2]! <= 12 && dm[1] !== dm[2]) flag("joiningDate", "CHECK", `Read as day ${+dm[1]!}, month ${+dm[2]!}. Check the day and month`);
    }
  }
  if (input.monthlyFee.trim()) {
    const paise = parseFeePaise(input.monthlyFee);
    if (paise === null) flag("monthlyFee", "INVALID", "Not an amount. Use digits only, e.g. 3500 or ₹3,500");
    else if (paise <= 0) flag("monthlyFee", "INVALID", "The fee must be more than zero");
    else if (paise > MAX_FEE_PAISE) flag("monthlyFee", "CHECK", "This fee is unusually high. Check it");
    else if (paise < 50_000) flag("monthlyFee", "CHECK", "This fee is unusually low. Check it");
    else row.monthlyFee = String(paise / 100);
  }

  if (flags.some((f) => (f.field === "name" || f.field === "phone") && (f.level === "MISSING" || f.level === "INVALID"))) {
    row.status = "NEEDS_FIX";
    return row;
  }
  const first = seen.get(row.phone);
  if (first !== undefined) {
    row.status = "DUPLICATE_IN_FILE";
    row.matches = `row ${first}`;
    flag("phone", "CHECK", `Same mobile number as row ${first}. Only the first is imported`);
    return row;
  }
  seen.set(row.phone, row.row);
  const existing = known.enrolled.get(row.phone);
  if (existing) {
    row.status = "ALREADY_ENROLLED";
    row.matches = existing.name ?? "an existing student";
    const where = existing.state === "ACTIVE" ? "is already a student here" : existing.state === "INACTIVE" ? "is an inactive student here" : "was marked as a wrong number here";
    flag("phone", "CHECK", `This number ${where}${existing.name ? ` (named ${existing.name})` : ""}. Nothing is changed`);
    return row;
  }
  // A scan or photo: a value the OCR engine was unsure of, and that nobody has corrected or confirmed, holds the row back.
  if (!input.reviewed && input.ocr) {
    for (const field of FIELD_KEYS) {
      const read = input.ocr[field];
      if (!read || !input[field].trim() || input[field].trim() !== read.text.trim() || read.confidence >= ocrMinimum(field)) continue;
      flag(field, "CHECK", `The scan was hard to read here (${Math.round(read.confidence)}% sure). Compare with the original, correct it, or tick "I checked this row"`);
      row.status = "NEEDS_REVIEW";
    }
  }
  return row;
}

function check(inputs: StudentImportRowInput[], known: Known): StudentImportRow[] {
  const seen = new Map<string, number>();
  return inputs.map((i) => checkRow(i, seen, known));
}

const countsOf = (rows: StudentImportRow[]) => ({
  total: rows.length,
  ready: rows.filter((r) => r.status === "READY").length,
  needsFix: rows.filter((r) => r.status === "NEEDS_FIX").length,
  needsReview: rows.filter((r) => r.status === "NEEDS_REVIEW").length,
  duplicateInFile: rows.filter((r) => r.status === "DUPLICATE_IN_FILE").length,
  alreadyEnrolled: rows.filter((r) => r.status === "ALREADY_ENROLLED").length,
});

export interface StudentImportService {
  preview(tenant: TenantContext, input: StudentImportPreviewRequest): Promise<StudentImportPreviewResponse>;
  /** The same checks on rows the messwala has edited; writes nothing. */
  check(tenant: TenantContext, input: StudentImportConfirmRequest): Promise<StudentImportCheckResponse>;
  confirm(tenant: TenantContext, input: StudentImportConfirmRequest, actor: Actor): Promise<StudentImportConfirmResponse>;
}

export function createStudentImportService(prisma: PrismaClient, deps: { students: StudentService; ocr: OcrEngine; logger?: Logger }): StudentImportService {
  const phonesOf = (rows: StudentImportRowInput[]) => [...new Set(rows.map((r) => normalizeIndianPhone(r.phone)).filter((p): p is string => p !== null))];
  return {
    async preview(tenant, input) {
      const data = Buffer.from(input.data, "base64");
      if (data.length === 0 || data.length > STUDENT_IMPORT.maxBytes) throw new AppError(413, "FILE_TOO_LARGE", "The file is empty or larger than 6 MB");
      const fileName = input.fileName.replace(/^.*[\\/]/, "");
      const started = Date.now();
      let out;
      try {
        out = await extract(fileName, data, deps.ocr, input.mapping);
      } catch (err) {
        // Counts and codes only: never a name, a number or any text from the file.
        deps.logger?.warn({ messId: tenant.messId, bytes: data.length, errorCode: err instanceof AppError ? err.code : "UNEXPECTED", ms: Date.now() - started }, "Student import: the file could not be read");
        throw err;
      }
      // A spreadsheet with a column that was not understood still returns its columns, so the messwala can match them by hand.
      if (out.rows.length === 0 && !out.columns?.some((c) => c.field === null)) {
        deps.logger?.warn({ messId: tenant.messId, bytes: data.length, format: out.format, method: out.method, ms: Date.now() - started }, "Student import: no student rows found");
        throw new AppError(422, "NO_STUDENTS_FOUND", "No students were found in this file. Each student needs at least a mobile number. Check the column headings or upload a clearer file");
      }
      if (out.rows.length > STUDENT_IMPORT.maxRows) throw new AppError(422, "TOO_MANY_ROWS", `The file has ${out.rows.length} students; the limit is ${STUDENT_IMPORT.maxRows} per import. Split it into smaller files`);
      const inputs = out.rows.map((r) => toInput(r.row, r.values, r.ocr));
      const rows = check(inputs, await knownIn(prisma, tenant.messId, phonesOf(inputs.map((i) => ({ ...i, phone: normalizeIndianPhone(i.phone) ?? i.phone })))));
      const counts = countsOf(rows);
      const notStored = NOT_STORED.filter((k) => rows.some((r) => r[k].trim() !== ""));
      deps.logger?.info({ messId: tenant.messId, bytes: data.length, format: out.format, method: out.method, ...counts, notes: out.notes.length, ms: Date.now() - started }, "Student import: preview");
      return { format: out.format, method: out.method, fileName, rows, notes: out.notes, counts, notStored, ...(out.columns?.length ? { columns: out.columns } : {}) };
    },

    async check(tenant, input) {
      const rows = check(input.rows, await knownIn(prisma, tenant.messId, phonesOf(input.rows)));
      return { rows, counts: countsOf(rows) };
    },

    async confirm(tenant, input, actor) {
      // Checked again from what was sent: a preview is never trusted, and the messwala may have edited rows.
      const rows = check(input.rows, await knownIn(prisma, tenant.messId, phonesOf(input.rows)));
      const ready = rows.filter((r) => r.status === "READY");
      const enrolled = ready.length ? await deps.students.importStudents(tenant, { rows: ready.map((r) => ({ line: r.row, name: r.name, phone: r.phone })) }, actor) : { results: [], totals: { enrolled: 0, skipped: 0, failed: 0 } };
      const byLine = new Map(enrolled.results.map((r) => [r.line, r]));
      const results = rows.map((r) => {
        const notStored = NOT_STORED.filter((k) => r[k].trim() !== "");
        if (r.status === "READY") {
          const e = byLine.get(r.row);
          return { row: r.row, name: r.name, outcome: e?.status ?? "FAILED", code: e?.code ?? "NOT_PROCESSED", message: e?.message ?? "Not processed", notStored: e?.status === "ENROLLED" ? notStored : [] };
        }
        const message = r.flags.find((f) => f.level !== "CHECK")?.message ?? r.flags[0]?.message ?? "Not imported";
        return { row: r.row, name: r.name, outcome: r.status === "NEEDS_FIX" || r.status === "NEEDS_REVIEW" ? ("FAILED" as const) : ("SKIPPED" as const), code: r.status, message, notStored: [] };
      });
      const count = (o: string) => results.filter((r) => r.outcome === o).length;
      deps.logger?.info({ messId: tenant.messId, rows: rows.length, enrolled: count("ENROLLED"), skipped: count("SKIPPED"), failed: count("FAILED") }, "Student import: confirmed");
      return { results, totals: { enrolled: count("ENROLLED"), skipped: count("SKIPPED"), failed: count("FAILED") }, notStored: NOT_STORED.filter((k) => results.some((r) => r.notStored.includes(k))) };
    },
  };
}
