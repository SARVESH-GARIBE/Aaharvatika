import { createHash } from "node:crypto";
import { DEMO_IMPORT, DEMO_IMPORT_CATEGORIES, DEMO_IMPORT_LIMITS, DEMO_IMPORT_MODULES, type DemoImportCategory, type DemoImportFile, type DemoImportModule, type DemoImportPreview, type DemoImportRequest, type DemoImportResult, type DemoImportStatus, type DemoRecordState } from "@aaharvatika/shared";
import type { PrismaClient } from "../../config/database.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { TenantContext } from "../../shared/http/request-context.js";
import { recordAudit } from "../audit/audit.service.js";
import { readMessToday, type BillingOptions } from "../billing/billing-tx.js";
import type { LedgerService } from "../billing/ledger.service.js";
import type { ExpenseService } from "../expenses/expense.service.js";
import type { InventoryService } from "../inventory/inventory.service.js";
import type { MealTypeService } from "../menus/meal-type.service.js";
import type { TemplateService } from "../menus/template.service.js";
import type { Actor } from "../mess/mess.service.js";
import type { StudentService } from "../students/student.service.js";
import { parseCanonical } from "./csv-bundle.js";
import { canonicalTables, classify, describeFiles, FIELDS, readTables, uploadsOf } from "./upload-tables.js";
import { parseDemoRows } from "./demo-import.parser.js";
import { validateDemo, type Issue, type Validated } from "./demo-import.validate.js";
import { readPdfRows } from "./pdf-text.js";

export interface DemoImportDeps {
  /** Messes the operator has listed (DEMO_IMPORT_MESS_IDS). Empty: the feature is off. Nothing in the app can add to it. */
  demoMessIds: readonly string[];
  students: StudentService;
  ledger: LedgerService;
  expenses: ExpenseService;
  inventory: InventoryService;
  mealTypes: MealTypeService;
  templates: TemplateService;
  options?: BillingOptions;
}

const TEMPLATE_NAME = "Annapurna weekly menu (demo import)";
const MARK = "Demo import ";
const MEAL_KEYS = ["BREAKFAST", "LUNCH", "DINNER"] as const;
const chargeKey = (period: string, id: string) => `demo-import:${period}:charge:${id}`;
const payKey = (period: string, id: string) => `demo-import:${period}:pay:${id}`;
const dbDate = (d: string) => new Date(`${d}T00:00:00.000Z`);
const empty = () => Object.fromEntries(DEMO_IMPORT_MODULES.map((m) => [m, { found: 0, new: 0, duplicates: 0, errors: 0 }])) as DemoImportPreview["counts"];

/** One analysis = the PDF read, validated, and compared with what the mess already holds. Computed fresh on every call. */
interface Analysis {
  preview: DemoImportPreview;
  validated: Validated;
  today: string;
  /** What each record will do on confirm. */
  newStudents: Set<string>;
  existingMembers: Map<string, string>;
  chargeDone: Set<string>;
  payDone: Set<string>;
  newExpenses: Set<string>;
  inventoryPlan: Map<string, { itemId: string | null }>;
  menuNew: boolean;
  mealTypeIds: Record<(typeof MEAL_KEYS)[number], string> | null;
  newAttendance: { memberKey: string; date: string; status: "PRESENT" | "ABSENT" | "ON_LEAVE" }[];
  blocking: boolean;
  droppedStudents: Set<string>;
}

export function createDemoImportService(prisma: PrismaClient, deps: DemoImportDeps) {
  const options = deps.options ?? {};
  const running = new Set<string>();

  async function eligibility(tenant: TenantContext): Promise<{ enabled: boolean; eligible: boolean; why: string | null }> {
    if (deps.demoMessIds.length === 0) return { enabled: false, eligible: false, why: "Demo import is not switched on" };
    if (!deps.demoMessIds.includes(tenant.messId)) return { enabled: true, eligible: false, why: "This mess is not a demo mess" };
    if (tenant.role !== "MESSWALA") return { enabled: true, eligible: false, why: "Only the messwala can import demo data" };
    const mess = await prisma.mess.findUnique({ where: { id: tenant.messId }, select: { status: true } });
    if (mess?.status === "SUSPENDED" || !mess) return { enabled: true, eligible: false, why: "The demo mess is not active" };
    // Imported people carry fictional numbers that cannot receive anything, and no message, payment link or UPI request is
    // created. A saved UPI account is still refused: a demo mess should not hold a real payee.
    if ((await prisma.messUpiAccount.count({ where: { messId: tenant.messId } })) > 0) return { enabled: true, eligible: false, why: "This mess has a UPI account saved, so it cannot receive demo data" };
    return { enabled: true, eligible: true, why: null };
  }
  async function require(tenant: TenantContext): Promise<void> {
    const e = await eligibility(tenant);
    if (!e.enabled) throw new AppError(404, "DEMO_IMPORT_DISABLED", "Demo import is not available");
    if (!e.eligible) throw new AppError(403, "NOT_A_DEMO_MESS", e.why ?? "This mess cannot receive demo data");
  }

  async function analyse(tenant: TenantContext, request: DemoImportRequest): Promise<{ a: Analysis; sha256: string }> {
    const uploads = uploadsOf(request, DEMO_IMPORT_LIMITS.maxTotalBytes);
    const pdf = uploads.length === 1 && uploads[0]!.format === "pdf" ? uploads[0]! : null;
    if (!pdf && uploads.some((u) => u.format === "pdf")) throw new AppError(422, "PDF_ALONE", "A PDF is imported on its own. Remove it, or remove the other files");
    if (pdf && pdf.data.length > DEMO_IMPORT.maxPdfBytes) throw new AppError(413, "PDF_TOO_LARGE", "The PDF is larger than 2 MB");
    const sha256 = createHash("sha256").update(uploads.map((u) => u.sha256).join(",")).digest("hex");
    const extra: Issue[] = [];
    let parsed: ReturnType<typeof parseDemoRows>;
    let files: DemoImportFile[];
    if (pdf) {
      parsed = parseDemoRows(await readPdfRows(pdf.data));
      files = [{ name: pdf.name, format: "pdf", sizeBytes: pdf.data.length, duplicateOf: null, tables: [] }];
    } else {
      const { tables, byFile, notes } = readTables(uploads);
      const classified = classify(tables, request.mapping);
      const found = canonicalTables(classified);
      files = describeFiles(uploads, byFile, classified);
      for (const f of files) if (f.duplicateOf) extra.push({ severity: "WARNING", module: "file", ref: null, message: `${f.name} is the same file as ${f.duplicateOf}; it is counted once` });
      for (const w of [...notes, ...found.warnings]) extra.push({ severity: "WARNING", module: "file", ref: null, message: w });
      for (const m of found.problems) extra.push({ severity: "ERROR", module: "file", ref: null, message: m });
      const header = (c: DemoImportCategory) => [FIELDS[c].map((f) => f.field)];
      parsed = parseCanonical(Object.fromEntries(DEMO_IMPORT_CATEGORIES.map((c) => [c, found.lines[c] ?? header(c)])) as Parameters<typeof parseCanonical>[0]);
      // A CSV bundle names no mess of its own: it is for the mess that is selected.
      parsed.meta.messName = (await prisma.mess.findUniqueOrThrow({ where: { id: tenant.messId }, select: { name: true } })).name;
    }
    const { businessDate: today } = await readMessToday(prisma, tenant.messId, options);
    const v = validateDemo(parsed, today, tenant.messId);
    const messId = tenant.messId;
    const issues: Issue[] = [...extra, ...v.issues];
    const zip = !pdf;

    // What the mess already holds.
    const members = await prisma.messMember.findMany({ where: { messId, role: "STUDENT", user: { phone: { in: v.students.map((s) => s.phone) } } }, select: { id: true, user: { select: { phone: true } } } });
    const existingMembers = new Map(members.map((m) => [m.user.phone ?? "", m.id]));
    const keys = v.students.flatMap((s) => [chargeKey(v.periodKey, s.id), payKey(v.periodKey, s.id)]);
    const [entries, payments, notes, items, templates, mealTypes] = await Promise.all([
      prisma.ledgerEntry.findMany({ where: { messId, idempotencyKey: { in: keys } }, select: { idempotencyKey: true } }),
      prisma.payment.findMany({ where: { messId, idempotencyKey: { in: keys } }, select: { idempotencyKey: true } }),
      prisma.expense.findMany({ where: { messId, notes: { startsWith: MARK } }, select: { notes: true } }),
      prisma.inventoryItem.findMany({ where: { messId }, select: { id: true, name: true, _count: { select: { movements: true } } } }),
      deps.templates.list(tenant, { includeArchived: true }),
      deps.mealTypes.list(tenant, { includeArchived: false }),
    ]);
    const chargeDone = new Set(entries.map((e) => e.idempotencyKey ?? ""));
    const payDone = new Set(payments.map((p) => p.idempotencyKey ?? ""));
    const doneExpenses = new Set(notes.map((n) => (n.notes ?? "").slice(MARK.length).trim()));
    const itemByName = new Map(items.map((i) => [i.name.toLowerCase(), i]));
    const menuExists = templates.items.some((t) => t.name === TEMPLATE_NAME);
    const typeIds = MEAL_KEYS.map((k) => mealTypes.items.find((t) => t.defaultKey === k)?.id);
    const mealTypeIds = typeIds.every(Boolean) ? ({ BREAKFAST: typeIds[0]!, LUNCH: typeIds[1]!, DINNER: typeIds[2]! } as Analysis["mealTypeIds"]) : null;
    if (!mealTypeIds && v.menus.length) issues.push({ severity: "ERROR", module: "menus", ref: null, message: "The mess has no Breakfast, Lunch and Dinner meal types, so the weekly menu cannot be placed" });

    const counts = empty();
    const bump = (m: DemoImportModule, state: DemoRecordState, n = 1) => {
      counts[m].found += n;
      if (state === "NEW") counts[m].new += n;
      else if (state === "DUPLICATE") counts[m].duplicates += n;
      else counts[m].errors += n;
    };
    const droppedStudents = new Set(v.students.filter((s) => s.errors.length).map((s) => s.id));
    for (const id of droppedStudents) if (request.skipInvalid) issues.push({ severity: "WARNING", module: "students", ref: id, message: `${id}: left out, together with its payment and attendance` });

    if (v.students.some((x) => !x.errors.length && !existingMembers.has(x.phone))) {
      issues.push({ severity: "WARNING", module: "students", ref: null, message: "This dataset has no mobile numbers. The app needs one per student, so each new student gets a fictional placeholder number that cannot receive messages" });
    }
    const newStudents = new Set<string>();
    const studentRows = v.students.map((s) => {
      const state: DemoRecordState = s.errors.length ? "ERROR" : existingMembers.has(s.phone) ? "DUPLICATE" : "NEW";
      if (state === "NEW") newStudents.add(s.id);
      bump("students", state);
      return { id: s.id, name: s.name, joinedOn: s.joinedOn, plan: s.plan, paymentStatus: s.paymentStatus, state };
    });

    const paymentRows = v.payments.map((p) => {
      const ck = chargeKey(v.periodKey, p.studentId);
      const pk = payKey(v.periodKey, p.studentId);
      const state: DemoRecordState = p.errors.length ? "ERROR" : chargeDone.has(ck) && (p.paidPaise === 0 || payDone.has(pk)) ? "DUPLICATE" : "NEW";
      bump("payments", state);
      return { studentId: p.studentId, name: p.name, chargePaise: p.chargePaise, paidPaise: p.paidPaise, state };
    });

    const newAttendance: Analysis["newAttendance"] = [];
    const existingAtt = existingMembers.size
      ? await prisma.studentAttendance.findMany({ where: { messId, memberId: { in: [...existingMembers.values()] } }, select: { memberId: true, date: true } })
      : [];
    const haveAtt = new Set(existingAtt.map((r) => `${r.memberId}|${r.date.toISOString().slice(0, 10)}`));
    const attendanceRows = v.attendance.map((row) => {
      const student = v.students.find((s) => s.id === row.studentId);
      const memberId = student ? existingMembers.get(student.phone) : undefined;
      let present = 0, absent = 0, leave = 0, future = 0, fresh = 0, dup = 0;
      const rowBad = row.errors.length > 0 || (student?.errors.length ?? 0) > 0;
      for (const d of row.days) {
        if (d.status === "PRESENT") present += 1; else if (d.status === "ABSENT") absent += 1; else leave += 1;
        if (d.date > today) future += 1;
      }
      for (const d of row.days) {
        if (rowBad) continue;
        if (d.date > today && !request.includeFutureAttendance) continue;
        if (memberId && haveAtt.has(`${memberId}|${d.date}`)) dup += 1;
        else {
          fresh += 1;
          newAttendance.push({ memberKey: row.studentId, date: d.date, status: d.status });
        }
      }
      const state: DemoRecordState = rowBad ? "ERROR" : fresh === 0 ? "DUPLICATE" : "NEW";
      counts.attendance.found += row.days.length;
      counts.attendance.new += fresh;
      counts.attendance.duplicates += dup;
      if (rowBad) counts.attendance.errors += row.days.length;
      return { studentId: row.studentId, name: row.name, days: row.letters, present, absent, leave, future, state };
    });
    const futureCells = attendanceRows.reduce((n, r) => n + r.future, 0);
    if (futureCells) issues.push({ severity: "WARNING", module: "attendance", ref: null, message: request.includeFutureAttendance ? `${futureCells} attendance cells are dated after today (${today}); they are stored with the dates in the file` : `${futureCells} attendance cells are dated after today (${today}) and will be left out, because you chose not to include them` });

    const menuRows = v.menus.map((m) => {
      const state: DemoRecordState = m.errors.length || !mealTypeIds ? "ERROR" : menuExists ? "DUPLICATE" : "NEW";
      bump("menus", state);
      return { day: m.day, breakfast: m.breakfast.join(", "), lunch: m.lunch.join(", "), dinner: m.dinner.join(", "), state };
    });
    const newExpenses = new Set<string>();
    const expenseRows = v.expenses.map((x) => {
      const state: DemoRecordState = x.errors.length ? "ERROR" : doneExpenses.has(x.id) ? "DUPLICATE" : "NEW";
      if (state === "NEW") newExpenses.add(x.id);
      bump("expenses", state);
      return { id: x.id, description: x.description, category: x.categoryText, amountPaise: x.amountPaise, date: x.date, state };
    });
    const inventoryPlan = new Map<string, { itemId: string | null }>();
    const inventoryRows = v.inventory.map((i) => {
      const have = itemByName.get(i.item.toLowerCase());
      // An item left empty by an interrupted import is completed, not skipped.
      const state: DemoRecordState = i.errors.length ? "ERROR" : have && have._count.movements > 0 ? "DUPLICATE" : "NEW";
      if (state === "NEW") inventoryPlan.set(i.id, { itemId: have?.id ?? null });
      bump("inventory", state);
      return { id: i.id, item: i.item, quantity: i.quantity, unit: i.unitText, minimum: i.minimum, expiresOn: i.expiresOn, alert: i.alert, state };
    });

    // Fees and payments post to the open billing month; opening one is a billing decision, so it is asked for, not done.
    if (paymentRows.some((r) => r.state === "NEW")) {
      // Fees belong to the PDF's own month, so that month's cycle must be open (it may be ahead of today).
      const open = await prisma.billingCycle.findFirst({ where: { messId, state: "OPEN", periodStart: dbDate(v.periodStart), periodEnd: { gte: dbDate(today) } }, select: { id: true } });
      if (!open) issues.push({ severity: "ERROR", module: "payments", ref: null, message: `The billing month ${v.period} is not open. Open it under Billing first, then import again` });
    }
    const errors = issues.filter((i) => i.severity === "ERROR");
    // Record-level errors can be left out; file-level and reconciliation errors cannot (nothing says what is missing).
    const blocking = errors.some((i) => i.ref === null) || (!request.skipInvalid && errors.length > 0);
    const totalNew = DEMO_IMPORT_MODULES.reduce((n, m) => n + counts[m].new, 0);
    const preview: DemoImportPreview = {
      sha256,
      source: zip ? "files" : "pdf",
      files,
      totals: { feesDuePaise: v.payments.reduce((n, p) => n + p.chargePaise, 0), collectedPaise: v.payments.reduce((n, p) => n + p.paidPaise, 0), pendingPaise: v.payments.reduce((n, p) => n + p.chargePaise - p.paidPaise, 0), expensesPaise: v.expenses.reduce((n, x) => n + x.amountPaise, 0) },
      pdf: { messName: v.messName, period: v.period, month: v.periodKey, monthlyFeePaise: v.monthlyFeePaise },
      target: { messId, messName: (await prisma.mess.findUniqueOrThrow({ where: { id: messId }, select: { name: true } })).name },
      counts,
      students: studentRows, attendance: attendanceRows, payments: paymentRows, menus: menuRows, expenses: expenseRows, inventory: inventoryRows,
      issues,
      canImport: !blocking && totalNew > 0,
      nothingNew: totalNew === 0,
    };
    return { sha256, a: { preview, validated: v, today, newStudents, existingMembers, chargeDone, payDone, newExpenses, inventoryPlan, menuNew: !menuExists, mealTypeIds, newAttendance, blocking, droppedStudents } };
  }

  /** All the attendance rows go in together or not at all. Exported for its own test. */
  async function writeAttendance(tx: Prisma.TransactionClient, rows: { messId: string; memberId: string; date: string; status: "PRESENT" | "ABSENT" | "ON_LEAVE"; createdBy: string }[]): Promise<number> {
    const r = await tx.studentAttendance.createMany({ data: rows.map((x) => ({ ...x, date: dbDate(x.date) })), skipDuplicates: true });
    return r.count;
  }

  return {
    writeAttendance,

    async status(tenant: TenantContext): Promise<DemoImportStatus> {
      const e = await eligibility(tenant);
      return { enabled: e.enabled, eligible: e.eligible };
    },

    async preview(tenant: TenantContext, request: DemoImportRequest): Promise<DemoImportPreview> {
      await require(tenant);
      return (await analyse(tenant, request)).a.preview;
    },

    async confirm(tenant: TenantContext, request: DemoImportRequest, actor: Actor): Promise<DemoImportResult> {
      await require(tenant);
      if (running.has(tenant.messId)) throw new AppError(409, "DEMO_IMPORT_RUNNING", "An import is already running for this mess");
      running.add(tenant.messId);
      try {
        const { a, sha256 } = await analyse(tenant, request);
        if (a.blocking) throw new AppError(422, "DEMO_IMPORT_INVALID", "The PDF has errors. Fix them, or choose to leave the invalid rows out", { issues: a.preview.issues.filter((i) => i.severity === "ERROR").slice(0, 50) });
        if (a.preview.nothingNew) throw new AppError(409, "DEMO_IMPORT_NOTHING_NEW", "Every record in this PDF is already in the mess");
        const v = a.validated;
        const messId = tenant.messId;
        const result: DemoImportResult = { imported: Object.fromEntries(DEMO_IMPORT_MODULES.map((m) => [m, { created: 0, skipped: 0 }])) as DemoImportResult["imported"], issues: a.preview.issues };
        const imp = result.imported;

        // 1. Students, through the ordinary enrolment (same rules and audit). Nothing is sent: no WhatsApp number is connected.
        const memberOf = new Map<string, string>();
        for (const s of v.students.filter((x) => !x.errors.length)) {
          const known = a.existingMembers.get(s.phone);
          if (known) {
            memberOf.set(s.id, known);
            imp.students.skipped += 1;
            continue;
          }
          const enrolled = await deps.students.enroll(tenant, { name: s.name, phone: s.phone }, actor);
          memberOf.set(s.id, enrolled.id);
          imp.students.created += 1;
        }
        imp.students.skipped += v.students.filter((x) => x.errors.length).length;

        // 2. Fees and payments as simulated ledger entries (cash, marked as demo). Idempotent by key; no gateway or UPI call.
        const receivedOn = v.periodStart < a.today ? v.periodStart : a.today;
        for (const p of v.payments.filter((x) => !x.errors.length)) {
          const memberId = memberOf.get(p.studentId)!;
          const ck = chargeKey(v.periodKey, p.studentId);
          const pk = payKey(v.periodKey, p.studentId);
          let created = false;
          if (!a.chargeDone.has(ck)) {
            await deps.ledger.recordAdjustment(tenant, memberId, ck, { amountPaise: p.chargePaise, reason: `Monthly fee ${v.period} (demo import)` }, actor, v.periodKey);
            created = true;
          }
          if (p.paidPaise > 0 && !a.payDone.has(pk)) {
            await deps.ledger.recordPayment(tenant, memberId, pk, { amountPaise: p.paidPaise, method: "CASH", reference: "Demo import (simulated)", receivedOn }, actor, v.periodKey);
            created = true;
          }
          imp.payments[created ? "created" : "skipped"] += 1;
        }
        imp.payments.skipped += v.payments.filter((x) => x.errors.length).length;

        // 3. Expenses, through the expense service. The PDF gives no vendor or payment method: the description is the vendor and cash is assumed.
        for (const x of v.expenses) {
          if (x.errors.length || !a.newExpenses.has(x.id)) {
            imp.expenses.skipped += 1;
            continue;
          }
          await deps.expenses.create(tenant, { vendor: x.description, spentOn: x.date, category: x.category, paymentMethod: "CASH", currency: "INR", invoiceNumber: null, gstin: null, taxPaise: 0, totalPaise: x.amountPaise, notes: `${MARK}${x.id}`, lines: [], acknowledgeTotalMismatch: false, allowDuplicate: true, receiptId: null }, actor, true);
          imp.expenses.created += 1;
        }

        // 4. Inventory: the item, then its opening stock with the expiry date. Alerts are calculated by the app.
        for (const i of v.inventory) {
          const plan = a.inventoryPlan.get(i.id);
          if (i.errors.length || !plan) {
            imp.inventory.skipped += 1;
            continue;
          }
          const itemId = plan.itemId ?? (await deps.inventory.create(tenant, { name: i.item, unit: i.unit, lowStockLevel: i.minimum }, actor)).id;
          await deps.inventory.record(tenant, itemId, { kind: "STOCK_IN", quantity: i.quantity, occurredOn: a.today, expiresOn: i.expiresOn, reason: `${MARK}${i.id}` }, actor);
          imp.inventory.created += 1;
        }

        // 5. The weekly menu as one template (not published, not shared).
        if (a.menuNew && a.mealTypeIds && v.menus.length && !v.menus.some((m) => m.errors.length)) {
          const template = await deps.templates.create(tenant, { name: TEMPLATE_NAME, description: `Imported from the demo PDF (${v.period})` }, actor);
          await deps.templates.update(tenant, template.id, {
            name: template.name, description: template.description, expectedRevision: template.revision,
            meals: v.menus.flatMap((m) => ([["BREAKFAST", m.breakfast], ["LUNCH", m.lunch], ["DINNER", m.dinner]] as const).map(([k, names]) => ({ weekday: m.weekday, mealTypeId: a.mealTypeIds![k], note: null, items: names.map((name) => ({ name, description: null, note: null })) }))),
          }, actor);
          imp.menus.created = v.menus.length;
        } else imp.menus.skipped = v.menus.length;

        // 6. Attendance: one transaction, all or nothing.
        const rows = a.newAttendance.flatMap((r) => {
          const memberId = memberOf.get(r.memberKey);
          return memberId ? [{ messId, memberId, date: r.date, status: r.status, createdBy: actor.userId }] : [];
        });
        imp.attendance.created = await prisma.$transaction((tx) => writeAttendance(tx, rows));
        imp.attendance.skipped = a.preview.counts.attendance.found - imp.attendance.created;

        await recordAudit(prisma, { action: "demo_import.completed", actorUserId: actor.userId, messId, targetType: "mess", targetId: messId, metadata: { sha256, created: Object.fromEntries(DEMO_IMPORT_MODULES.map((m) => [m, imp[m].created])) }, ipAddress: actor.ipAddress });
        return result;
      } finally {
        running.delete(tenant.messId);
      }
    },
  };
}

export type DemoImportService = ReturnType<typeof createDemoImportService>;
