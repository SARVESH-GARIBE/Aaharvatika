import { normalizeIndianPhone, type StudentImportFieldKey } from "@aaharvatika/shared";

/** Header names (lower case, punctuation as underscores) that mean each field. Only an exact match counts; nothing is guessed from a partial match. */
export const ALIASES: Record<StudentImportFieldKey, string[]> = {
  name: ["name", "full_name", "student_name", "student", "name_of_student", "name_of_the_student", "candidate_name", "student_full_name"],
  phone: ["mobile", "mobile_number", "mobile_no", "mobile_no_", "phone", "phone_number", "phone_no", "contact", "contact_number", "contact_no", "whatsapp", "whatsapp_number", "student_mobile", "student_phone", "student_contact", "student_mobile_number"],
  email: ["email", "email_id", "e_mail", "email_address", "student_email"],
  guardianName: ["guardian_name", "parent_name", "parent", "guardian", "parents_name", "parent_guardian_name", "father_name", "mother_name", "name_of_parent", "name_of_guardian"],
  guardianPhone: ["guardian_mobile", "guardian_phone", "guardian_contact", "parent_mobile", "parent_phone", "parent_contact", "parent_guardian_mobile", "parent_guardian_phone", "parents_mobile", "father_mobile", "mother_mobile", "guardian_mobile_number", "parent_mobile_number"],
  joiningDate: ["joining_date", "join_date", "date_of_joining", "doj", "admission_date", "start_date", "joined_on", "date_joined"],
  mealPlan: ["meal_plan", "plan", "mess_plan", "plan_name", "package", "meal_package", "meals"],
  monthlyFee: ["monthly_fee", "monthly_fees", "fee", "fees", "monthly_charge", "monthly_amount", "amount", "mess_fee", "mess_fees", "monthly_mess_fee"],
  rollNumber: ["rollno", "rollnumber", "regno", "idno", "studentid", "roll_no", "roll_no_", "roll_number", "roll", "roll_num", "student_id", "id_no", "id", "reg_no", "registration_no", "registration_number", "enrollment_no", "enrolment_no", "admission_no", "admission_number", "student_no"],
  room: ["room", "room_no", "room_number", "hostel", "hostel_room", "hostel_details", "room_hostel", "block", "hostel_name", "room_details"],
};

export const FIELD_KEYS = Object.keys(ALIASES) as StudentImportFieldKey[];
export const normaliseHeader = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

/** The field a header names, or null. */
export function fieldOfHeader(header: string): StudentImportFieldKey | null {
  const n = normaliseHeader(header);
  if (!n) return null;
  return FIELD_KEYS.find((k) => ALIASES[k].includes(n)) ?? null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n: number) => String(n).padStart(2, "0");
const validYmd = (y: number, m: number, d: number) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
};

/** A date as YYYY-MM-DD, or null when it cannot be read with certainty. Day first for slashes (Indian convention); a 2-digit year is refused. */
export function parseDate(input: string): string | null {
  const s = input.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return validYmd(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) return validYmd(+m[3]!, +m[2]!, +m[1]!);
  m = /^(\d{1,2})[\s-]+([A-Za-z]{3})[a-z]*\.?,?[\s-]+(\d{4})$/.exec(s);
  if (m) {
    const mo = MONTHS.indexOf(m[2]!.toLowerCase());
    return mo >= 0 ? validYmd(+m[3]!, mo + 1, +m[1]!) : null;
  }
  m = /^(\d{5})$/.exec(s); // a spreadsheet date number (days since 1899-12-30)
  if (m && +m[1]! > 30000 && +m[1]! < 60000) {
    const d = new Date(Date.UTC(1899, 11, 30) + +m[1]! * 86_400_000);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  return null;
}

/** A fee in rupees as whole paise, or null. "₹3,500", "Rs. 3500.50" and "3500" are accepted; anything else is not guessed. */
export function parseFeePaise(input: string): number | null {
  const s = input.trim().replace(/^(?:₹|rs\.?|inr|[^\d\s.,]{1,2}\s+)\s*/i, "").replace(/,/g, "").replace(/\s*(?:\/-|\/month|per month|pm)$/i, "");
  const m = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(s);
  return m ? +m[1]! * 100 + (m[2] ? +m[2].padEnd(2, "0") : 0) : null;
}

export const EMAIL_PATTERN = /^[^\s@<>()[\]\\,;:]+@[^\s@<>()[\]\\,;:]+\.[A-Za-z]{2,}$/;

/** Phone numbers inside free text, in reading order. A run of 10 digits starting 6-9, with or without +91 and spacing. */
export function findPhones(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?<![\d])(?:\+?91[\s-]?)?([6-9]\d{4}[\s-]?\d{5})(?![\d])/g)) {
    const phone = normalizeIndianPhone(m[0]);
    if (phone) out.push(phone);
  }
  return out;
}

/**
 * How sure the OCR engine must be of a field before a person need not look at it. Same limits receipts use for the
 * same reason: a wrong digit is a wrong number, so fields made of digits are held to the higher one.
 */
export const DIGIT_FIELDS: readonly StudentImportFieldKey[] = ["phone", "guardianPhone", "joiningDate", "monthlyFee", "rollNumber"];
export const OCR_DIGIT_MIN = 70;
export const OCR_TEXT_MIN = 60;
export const ocrMinimum = (field: StudentImportFieldKey) => (DIGIT_FIELDS.includes(field) ? OCR_DIGIT_MIN : OCR_TEXT_MIN);

/** Letters an OCR engine commonly reads in place of digits. Used only to SUGGEST a reading, never to change a value. */
const LOOKALIKE: Record<string, string> = { O: "0", o: "0", D: "0", Q: "0", l: "1", I: "1", "|": "1", i: "1", Z: "2", z: "2", S: "5", s: "5", b: "6", G: "6", B: "8", g: "9", q: "9" };
export function digitsIfLookalikes(text: string): string | null {
  if (!/[A-Za-z|]/.test(text)) return null;
  const swapped = [...text].map((c) => LOOKALIKE[c] ?? c).join("");
  return /[A-Za-z|]/.test(swapped) ? null : swapped;
}
