/**
 * Checks parsed records against each other and against the clock. Pure. A record with an error is never written;
 * what depends on it (a payment or attendance row of a rejected student) is left out too, and says why.
 */
import { EXPENSE_LIMITS, formatQuantity, INVENTORY_LIMITS, isRealCalendarDate, parseQuantity, templateMealSchema, type DemoImportModule, type ExpenseCategory, type StockUnit } from "@aaharvatika/shared";
import { createHash } from "node:crypto";
import type { ParsedDemo } from "./demo-import.parser.js";

export const CATEGORY_MAP: Record<string, ExpenseCategory> = {
  groceries: "GROCERY", grains: "GROCERY", vegetables: "VEGETABLES", fruits: "VEGETABLES", dairy: "DAIRY", fuel: "GAS_FUEL", gas: "GAS_FUEL",
  utilities: "UTILITIES", maintenance: "MAINTENANCE", cleaning: "MAINTENANCE", staff: "SALARY",
};
export const UNIT_MAP: Record<string, StockUnit> = { kg: "KG", g: "GRAM", l: "LITRE", litre: "LITRE", ml: "MILLILITRE", pcs: "PIECE", packet: "PACKET" };
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const ATTENDANCE = { P: "PRESENT", A: "ABSENT", L: "ON_LEAVE" } as const;
const NAME = /^\p{L}[\p{L} .'-]{1,99}$/u;
const PLACEHOLDER_UUID = "00000000-0000-4000-8000-000000000000";
const EXPIRING_DAYS = 30;

export interface Issue { severity: "ERROR" | "WARNING"; module: DemoImportModule | "file"; ref: string | null; message: string }
export interface VStudent { id: string; name: string; joinedOn: string; plan: string; paymentStatus: string; feePaise: number; phone: string; errors: string[] }
export interface VAttendance { studentId: string; name: string; days: { date: string; status: "PRESENT" | "ABSENT" | "ON_LEAVE" }[]; letters: string; errors: string[] }
export interface VPayment { studentId: string; name: string; chargePaise: number; paidPaise: number; errors: string[] }
export interface VMenu { day: string; weekday: number; breakfast: string[]; lunch: string[]; dinner: string[]; errors: string[] }
export interface VExpense { id: string; description: string; category: ExpenseCategory; categoryText: string; amountPaise: number; date: string; errors: string[] }
export interface VInventory { id: string; item: string; unit: StockUnit; unitText: string; quantity: string; minimum: string; expiresOn: string; alert: "LOW_STOCK" | "EXPIRING_SOON" | "OK"; errors: string[] }

export interface Validated {
  messName: string;
  period: string;
  periodKey: string;
  periodStart: string;
  monthlyFeePaise: number;
  students: VStudent[];
  attendance: VAttendance[];
  payments: VPayment[];
  menus: VMenu[];
  expenses: VExpense[];
  inventory: VInventory[];
  issues: Issue[];
}

const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const validDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && isRealCalendarDate(d);
/**
 * A fictional number per mess and student: no Indian mobile starts with 0, so it can never reach a person, and the
 * mess takes part in it so two messes never share a student identity. Slots 100-999; the demo seed uses 000.
 */
export const studentPhone = (messId: string, id: string) => {
  const slot = 100 + (createHash("sha256").update(messId).digest().readUInt32BE(0) % 900);
  // The letter after "AV" (D, J, …) keeps two datasets that both number from 001 from sharing a person.
  const set = Math.max(0, (id.charCodeAt(2) || 68) - 68) * 1000;
  return `+910${slot}${String(set + Number(id.replace(/\D/g, ""))).padStart(6, "0")}`;
};

export function validateDemo(parsed: ParsedDemo, today: string, messId: string): Validated {
  const issues: Issue[] = parsed.problems.map((p) => ({ severity: "ERROR", module: p.module, ref: p.ref, message: p.message }));
  const flag = (module: DemoImportModule, ref: string, errors: string[], message: string) => {
    errors.push(message);
    issues.push({ severity: "ERROR", module, ref, message: `${ref}: ${message}` });
  };
  const warn = (module: DemoImportModule | "file", ref: string | null, message: string) => issues.push({ severity: "WARNING", module, ref, message: ref ? `${ref}: ${message}` : message });
  const error = (module: DemoImportModule | "file", message: string) => issues.push({ severity: "ERROR", module, ref: null, message });
  const { meta } = parsed;

  // The period decides which month the attendance columns and the fee belong to.
  const pm = /^([A-Za-z]+)\s+(\d{4})$/.exec(meta.period ?? "");
  const monthIndex = pm ? MONTHS.indexOf(pm[1]!.toLowerCase()) : -1;
  if (!pm || monthIndex < 0) error("file", `The period "${meta.period ?? ""}" is not a month and year such as "December 2026"`);
  const periodKey = pm && monthIndex >= 0 ? `${pm[2]}-${String(monthIndex + 1).padStart(2, "0")}` : "0000-00";
  const periodStart = `${periodKey}-01`;
  if (periodStart > today) warn("file", null, `${meta.period} has not started (today is ${today}). Attendance and expenses keep their PDF dates; fees are posted to today's open billing month and labelled ${meta.period}`);
  if (!meta.messName) error("file", "The demo mess name was not found in the summary");
  if (meta.monthlyFeePaise === null || meta.monthlyFeePaise <= 0) error("file", "The monthly fee was not found in the summary");
  const fee = meta.monthlyFeePaise ?? 0;

  // Students.
  const seen = new Set<string>();
  const students = parsed.students.map((s): VStudent => {
    const errors: string[] = [];
    const e = (m: string) => flag("students", s.id, errors, m);
    if (seen.has(s.id)) e("Student ID appears more than once");
    seen.add(s.id);
    if (!NAME.test(s.name)) e(`"${s.name}" is not a valid name`);
    if (!validDate(s.joinedOn)) e(`Joining date "${s.joinedOn}" is not a real date`);
    else if (s.joinedOn > today) e(`Joining date ${s.joinedOn} is in the future`);
    if (s.plan !== "Monthly") e(`Plan "${s.plan}" is not supported (only "Monthly")`);
    if (!["Paid", "Pending"].includes(s.paymentStatus)) e(`Payment status "${s.paymentStatus}" must be Paid or Pending`);
    if (s.feePaise === null || s.feePaise <= 0) e("Monthly fee is missing or not an amount");
    else if (s.feePaise !== fee) e(`Monthly fee differs from the PDF's ${fee / 100}`);
    if (s.recordedPaise !== null && s.paymentStatus === "Paid" && s.recordedPaise !== s.feePaise) e("Marked paid, but the amount recorded is not the monthly fee");
    if (s.recordedPaise !== null && s.paymentStatus === "Pending" && s.recordedPaise !== 0) e("Marked pending, but an amount is recorded");
    return { id: s.id, name: s.name, joinedOn: s.joinedOn, plan: s.plan, paymentStatus: s.paymentStatus, feePaise: s.feePaise ?? 0, phone: studentPhone(messId, s.id), errors };
  });
  if (meta.studentCount !== null && meta.studentCount !== parsed.students.length) error("students", `The summary says ${meta.studentCount} students but ${parsed.students.length} were read`);
  const byId = new Map(students.map((s) => [s.id, s]));

  // Payments: a monthly charge for every student, and a payment for those marked Paid.
  const payments = students.map((s): VPayment => ({ studentId: s.id, name: s.name, chargePaise: s.feePaise, paidPaise: s.paymentStatus === "Paid" ? s.feePaise : 0, errors: [...s.errors] }));
  const paid = payments.filter((p) => p.paidPaise > 0);
  const pending = students.filter((s) => s.paymentStatus === "Pending");
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  if (meta.expectedCollectionPaise !== null && meta.expectedCollectionPaise !== sum(payments.map((p) => p.chargePaise))) error("payments", "Fees to collect do not match the summary's expected collection");
  if (meta.collectedPaise !== null && (meta.collectedPaise !== sum(paid.map((p) => p.paidPaise)) || (meta.collectedCount !== null && meta.collectedCount !== paid.length))) error("payments", `Paid students and amounts do not match the summary (${meta.collectedCount ?? "?"} paid)`);
  if (meta.pendingPaise !== null && (meta.pendingPaise !== sum(pending.map((s) => s.feePaise)) || (meta.pendingCount !== null && meta.pendingCount !== pending.length))) error("payments", `Pending students and amounts do not match the summary (${meta.pendingCount ?? "?"} pending)`);

  // Attendance.
  const days = parsed.attendanceDays;
  if (days.length === 0 || days.some((d, i) => d !== i + 1)) error("attendance", "The attendance columns are not the days 1, 2, 3… in order");
  const attSeen = new Set<string>();
  const attendance = parsed.attendance.map((a): VAttendance => {
    const errors: string[] = [];
    const e = (m: string) => flag("attendance", a.studentId, errors, m);
    const student = byId.get(a.studentId);
    if (!student) e("This student is not in the student list");
    if (attSeen.has(a.studentId)) e("Attendance appears more than once for this student");
    attSeen.add(a.studentId);
    if (student && a.name && a.name !== student.name) e(`The name "${a.name}" differs from the student list ("${student.name}")`);
    if (a.codes.length !== days.length) e(`Found ${a.codes.length} day cells, expected ${days.length}`);
    const list: VAttendance["days"] = [];
    a.codes.forEach((code, i) => {
      const day = days[i] ?? i + 1;
      const date = `${periodKey}-${String(day).padStart(2, "0")}`;
      if (!(code in ATTENDANCE)) return e(`Day ${day}: "${code}" is not P, A or L`);
      if (!validDate(date)) return e(`Day ${day} does not exist in ${meta.period}`);
      if (student && validDate(student.joinedOn) && date < student.joinedOn && code === "P") return e(`Day ${day}: present before the joining date ${student.joinedOn}`);
      list.push({ date, status: ATTENDANCE[code as keyof typeof ATTENDANCE] });
    });
    return { studentId: a.studentId, name: student?.name ?? a.name, days: list, letters: a.codes.join(""), errors };
  });
  for (const s of students) if (!attSeen.has(s.id)) warn("attendance", s.id, "No attendance row in the PDF");

  // Menu: all seven weekdays, every meal with items, checked by the menu rules themselves.
  const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
  const daySeen = new Set<string>();
  const menus = parsed.menus.map((m): VMenu => {
    const errors: string[] = [];
    const e = (msg: string) => flag("menus", m.day, errors, msg);
    const weekday = WEEKDAYS.indexOf(m.day.toLowerCase()) + 1;
    if (daySeen.has(m.day.toLowerCase())) e("Day appears more than once");
    daySeen.add(m.day.toLowerCase());
    for (const [meal, items] of [["Breakfast", m.breakfast], ["Lunch", m.lunch], ["Dinner", m.dinner]] as const) {
      const r = templateMealSchema.safeParse({ weekday, mealTypeId: PLACEHOLDER_UUID, note: null, items: items.map((name) => ({ name, description: null, note: null })) });
      if (!r.success) e(`${meal}: ${r.error.issues[0]?.message ?? "invalid"}`);
    }
    return { day: m.day, weekday, breakfast: m.breakfast, lunch: m.lunch, dinner: m.dinner, errors };
  });
  for (const d of WEEKDAYS) if (!daySeen.has(d)) error("menus", `The weekly menu has no ${d[0]!.toUpperCase()}${d.slice(1)}`);

  // Expenses.
  const expSeen = new Set<string>();
  let futureExpenses = 0;
  const expenses = parsed.expenses.map((x): VExpense => {
    const errors: string[] = [];
    const e = (m: string) => flag("expenses", x.id, errors, m);
    if (expSeen.has(x.id)) e("Expense ID appears more than once");
    expSeen.add(x.id);
    if (!x.description || x.description.length > 120) e("Description is missing or longer than 120 characters");
    const category = CATEGORY_MAP[x.category.toLowerCase()];
    if (!category) e(`Category "${x.category}" is not one the app has`);
    if (x.amountPaise === null || x.amountPaise <= 0 || x.amountPaise > EXPENSE_LIMITS.maxPaise) e("Amount is missing, zero or too large");
    if (!validDate(x.date)) e(`Date "${x.date}" is not a real date`);
    else if (x.date > today && x.date.slice(0, 7) !== periodKey) e(`Date ${x.date} is in the future and outside ${meta.period}`);
    else if (x.date > today) futureExpenses += 1;
    if (validDate(x.date) && x.date.slice(0, 7) !== periodKey) warn("expenses", x.id, `dated ${x.date}, outside ${meta.period}`);
    return { id: x.id, description: x.description, category: category ?? "OTHER", categoryText: x.category, amountPaise: x.amountPaise ?? 0, date: x.date, errors };
  });
  if (futureExpenses) warn("expenses", null, `${futureExpenses} expenses are dated after today (${today}); they are stored with the dates in the PDF`);
  if (meta.expenseTotalPaise !== null && meta.expenseTotalPaise !== sum(parsed.expenses.map((x) => x.amountPaise ?? 0))) error("expenses", "The expenses do not add up to the summary's expense total");

  // Inventory. The PDF's own status is only illustrative; the alert shown is calculated from the figures.
  const invSeen = new Set<string>();
  const inventory = parsed.inventory.map((i): VInventory => {
    const errors: string[] = [];
    const e = (m: string) => flag("inventory", i.id, errors, m);
    if (invSeen.has(i.id)) e("Inventory ID appears more than once");
    invSeen.add(i.id);
    if (!i.item || i.item.length > 80) e("Item name is missing or longer than 80 characters");
    const unit = UNIT_MAP[i.unit.toLowerCase()];
    if (!unit) e(`Unit "${i.unit}" is not supported`);
    const qty = parseQuantity(i.quantity);
    const min = parseQuantity(i.minimum);
    if (qty === null || qty <= 0 || qty > INVENTORY_LIMITS.maxQuantity * 1000) e(`Quantity "${i.quantity}" is not a positive number`);
    if (min === null) e(`Minimum level "${i.minimum}" is not a number`);
    if (!validDate(i.expiresOn)) e(`Expiry date "${i.expiresOn}" is not a real date`);
    const low = qty !== null && min !== null && qty <= min;
    const expiring = validDate(i.expiresOn) && i.expiresOn <= addDays(today, EXPIRING_DAYS);
    const alert = low ? "LOW_STOCK" : expiring ? "EXPIRING_SOON" : "OK";
    const claimed = i.status.toUpperCase().replace(/\s+/g, "_");
    if (!errors.length && i.status && claimed !== alert) warn("inventory", i.id, `The PDF says ${i.status}; the app calculates ${alert.replace("_", " ").toLowerCase()} from quantity ${i.quantity}, minimum ${i.minimum} and expiry ${i.expiresOn}, and uses that.`);
    return { id: i.id, item: i.item, unit: unit ?? "KG", unitText: i.unit, quantity: qty === null ? i.quantity : formatQuantity(qty), minimum: min === null ? i.minimum : formatQuantity(min), expiresOn: i.expiresOn, alert, errors };
  });

  // The PDF's own statement of how many records it holds: a row lost in reading would show here.
  const found = { students: students.length, attendance: attendance.reduce((n, a) => n + a.days.length, 0), payments: payments.length, menus: menus.length, expenses: expenses.length, inventory: inventory.length };
  for (const [module, want] of Object.entries(meta.expectedCounts ?? {})) {
    if (found[module as keyof typeof found] !== want) error(module as DemoImportModule, `The PDF says it holds ${want} ${module} records but ${found[module as keyof typeof found]} were read`);
  }

  return { messName: meta.messName ?? "", period: meta.period ?? "", periodKey, periodStart, monthlyFeePaise: fee, students, attendance, payments, menus, expenses, inventory, issues };
}
