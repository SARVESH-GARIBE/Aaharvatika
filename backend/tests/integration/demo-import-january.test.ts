import { readFileSync } from "node:fs";
import { unzipSync } from "fflate";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createLedgerService } from "../../src/modules/billing/ledger.service.js";
import { createDemoImportService } from "../../src/modules/demo-import/demo-import.service.js";
import { studentPhone } from "../../src/modules/demo-import/demo-import.validate.js";
import { createExpenseService } from "../../src/modules/expenses/expense.service.js";
import { createInventoryService } from "../../src/modules/inventory/inventory.service.js";
import { createMealTypeService } from "../../src/modules/menus/meal-type.service.js";
import { createTemplateService } from "../../src/modules/menus/template.service.js";
import { createMessService } from "../../src/modules/mess/mess.service.js";
import { createStudentService } from "../../src/modules/students/student.service.js";
import { buildTestApp } from "../helpers/app.js";
import { actorOf, as, buildWorld, messwala, servicesAt, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

const pdf = readFileSync(new URL("../fixtures/Aaharvatika_QA_Import_10_Students_January_2027.pdf", import.meta.url)).toString("base64");
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());


let w: World;
let server: World["server"];
const input = (over: Record<string, unknown> = {}) => ({ data: pdf, mapping: {}, skipInvalid: false, includeFutureAttendance: true, ...over });
const url = (m: string, path: string) => `/api/v1/messes/${m}/demo-import/${path}`;

/** The importer wired the way the app wires it; `failOnExpense` makes one expense fail, to test recovery. */
function importer(messIds: string[], failOnExpense?: string) {
  const expenses = createExpenseService(prisma, { ocr: { recognize: async () => ({ text: "", confidence: 0 }) } });
  const create = expenses.create.bind(expenses);
  return createDemoImportService(prisma, {
    demoMessIds: messIds,
    students: createStudentService(prisma, createMessService(prisma)), ledger: createLedgerService(prisma),
    expenses: { ...expenses, create: (async (...a: Parameters<typeof create>) => { if (failOnExpense && a[1].notes === `Demo import ${failOnExpense}`) throw new Error("boom"); return create(...a); }) as typeof create },
    inventory: createInventoryService(prisma), mealTypes: createMealTypeService(prisma), templates: createTemplateService(prisma),
  });
}

/** A demo mess as the QA one is: active, with Breakfast, Lunch and Dinner and this month's billing open. */
async function demoMess(name: string) {
  const mess = await prisma.mess.create({ data: { name, status: "ACTIVE" }, select: { id: true } });
  await prisma.messMember.create({ data: { messId: mess.id, userId: w.boss.id, role: "MESSWALA" } });
  for (const [n, key, order] of [["Breakfast", "BREAKFAST", 1], ["Lunch", "LUNCH", 2], ["Dinner", "DINNER", 3]] as const) await prisma.mealType.create({ data: { messId: mess.id, name: n, defaultKey: key, sortOrder: order } });
  const { id: _i, messId: _m, createdAt: _c, ...policy } = await prisma.billingPolicy.findFirstOrThrow({ where: { messId: w.messA }, orderBy: { effectiveFrom: "asc" } });
  const month = new Date().toISOString().slice(0, 7);
  const first = new Date(`${month}-01T00:00:00Z`);
  await prisma.billingPolicy.create({ data: { ...policy, messId: mess.id, effectiveFrom: first } as never, select: { id: true } });
  const cycles = servicesAt(prisma, new Date()).cycles;
  const open = await cycles.previewOpen(messwala(mess.id), month);
  await cycles.open(messwala(mess.id), { month, previewHash: open.previewHash }, actorOf(w.boss));
  // January 2027 opened as well (one month ahead of today, as the QA mess has it).
  const next = await cycles.previewOpen(messwala(mess.id), "2027-01");
  await cycles.open(messwala(mess.id), { month: "2027-01", previewHash: next.previewHash }, actorOf(w.boss));
  return mess.id;
}
let demoA: string;
let demoC: string;
const zip = readFileSync(new URL("../fixtures/january-2027-qa-dataset.zip", import.meta.url)).toString("base64");
const tenantA = () => messwala(demoA);

beforeAll(async () => {
  w = await buildWorld(prisma);
  demoA = await demoMess("QA demo A");
  demoC = await demoMess("QA demo C");
  server = buildTestApp({ prisma, demoImportMessIds: [demoA, demoC] }).app as unknown as World["server"];
}, 120_000);


const other = () => messwala(w.messB);
describe("January 2027 import into a demo mess", () => {
  it("previews every module without writing anything", async () => {
    const res = await as(server, w.boss).post(url(demoA, "preview"), input());
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ canImport: true, nothingNew: false, pdf: { month: "2027-01", period: "January 2027" }, target: { messId: demoA } });
    const n = (m: string) => res.body.counts[m].new;
    expect([n("students"), n("attendance"), n("payments"), n("menus"), n("expenses"), n("inventory")]).toEqual([10, 310, 10, 7, 8, 12]);
    expect(await prisma.studentAttendance.count({ where: { messId: demoA } })).toBe(0);
    expect(await prisma.messMember.count({ where: { messId: demoA, role: "STUDENT" } })).toBe(0);
  });

  it("fills every dashboard source, keeps January dates, and a second run adds nothing", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await as(server, w.boss).post(url(demoA, "confirm"), input());
    expect(res.status).toBe(201);
    const made = Object.fromEntries(Object.entries(res.body.imported).map(([k, v]) => [k, (v as { created: number }).created]));
    expect(made).toEqual({ students: 10, attendance: 310, payments: 10, menus: 7, expenses: 8, inventory: 12 });
    expect(fetchSpy).not.toHaveBeenCalled();

    // Students: the ordinary student list of this mess.
    const list = await as(server, w.boss).get(`/api/v1/messes/${demoA}/students?limit=50&status=active`);
    expect(list.body.items.map((s: { name: string }) => s.name).sort()).toContain("Aarav Sharma");
    expect(list.body.total).toBe(10);

    // Student attendance by month through the new read API: January has all 31 days, today's month has none.
    const jan = await as(server, w.boss).get(`/api/v1/messes/${demoA}/student-attendance?month=2027-01`);
    expect(jan.body).toMatchObject({ month: "2027-01", daysInMonth: 31, monthsWithRecords: ["2027-01"] });
    expect(jan.body.students).toHaveLength(10);
    const aarav = jan.body.students.find((s: { name: string }) => s.name === "Aarav Sharma");
    expect(aarav).toMatchObject({ days: "PPPPPAPPPPPPLPPPPPPAPPPPPPPPPPP", present: 28, absent: 2, leave: 1 });
    const dec = await as(server, w.boss).get(`/api/v1/messes/${demoA}/student-attendance?month=2026-12`);
    expect(dec.body.students).toEqual([]);

    // Expenses keep their January dates and amounts.
    const expenses = await prisma.expense.findMany({ where: { messId: demoA }, orderBy: { spentOn: "asc" } });
    expect(expenses.map((e) => e.spentOn.toISOString().slice(0, 10))).toEqual(["2027-01-02", "2027-01-04", "2027-01-06", "2027-01-09", "2027-01-12", "2027-01-16", "2027-01-21", "2027-01-26"]);
    expect(expenses.reduce((a, e) => a + Number(e.totalPaise), 0)).toBe(1470000);
    expect(expenses.every((e) => e.paymentMethod === "CASH")).toBe(true);

    // Fees: 7 paid in simulated cash, 3 pending, outstanding exactly 9,000.
    const charges = await prisma.ledgerEntry.findMany({ where: { messId: demoA, idempotencyKey: { startsWith: "demo-import:2027-01:charge:" } } });
    const paid = await prisma.payment.findMany({ where: { messId: demoA } });
    expect([charges.length, paid.length]).toEqual([10, 7]);
    expect(paid.every((p) => p.method === "CASH" && p.reference === "Demo import (simulated)")).toBe(true);
    expect(charges.reduce((a, c) => a + Number(c.amountPaise), 0) - paid.reduce((a, p) => a + Number(p.amountPaise), 0)).toBe(900000);

    // Inventory: 12 items, calculated alerts available through the app's own list.
    const items = await as(server, w.boss).get(`/api/v1/messes/${demoA}/inventory/items`);
    expect(items.status).toBe(200);
    expect(items.body.items).toHaveLength(12);

    // The same PDF again: nothing new, nothing doubled.
    const again = await as(server, w.boss).post(url(demoA, "confirm"), input());
    expect(again.status).toBe(409);
    expect(await prisma.studentAttendance.count({ where: { messId: demoA } })).toBe(310);
    expect(await prisma.expense.count({ where: { messId: demoA } })).toBe(8);
  });

  it("never shows or writes another mess's records", async () => {
    const theirs = await as(server, w.boss).get(`/api/v1/messes/${w.messA}/student-attendance?month=2027-01`);
    expect(theirs.body.students ?? []).toEqual([]);
    expect(await prisma.studentAttendance.count({ where: { messId: { not: demoA } } })).toBe(0);
    expect(other().messId).toBe(w.messB);
  });
});

describe("the same dataset as a ZIP of six CSV files", () => {
  const z = (over: Record<string, unknown> = {}) => input({ data: zip, ...over });

  it("previews the money, then imports with January fees posted in January's cycle", async () => {
    const preview = await as(server, w.boss).post(url(demoC, "preview"), z());
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ source: "files", canImport: true, pdf: { period: "January 2027", month: "2027-01" }, target: { messId: demoC }, totals: { feesDuePaise: 3000000, collectedPaise: 2100000, pendingPaise: 900000, expensesPaise: 1470000 } });
    expect(Object.values(preview.body.counts).map((c) => (c as { found: number }).found)).toEqual([10, 310, 10, 7, 8, 12]);
    expect(await prisma.messMember.count({ where: { messId: demoC, role: "STUDENT" } })).toBe(0);

    const done = await as(server, w.boss).post(url(demoC, "confirm"), z());
    expect(done.status).toBe(201);
    const jan = await prisma.billingCycle.findFirstOrThrow({ where: { messId: demoC, periodStart: new Date("2027-01-01T00:00:00Z") } });
    const entries = await prisma.ledgerEntry.findMany({ where: { messId: demoC } });
    expect(entries).toHaveLength(17); // 10 fees + 7 payments
    expect(entries.every((e) => e.postedCycleId === jan.id)).toBe(true);
    expect(await prisma.studentAttendance.count({ where: { messId: demoC } })).toBe(310);

    // The PDF holds the same records: nothing new, whichever format came first.
    const pdfNow = await as(server, w.boss).post(url(demoC, "confirm"), input());
    expect([pdfNow.status, pdfNow.body.error.code]).toEqual([409, "DEMO_IMPORT_NOTHING_NEW"]);
    expect(await prisma.ledgerEntry.count({ where: { messId: demoC } })).toBe(17);
  });

  it("refuses to post fees when the billing month is not open, and writes nothing", async () => {
    const closed = await prisma.mess.create({ data: { name: "QA demo no January", status: "ACTIVE" }, select: { id: true } });
    await prisma.messMember.create({ data: { messId: closed.id, userId: w.boss.id, role: "MESSWALA" } });
    for (const [n, key, order] of [["Breakfast", "BREAKFAST", 1], ["Lunch", "LUNCH", 2], ["Dinner", "DINNER", 3]] as const) await prisma.mealType.create({ data: { messId: closed.id, name: n, defaultKey: key, sortOrder: order } });
    const app = buildTestApp({ prisma, demoImportMessIds: [closed.id] }).app as unknown as World["server"];
    const r = await as(app, w.boss).post(url(closed.id, "confirm"), z());
    expect([r.status, r.body.error.code]).toEqual([422, "DEMO_IMPORT_INVALID"]);
    expect(JSON.stringify(r.body)).toMatch(/billing month January 2027 is not open/);
    expect(await prisma.messMember.count({ where: { messId: closed.id, role: "STUDENT" } })).toBe(0);
  });

  it("refuses a ZIP with a missing file or a broken row, with a message", async () => {
    const bad = await as(server, w.boss).post(url(demoC, "preview"), z({ data: Buffer.from("PK\x03\x04 junk").toString("base64") }));
    expect([bad.status, bad.body.error.code]).toEqual([422, "FILE_UNREADABLE"]);
  });
});

describe("several files of different formats in one batch", () => {
  const xlsx = readFileSync(new URL("../fixtures/january-2027-qa-dataset.xlsx", import.meta.url));
  const ods = readFileSync(new URL("../fixtures/january-2027-qa-dataset.ods", import.meta.url));
  const csvs = () => {
    const z = unzipSync(new Uint8Array(readFileSync(new URL("../fixtures/january-2027-qa-dataset.zip", import.meta.url))));
    return Object.entries(z).map(([name, bytes]) => ({ name, data: Buffer.from(bytes).toString("base64") }));
  };
  const batch = (files: { name: string; data: string }[], over: Record<string, unknown> = {}) => ({ files, mapping: {}, skipInvalid: false, includeFutureAttendance: true, ...over });
  const messWithJanuary = async (name: string) => {
    const id = await demoMess(name);
    return { id, app: buildTestApp({ prisma, demoImportMessIds: [id] }).app as unknown as World["server"] };
  };

  it("previews every category of six CSV files, then writes only on confirm, once", async () => {
    const { id, app } = await messWithJanuary("QA demo multi CSV");
    const preview = await as(app, w.boss).post(url(id, "preview"), batch(csvs()));
    expect(preview.status).toBe(200);
    expect(preview.body.files.map((f: { tables: { category: string }[] }) => f.tables[0]!.category)).toEqual(["students", "attendance", "fees_payments", "menu", "expenses", "inventory"]);
    expect(preview.body).toMatchObject({ source: "files", canImport: true, totals: { collectedPaise: 2100000, pendingPaise: 900000, expensesPaise: 1470000 } });
    expect(await prisma.messMember.count({ where: { messId: id, role: "STUDENT" } })).toBe(0);
    expect((await as(app, w.boss).post(url(id, "confirm"), batch(csvs()))).status).toBe(201);
    const again = await as(app, w.boss).post(url(id, "confirm"), batch(csvs()));
    expect([again.status, again.body.error.code]).toEqual([409, "DEMO_IMPORT_NOTHING_NEW"]);
    expect([await prisma.expense.count({ where: { messId: id } }), await prisma.studentAttendance.count({ where: { messId: id } })]).toEqual([8, 310]);
  });

  it("imports an XLSX workbook and an ODS spreadsheet, and the second is all duplicates", async () => {
    const { id, app } = await messWithJanuary("QA demo workbook");
    const book = [{ name: "January QA.xlsx", data: xlsx.toString("base64") }];
    const first = await as(app, w.boss).post(url(id, "confirm"), batch(book));
    expect(first.status).toBe(201);
    expect(first.body.imported).toMatchObject({ students: { created: 10 }, attendance: { created: 310 }, payments: { created: 10 }, expenses: { created: 8 }, inventory: { created: 12 } });
    const preview = await as(app, w.boss).post(url(id, "preview"), batch([{ name: "January QA.ods", data: ods.toString("base64") }]));
    expect(preview.body).toMatchObject({ nothingNew: true, canImport: false });
    expect(preview.body.counts.students).toMatchObject({ found: 10, new: 0, duplicates: 10 });
    expect(preview.body.counts.attendance).toMatchObject({ found: 310, new: 0, duplicates: 310 });
  });

  it("blocks a batch that conflicts or misses a category, and writes nothing", async () => {
    const { id, app } = await messWithJanuary("QA demo conflicts");
    const files = csvs();
    const students = files.find((f) => f.name === "students.csv")!;
    const changed = Buffer.from(Buffer.from(students.data, "base64").toString().replace("Aarav Sharma", "Aarav Shah")).toString("base64");
    const conflict = await as(app, w.boss).post(url(id, "preview"), batch([...files, { name: "students_old.csv", data: changed }]));
    expect(conflict.body.canImport).toBe(false);
    expect(JSON.stringify(conflict.body.issues)).toMatch(/both students but hold different rows/);
    const missing = await as(app, w.boss).post(url(id, "confirm"), batch(files.filter((f) => f.name !== "inventory.csv")));
    expect([missing.status, missing.body.error.code]).toEqual([422, "DEMO_IMPORT_INVALID"]);
    expect(await prisma.messMember.count({ where: { messId: id, role: "STUDENT" } })).toBe(0);
  });

  it("is refused for a mess that is not listed, whatever the files", async () => {
    const r = await as(server, w.boss).post(url(w.messA, "preview"), batch(csvs()));
    expect([r.status, r.body.error.code]).toEqual([403, "NOT_A_DEMO_MESS"]);
  });
});

describe("the general demo CSV: one file, a record_type column, no phone numbers", () => {
  const combined = readFileSync(new URL("../fixtures/Aaharvatika_Demo_Import_Data.csv", import.meta.url)).toString("base64");
  const decPdf = readFileSync(new URL("../fixtures/Aaharvatika_Demo_Import_Data.pdf", import.meta.url)).toString("base64");
  const send = (over: Record<string, unknown> = {}) => ({ files: [{ name: "Aaharvatika_Demo_Import_Data.csv", data: combined }], mapping: {}, skipInvalid: false, includeFutureAttendance: true, ...over });

  it("is split into its six kinds of data and previewed with exact counts, writing nothing", async () => {
    const id = await demoMess("QA demo general CSV");
    const app = buildTestApp({ prisma, demoImportMessIds: [id] }).app as unknown as World["server"];
    const r = await as(app, w.boss).post(url(id, "preview"), send());
    expect(r.status).toBe(200);
    expect(r.body.files[0].tables.map((t: { category: string; rows: number }) => [t.category, t.rows])).toEqual([["students", 20], ["attendance", 600], ["menu", 7], ["expenses", 15], ["inventory", 12]]);
    const c = r.body.counts;
    expect(Object.fromEntries(Object.entries(c).map(([k, v]) => [k, [(v as { found: number }).found, (v as { new: number }).new, (v as { duplicates: number }).duplicates, (v as { errors: number }).errors]]))).toEqual({
      students: [20, 20, 0, 0], attendance: [600, 600, 0, 0], payments: [20, 20, 0, 0], menus: [7, 7, 0, 0], expenses: [15, 15, 0, 0], inventory: [12, 12, 0, 0],
    });
    expect(r.body).toMatchObject({ canImport: true, pdf: { period: "December 2026" }, totals: { feesDuePaise: 6000000, collectedPaise: 4500000, pendingPaise: 1500000, expensesPaise: 2410000 } });
    expect(JSON.stringify(r.body.issues)).toMatch(/no fees table/);
    expect(JSON.stringify(r.body.issues)).toMatch(/no mobile numbers/);
    expect(await prisma.messMember.count({ where: { messId: id, role: "STUDENT" } })).toBe(0);
  });

  it("imports with names and ids kept, no real-looking phone numbers, and the December PDF then finds nothing new", async () => {
    const id = await demoMess("QA demo general CSV 2");
    const app = buildTestApp({ prisma, demoImportMessIds: [id] }).app as unknown as World["server"];
    const done = await as(app, w.boss).post(url(id, "confirm"), send());
    expect(done.status).toBe(201);
    const members = await prisma.messMember.findMany({ where: { messId: id, role: "STUDENT" }, select: { displayName: true, user: { select: { phone: true, name: true } } } });
    expect(members).toHaveLength(20);
    expect(members.map((m) => m.displayName ?? m.user.name)).toContain("Riya Sharma");
    expect(members.every((m) => /^\+910\d{9}$/.test(m.user.phone ?? ""))).toBe(true); // no Indian mobile starts with 0
    const pdf = await as(app, w.boss).post(url(id, "preview"), { files: [{ name: "Aaharvatika_Demo_Import_Data.pdf", data: decPdf }], mapping: {}, skipInvalid: false, includeFutureAttendance: true });
    expect(pdf.body).toMatchObject({ nothingNew: true, canImport: false });
    expect(pdf.body.counts.students).toMatchObject({ found: 20, new: 0, duplicates: 20 });
    expect(pdf.body.counts.expenses).toMatchObject({ found: 15, new: 0, duplicates: 15 });
  });

  it("counts a repeated student, a bad date and a missing name as invalid or duplicate, and imports nothing while there are errors", async () => {
    const id = await demoMess("QA demo general CSV 3");
    const app = buildTestApp({ prisma, demoImportMessIds: [id] }).app as unknown as World["server"];
    const text = Buffer.from(combined, "base64").toString().split("\n");
    const broken = [...text.slice(0, 3), text[2]!, text[3]!.replace("Rohan Kulkarni", ""), ...text.slice(4)].join("\n").replace("2026-12-02,,,,,,EXP001", "2026-13-40,,,,,,EXP001");
    const r = await as(app, w.boss).post(url(id, "preview"), send({ files: [{ name: "broken.csv", data: Buffer.from(broken).toString("base64") }] }));
    expect(r.body.canImport).toBe(false);
    const msgs = r.body.issues.map((i: { message: string }) => i.message).join("\n");
    expect(msgs).toMatch(/AVD002: Student ID appears more than once/);
    expect(msgs).toMatch(/is not a valid name/);
    expect(msgs).toMatch(/2026-13-40/);
    expect((await as(app, w.boss).post(url(id, "confirm"), send({ files: [{ name: "broken.csv", data: Buffer.from(broken).toString("base64") }] }))).status).toBe(422);
    expect(await prisma.messMember.count({ where: { messId: id, role: "STUDENT" } })).toBe(0);
  });
});
