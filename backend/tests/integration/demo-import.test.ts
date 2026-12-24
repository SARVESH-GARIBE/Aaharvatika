import { readFileSync } from "node:fs";
import supertest from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createLedgerService } from "../../src/modules/billing/ledger.service.js";
import { createDemoImportService } from "../../src/modules/demo-import/demo-import.service.js";
import { studentPhone } from "../../src/modules/demo-import/demo-import.validate.js";
import type { Row } from "../../src/modules/demo-import/pdf-text.js";
import { createExpenseService } from "../../src/modules/expenses/expense.service.js";
import { createInventoryService } from "../../src/modules/inventory/inventory.service.js";
import { createMealTypeService } from "../../src/modules/menus/meal-type.service.js";
import { createTemplateService } from "../../src/modules/menus/template.service.js";
import { createMessService } from "../../src/modules/mess/mess.service.js";
import { createStudentService } from "../../src/modules/students/student.service.js";
import { buildTestApp } from "../helpers/app.js";
import { actorOf, as, buildWorld, messwala, servicesAt, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/** Rows can be altered per test, to feed the importer a PDF with problems without keeping broken PDFs around. */
let alter: ((rows: Row[]) => void) | null = null;
vi.mock("../../src/modules/demo-import/pdf-text.js", async (original) => {
  const real = await original<typeof import("../../src/modules/demo-import/pdf-text.js")>();
  return { ...real, readPdfRows: async (data: Buffer) => { const rows = await real.readPdfRows(data); alter?.(rows); return rows; } };
});

const pdf = readFileSync(new URL("../fixtures/Aaharvatika_Demo_Import_Data.pdf", import.meta.url)).toString("base64");
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
afterEach(() => { alter = null; vi.restoreAllMocks(); });

let w: World;
let server: World["server"];
const input = (over: Record<string, unknown> = {}) => ({ data: pdf, mapping: {}, skipInvalid: false, includeFutureAttendance: false, ...over });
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
  return mess.id;
}
/** Attendance dated up to today is written; the PDF's December has days after the real clock until it passes. */
const daysWritten = () => { const t = new Date().toISOString().slice(0, 10); return t >= "2026-12-30" ? 30 : t < "2026-12-01" ? 0 : Number(t.slice(8)); };
let demoA: string;
let demoB: string;
const tenantA = () => messwala(demoA);

beforeAll(async () => {
  w = await buildWorld(prisma);
  server = buildTestApp({ prisma, demoImportMessIds: [w.messA, w.messB] }).app as unknown as World["server"];
  demoA = await demoMess("QA demo A");
  demoB = await demoMess("QA demo B");
}, 120_000);

async function holdings(messId: string) {
  const [students, attendance, expenses, items, ledger, payments, templates] = await Promise.all([
    prisma.messMember.count({ where: { messId, role: "STUDENT" } }), prisma.studentAttendance.count({ where: { messId } }), prisma.expense.count({ where: { messId } }),
    prisma.inventoryItem.count({ where: { messId } }), prisma.ledgerEntry.count({ where: { messId } }), prisma.payment.count({ where: { messId } }), prisma.menuTemplate.count({ where: { messId } }),
  ]);
  return { students, attendance, expenses, items, ledger, payments, templates };
}
/** Everything that could reach a person or a payment provider. */
const outbound = async () => ({
  student: await prisma.whatsAppMessage.count(), owner: await prisma.whatsAppOwnerMessage.count(), invites: await prisma.whatsAppInvite.count(),
  razorpay: await prisma.razorpayOrder.count(), razorpayPayments: await prisma.razorpayPayment.count(),
});

describe("who may use it", () => {
  it("refuses people who are not signed in, kitchen staff, other messes and messes that are not listed", async () => {
    expect((await supertest(server).post(url(w.messA, "preview")).send(input())).status).toBe(401);
    expect((await as(server, w.kitchen).post(url(w.messA, "preview"), input())).status).toBe(403);
    expect((await as(server, w.boss).post(url(w.messB, "preview"), input())).status).toBe(404); // another mess's owner: it does not exist for them
    const unlisted = buildTestApp({ prisma, demoImportMessIds: [w.messB] }).app as unknown as World["server"];
    const r = await as(unlisted, w.boss).post(url(w.messA, "preview"), input());
    expect([r.status, r.body.error.code]).toEqual([403, "NOT_A_DEMO_MESS"]);
    expect((await as(unlisted, w.boss).get(url(w.messA, "status"))).body).toEqual({ enabled: true, eligible: false });
    expect((await as(server, w.boss).get(url(w.messA, "status"))).body).toEqual({ enabled: true, eligible: true });
  });

  it("is off entirely when no mess is listed", async () => {
    const off = buildTestApp({ prisma }).app as unknown as World["server"];
    expect((await as(off, w.boss).get(url(w.messA, "status"))).body).toEqual({ enabled: false, eligible: false });
    const r = await as(off, w.boss).post(url(w.messA, "confirm"), input());
    expect([r.status, r.body.error.code]).toEqual([404, "DEMO_IMPORT_DISABLED"]);
  });

  it("refuses a mess that has a UPI account saved", async () => {
    const mess = await demoMess("Demo with a payee");
    await prisma.messUpiAccount.create({ data: { messId: mess, ciphertext: Buffer.alloc(24, 1), nonce: Buffer.alloc(12, 2), authTag: Buffer.alloc(16, 3), keyVersion: 1, isPrimary: true } });
    const svc = importer([mess]);
    expect(await svc.status(messwala(mess))).toEqual({ enabled: true, eligible: false });
    await expect(svc.preview(messwala(mess), input())).rejects.toMatchObject({ code: "NOT_A_DEMO_MESS" });
  });

  it("rejects files of an unsupported type and over-large uploads, with a clear code", async () => {
    const api = as(server, w.boss);
    expect((await api.post(url(w.messA, "preview"), input({ data: Buffer.from("hello, not a pdf").toString("base64") }))).body.error.code).toBe("FILE_TYPE_NOT_SUPPORTED");
    expect((await api.post(url(w.messA, "preview"), input({ data: Buffer.from("%PDF-1.7 broken").toString("base64") }))).body.error.code).toBe("PDF_UNREADABLE");
    expect((await api.post(url(w.messA, "preview"), { data: "" })).status).toBe(400);
    expect([400, 413]).toContain((await api.post(url(w.messA, "preview"), input({ data: Buffer.alloc(3 * 1024 * 1024).toString("base64") }))).status);
  });

  it("explains that the billing month must be open before payments can be imported", async () => {
    const r = await as(server, w.boss).post(url(w.messA, "preview"), input()); // real clock: this month is not open in the test world
    expect(r.status).toBe(200);
    expect(r.body.canImport).toBe(false);
    expect(r.body.issues.map((i: { message: string }) => i.message).join("\n")).toContain("is not open");
  });
});

describe("preview", () => {
  it("shows the whole PDF as a preview and writes nothing", async () => {
    const before = { a: await holdings(demoA), out: await outbound() };
    const p = await importer([demoA]).preview(tenantA(), input());
    expect(p.counts).toEqual({
      students: { found: 20, new: 20, duplicates: 0, errors: 0 }, attendance: { found: 600, new: 20 * daysWritten(), duplicates: 0, errors: 0 }, payments: { found: 20, new: 20, duplicates: 0, errors: 0 },
      menus: { found: 7, new: 7, duplicates: 0, errors: 0 }, expenses: { found: 15, new: 15, duplicates: 0, errors: 0 }, inventory: { found: 12, new: 12, duplicates: 0, errors: 0 },
    });
    expect(p).toMatchObject({ canImport: true, nothingNew: false, target: { messId: demoA }, pdf: { period: "December 2026", monthlyFeePaise: 300000 } });
    expect(p.students[0]).toMatchObject({ id: "AVD001", name: "Aarav Sharma", state: "NEW" });
    expect(await holdings(demoA)).toEqual(before.a);
    expect(await outbound()).toEqual(before.out);
  });

  it("shows errors clearly, writes nothing, and can leave invalid rows out", async () => {
    alter = (rows) => {
      for (const r of rows) {
        if (r.cells[0]?.text === "AVD016") r.cells.find((c) => c.text === "Pending")?.text && (r.cells.find((c) => c.text === "Pending")!.text = "Unknown");
        if (r.cells[0]?.text === "EXP004") r.cells.find((c) => c.text === "2026-12-05")!.text = "2031-12-05";
      }
    };
    const svc = importer([demoA]);
    const bad = await svc.preview(tenantA(), input());
    const errors = bad.issues.filter((i) => i.severity === "ERROR").map((i) => i.message);
    expect(errors).toEqual(expect.arrayContaining([expect.stringContaining('AVD016: Payment status "Unknown"'), expect.stringContaining("EXP004: Date 2031-12-05 is in the future")]));
    expect(bad.canImport).toBe(false);
    expect(bad.counts.students.errors).toBe(1);
    expect(bad.counts.expenses.errors).toBe(1);
    const before = await holdings(demoA);
    await expect(svc.confirm(tenantA(), input(), actorOf(w.boss))).rejects.toMatchObject({ code: "DEMO_IMPORT_INVALID" });
    expect(await holdings(demoA)).toEqual(before);
    // The summary totals no longer match once a row is unreadable, and that cannot be skipped: something is missing.
    expect((await svc.preview(tenantA(), input({ skipInvalid: true }))).canImport).toBe(false);
  });
});

describe("import", () => {
  it("writes every module into the chosen mess only, and sends nothing", async () => {
    const otherBefore = await holdings(demoB);
    const before = { a: await holdings(demoA), out: await outbound() };
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const r = await importer([demoA]).confirm(tenantA(), input(), actorOf(w.boss));
    expect(r.imported).toEqual({
      students: { created: 20, skipped: 0 }, payments: { created: 20, skipped: 0 }, menus: { created: 7, skipped: 0 },
      expenses: { created: 15, skipped: 0 }, inventory: { created: 12, skipped: 0 }, attendance: { created: 20 * daysWritten(), skipped: 600 - 20 * daysWritten() },
    });
    const after = await holdings(demoA);
    expect([after.students - before.a.students, after.attendance, after.expenses, after.items, after.templates]).toEqual([20, 20 * daysWritten(), 15, 12, 1]);
    expect(await holdings(demoB)).toEqual(otherBefore); // nothing leaked to another mess
    expect(await outbound()).toEqual(before.out); // no message, invite or payment order was created
    expect(fetchSpy).not.toHaveBeenCalled(); // no outside request at all
    expect(await prisma.auditLog.count({ where: { messId: demoA, action: "demo_import.completed" } })).toBe(1);
  });

  it("links records by student id, with the right amounts, dates and tenant", async () => {
    const member = (id: string) => prisma.messMember.findFirstOrThrow({ where: { messId: demoA, user: { phone: studentPhone(demoA, id) } }, select: { id: true, displayName: true } });
    const balance = async (id: string) => Number((await prisma.ledgerEntry.aggregate({ where: { messId: demoA, memberId: (await member(id)).id }, _sum: { amountPaise: true } }))._sum.amountPaise ?? 0n);
    expect((await member("AVD001")).displayName).toBe("Aarav Sharma");
    expect(await balance("AVD001")).toBe(0); // 3,000 charged and paid
    expect(await balance("AVD020")).toBe(300000); // 3,000 charged, nothing paid
    const charges = await prisma.ledgerEntry.aggregate({ where: { messId: demoA, entryType: "ADJUSTMENT" }, _sum: { amountPaise: true }, _count: true });
    expect([Number(charges._sum.amountPaise), charges._count]).toEqual([6000000, 20]);
    const paid = await prisma.payment.aggregate({ where: { messId: demoA }, _sum: { amountPaise: true }, _count: true });
    expect([Number(paid._sum.amountPaise), paid._count]).toEqual([4500000, 15]);
    expect(await prisma.payment.count({ where: { messId: demoA, NOT: { reference: "Demo import (simulated)" } } })).toBe(0);
    const days = await prisma.studentAttendance.findMany({ where: { messId: demoA, memberId: (await member("AVD001")).id }, orderBy: { date: "asc" } });
    expect(days).toHaveLength(daysWritten());
    expect([days[1]!.date.toISOString().slice(0, 10), days[1]!.status, days[7]!.date.toISOString().slice(0, 10), days[7]!.status]).toEqual(["2026-12-02", "ABSENT", "2026-12-08", "ON_LEAVE"]);
    expect((await prisma.expense.aggregate({ where: { messId: demoA }, _sum: { totalPaise: true } }))._sum.totalPaise).toBe(2410000n);
    const milk = await prisma.inventoryItem.findFirstOrThrow({ where: { messId: demoA, name: "Milk" }, include: { batches: true } });
    expect([Number(milk.balanceMilli), Number(milk.lowStockMilli), milk.batches[0]?.expiresOn.toISOString().slice(0, 10)]).toEqual([8000, 10000, "2026-12-23"]);
    const template = await prisma.menuTemplate.findFirstOrThrow({ where: { messId: demoA, name: "Annapurna weekly menu (demo import)" }, include: { meals: true } });
    expect(template.meals).toHaveLength(21);
  });

  it("does not import twice: a second run finds only duplicates and changes nothing", async () => {
    const before = await holdings(demoA);
    const svc = importer([demoA]);
    const p = await svc.preview(tenantA(), input());
    expect(p).toMatchObject({ canImport: false, nothingNew: true });
    expect([p.counts.students.duplicates, p.counts.payments.duplicates, p.counts.expenses.duplicates, p.counts.inventory.duplicates, p.counts.attendance.duplicates, p.counts.menus.duplicates]).toEqual([20, 20, 15, 12, 20 * daysWritten(), 7]);
    await expect(svc.confirm(tenantA(), input(), actorOf(w.boss))).rejects.toMatchObject({ code: "DEMO_IMPORT_NOTHING_NEW" });
    expect(await holdings(demoA)).toEqual(before);
  });

  it("keeps two demo messes apart: the same PDF imports into the other with its own people", async () => {
    const a = await holdings(demoA);
    const preview = await importer([demoB]).preview(messwala(demoB), input());
    expect(preview.target.messId).toBe(demoB);
    expect(preview.counts.students.duplicates).toBe(0); // A's students do not count as B's
    expect(studentPhone(demoA, "AVD001")).not.toBe(studentPhone(demoB, "AVD001"));
    expect(await prisma.messMember.count({ where: { messId: demoB, user: { phone: studentPhone(demoA, "AVD001") } } })).toBe(0);
    expect(await holdings(demoA)).toEqual(a);
  });
});

describe("failure and recovery", () => {
  it("rolls the attendance back whole when one row cannot be written", async () => {
    const svc = importer([demoA]);
    const m = await prisma.messMember.findFirstOrThrow({ where: { messId: demoA, role: "STUDENT" }, select: { id: true } });
    const before = await prisma.studentAttendance.count({ where: { messId: demoA } });
    const rows = [
      { messId: demoA, memberId: m.id, date: "2031-01-01", status: "PRESENT" as const, createdBy: w.boss.id },
      { messId: demoA, memberId: "00000000-0000-4000-8000-000000000000", date: "2031-01-02", status: "PRESENT" as const, createdBy: w.boss.id }, // no such member
    ];
    await expect(prisma.$transaction((tx) => svc.writeAttendance(tx, rows))).rejects.toThrow();
    expect(await prisma.studentAttendance.count({ where: { messId: demoA } })).toBe(before);
  });

  it("can be run again after a failure part-way, then completes without duplicates", async () => {
    const mess = await demoMess("Resume demo");
    const tenant = messwala(mess);
    const actor = actorOf(w.boss);
    await expect(importer([mess], "EXP008").confirm(tenant, input(), actor)).rejects.toThrow("boom");
    expect(await prisma.expense.count({ where: { messId: mess } })).toBe(7); // EXP001-EXP007 were saved
    expect(await prisma.messMember.count({ where: { messId: mess, role: "STUDENT" } })).toBe(20);
    const done = await importer([mess]).confirm(tenant, input(), actor);
    expect(done.imported.expenses).toEqual({ created: 8, skipped: 7 });
    expect(done.imported.students).toEqual({ created: 0, skipped: 20 });
    expect(await prisma.expense.count({ where: { messId: mess } })).toBe(15);
    expect(await prisma.messMember.count({ where: { messId: mess, role: "STUDENT" } })).toBe(20);
    expect(await prisma.ledgerEntry.count({ where: { messId: mess, entryType: "ADJUSTMENT" } })).toBe(20); // each student charged once
    expect(await prisma.payment.count({ where: { messId: mess } })).toBe(15);
    expect(await prisma.inventoryItem.count({ where: { messId: mess } })).toBe(12);
    expect(await prisma.studentAttendance.count({ where: { messId: mess } })).toBe(20 * daysWritten());
  }, 120_000);
});
