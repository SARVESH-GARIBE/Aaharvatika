import { readFileSync } from "node:fs";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { as, buildWorld, type Person, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { buildTextPdf, buildXlsx, HEADER, STUDENTS, toCsv } from "../helpers/student-files.js";

/** Student import against the real test database: preview writes nothing; confirm enrolls; this mess only. */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

let w: World;
beforeEach(async () => {
  w = await buildWorld(prisma);
}, 60_000);

const table = [HEADER, ...STUDENTS];
const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64");
const preview = (data: Buffer, name = "students.csv", messId = w.messA, who: Person = w.boss) => as(w.server, who).post(`/api/v1/messes/${messId}/student-import/preview`, { fileName: name, data: b64(data) });
const confirm = (rows: object[], messId = w.messA, who: Person = w.boss) => as(w.server, who).post(`/api/v1/messes/${messId}/student-import/confirm`, { rows });
const students = (messId: string) => prisma.messMember.count({ where: { messId, role: "STUDENT" } });
const asRows = (body: { rows: Record<string, unknown>[] }) => body.rows.map(({ status, flags, matches, ...r }) => r);
const csv = Buffer.from(toCsv(table));

describe("preview", () => {
  it("reads a CSV, an XLSX and a digital PDF into the same three checked students, and writes nothing", async () => {
    const before = await students(w.messA);
    for (const [data, name] of [[csv, "s.csv"], [buildXlsx(table), "s.xlsx"], [buildTextPdf(table), "s.pdf"]] as const) {
      const res = await preview(data, name);
      expect(res.status, name).toBe(200);
      expect(res.headers["cache-control"]).toMatch(/no-store/);
      expect(res.body.rows.map((r: { name: string; phone: string; status: string }) => [r.name, r.phone, r.status]), name).toEqual([
        ["Aarav Sharma", "+919876543210", "READY"],
        ["Diya Patil", "+919123456780", "READY"],
        ["Kabir Deshmukh", "+918123456789", "READY"],
      ]);
      expect(res.body.counts).toMatchObject({ total: 3, ready: 3 });
      expect(res.body.notStored).toEqual(expect.arrayContaining(["email", "guardianName", "monthlyFee", "room"]));
    }
    expect(await students(w.messA)).toBe(before);
  });

  it("shows bad rows with row-level reasons instead of dropping them or failing the file", async () => {
    const res = await preview(Buffer.from("name,mobile\nAsha Rao,9876543210\n,9876543211\nBad Number,12345\nNo Number,\nAsha Again,+91 98765 43210\n"));
    expect(res.status).toBe(200);
    const by = (i: number) => res.body.rows[i];
    expect([0, 1, 2, 3, 4].map((i) => by(i).status)).toEqual(["READY", "NEEDS_FIX", "NEEDS_FIX", "NEEDS_FIX", "DUPLICATE_IN_FILE"]);
    expect(by(1).flags[0]).toMatchObject({ field: "name", level: "MISSING" });
    expect(by(2).flags[0]).toMatchObject({ field: "phone", level: "INVALID" });
    expect(by(3).flags[0]).toMatchObject({ field: "phone", level: "MISSING" });
    expect(by(4).matches).toBe("row 2");
    expect(res.body.counts).toMatchObject({ total: 5, ready: 1, needsFix: 3, duplicateInFile: 1 });
  });

  it("refuses unsupported, empty and hostile files with a clear message", async () => {
    expect((await preview(Buffer.from([0x4d, 0x5a, 0, 0, 0]), "x.exe")).body.error.code).toBe("FILE_TYPE_NOT_SUPPORTED");
    expect((await preview(Buffer.from("name,mobile\n"), "empty.csv")).body.error.code).toBe("NO_STUDENTS_FOUND");
    expect((await preview(buildTextPdf([["Item", "Qty"], ["Rice", "5"]]), "other.pdf")).body.error.code).toBe("NO_STUDENTS_FOUND");
    expect((await preview(Buffer.alloc(7 * 1024 * 1024, 65), "big.csv")).status).toBe(413);
    expect((await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/student-import/preview`, { fileName: "a.csv" })).status).toBe(400);
  });

  it("does not treat the dataset PDF's other tables as students: ten students, each missing a number", async () => {
    const pdf = readFileSync(new URL("../fixtures/Aaharvatika_QA_Import_10_Students_January_2027.pdf", import.meta.url));
    const res = await preview(pdf, "dataset.pdf");
    expect(res.status).toBe(200);
    expect(res.body.counts).toMatchObject({ total: 10, ready: 0, needsFix: 10 });
    expect(res.body.rows[0]).toMatchObject({ name: "Aarav Sharma", phone: "", joiningDate: "2026-09-01", monthlyFee: "3000" });
  });
});

describe("the ten-student register", () => {
  it("previews exactly ten ready students with their numbers, writing nothing", async () => {
    const before = await students(w.messA);
    const res = await preview(readFileSync(new URL("../fixtures/AaharVatika_10_Student_Demo_Data.pdf", import.meta.url)), "AaharVatika_10_Student_Demo_Data.pdf");
    expect(res.status).toBe(200);
    expect(res.body.counts).toEqual({ total: 10, ready: 10, needsFix: 0, needsReview: 0, duplicateInFile: 0, alreadyEnrolled: 0 });
    expect(res.body.rows[0]).toMatchObject({ name: "Aarav Sharma", phone: "+919000000001", guardianPhone: "+919000000101", email: "aarav.sharma@example.test", mealPlan: "Full Tiffin", monthlyFee: "3000", room: "B-101" });
    expect(await students(w.messA)).toBe(before);
  });
});

describe("check", () => {
  it("re-checks edited rows without writing, and a fixed row becomes ready", async () => {
    const before = await students(w.messA);
    const res = await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/student-import/check`, { rows: [{ row: 1, name: "Asha Rao", phone: "12345" }, { row: 2, name: "Asha Rao", phone: "9876543210" }] });
    expect(res.status).toBe(200);
    expect(res.body.rows.map((r: { status: string }) => r.status)).toEqual(["NEEDS_FIX", "READY"]);
    expect(await students(w.messA)).toBe(before);
    expect((await as(w.server, w.kitchen).post(`/api/v1/messes/${w.messA}/student-import/check`, { rows: [{ row: 1, name: "A B", phone: "9876543210" }] })).status).toBe(403);
  });
});

describe("confirm", () => {
  it("re-checks edits to every field of a previewed row, for each format, keeping other rows and writing nothing", async () => {
    const before = await students(w.messA);
    for (const [data, name] of [[csv, "s.csv"], [buildXlsx(table), "s.xlsx"], [buildTextPdf(table), "s.pdf"]] as const) {
      const rows = asRows((await preview(data, name)).body);
      const edited = rows.map((r, i) => (i === 0 ? { ...r, name: "Edited Name", phone: "9000011111", email: "edited@example.com", guardianName: "Edited Guardian", guardianPhone: "9000022222", joiningDate: "05/01/2027", mealPlan: "Dinner", monthlyFee: "3500", room: "B-9" } : r));
      const res = await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/student-import/check`, { rows: edited });
      expect(res.status, name).toBe(200);
      expect(res.body.rows[0], name).toMatchObject({ name: "Edited Name", phone: "+919000011111", email: "edited@example.com", guardianName: "Edited Guardian", guardianPhone: "+919000022222", mealPlan: "Dinner", monthlyFee: "3500", room: "B-9", status: "READY" });
      expect(res.body.rows.slice(1).map((r: { name: string; status: string }) => [r.name, r.status]), name).toEqual([["Diya Patil", "READY"], ["Kabir Deshmukh", "READY"]]);
      const broken = await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/student-import/check`, { rows: [{ ...edited[0], name: "", email: "nope", monthlyFee: "abc", joiningDate: "32/13/2027" }] });
      expect(broken.status, name).toBe(200);
      expect(broken.body.rows[0].flags.map((f: { field: string }) => f.field).sort(), name).toEqual(expect.arrayContaining(["email", "joiningDate", "monthlyFee", "name"]));
    }
    expect(await students(w.messA)).toBe(before);
  });

  it("enrolls the checked rows, reports every row, and a second import of the same file only skips", async () => {
    const rows = asRows((await preview(csv)).body);
    const first = await confirm(rows);
    expect(first.status).toBe(201);
    expect(first.body.totals).toEqual({ enrolled: 3, skipped: 0, failed: 0 });
    expect(first.body.results[0]).toMatchObject({ row: 2, name: "Aarav Sharma", outcome: "ENROLLED" });
    expect(first.body.notStored).toEqual(expect.arrayContaining(["email", "monthlyFee"]));
    expect(await prisma.user.count({ where: { phone: { in: ["+919876543210", "+919123456780", "+918123456789"] } } })).toBe(3);

    const again = await preview(csv);
    expect(again.body.counts).toMatchObject({ ready: 0, alreadyEnrolled: 3 });
    const count = await students(w.messA);
    const second = await confirm(asRows(again.body));
    expect(second.body.totals).toEqual({ enrolled: 0, skipped: 3, failed: 0 });
    expect(await students(w.messA)).toBe(count);
    expect(await prisma.messMember.count({ where: { messId: w.messA, user: { phone: "+919876543210" } } })).toBe(1);
  });

  it("never overwrites an existing student's name, and imports the rest of a partly valid file", async () => {
    await confirm([{ row: 1, name: "Original Name", phone: "9876543210" }]);
    const res = await confirm([
      { row: 2, name: "Different Name", phone: "98765 43210" },
      { row: 3, name: "Good Student", phone: "9123456780" },
      { row: 4, name: "", phone: "9123456781" },
    ]);
    expect(res.body.totals).toEqual({ enrolled: 1, skipped: 1, failed: 1 });
    expect(res.body.results.map((r: { outcome: string; code: string }) => [r.outcome, r.code])).toEqual([["SKIPPED", "ALREADY_ENROLLED"], ["ENROLLED", "ENROLLED"], ["FAILED", "NEEDS_FIX"]]);
    expect((await prisma.messMember.findFirstOrThrow({ where: { messId: w.messA, user: { phone: "+919876543210" } } })).displayName).toBe("Original Name");
  });

  it("checks again on the server: an edited or forged row cannot skip validation", async () => {
    const res = await confirm([{ row: 1, name: "Hacker", phone: "not a phone" }]);
    expect(res.status).toBe(201);
    expect(res.body.totals).toEqual({ enrolled: 0, skipped: 0, failed: 1 });
    expect((await confirm([])).status).toBe(400);
  });
});

describe("who may import, and where", () => {
  it("is for the messwala of that mess only", async () => {
    expect((await preview(csv, "s.csv", w.messA, w.kitchen)).status).toBe(403);
    expect((await preview(csv, "s.csv", w.messA, w.bossB)).status).toBeGreaterThanOrEqual(403);
    expect((await confirm([{ row: 1, name: "X Y", phone: "9876543210" }], w.messA, w.bossB)).status).toBeGreaterThanOrEqual(403);
    expect((await preview(csv, "s.csv", w.messA, { ...w.boss, cookie: "" })).status).toBe(401);
    expect(await prisma.user.count({ where: { phone: "+919876543210" } })).toBe(0);
  });

  it("keeps messes apart: the same number in another mess is not 'already enrolled' and not revealed", async () => {
    await confirm([{ row: 1, name: "Shared Number", phone: "9876543210" }], w.messB, w.bossB);
    const res = await preview(csv);
    expect(res.body.rows[0]).toMatchObject({ phone: "+919876543210", status: "READY", matches: null });
    expect(JSON.stringify(res.body)).not.toContain("Shared Number");
    const both = await confirm(asRows(res.body));
    expect(both.body.totals.enrolled).toBe(3);
    expect(await prisma.messMember.count({ where: { messId: w.messB, user: { phone: "+919876543210" } } })).toBe(1);
    expect(await prisma.messMember.count({ where: { messId: w.messA, user: { phone: "+919876543210" } } })).toBe(1);
  });
});

describe("column mapping through the API", () => {
  it("refuses an unknown target field, and reads an unrecognised column once it is mapped", async () => {
    const data = Buffer.from("Student,Contact\nAsha Rao,9876543210\n");
    const bad = await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/student-import/preview`, { fileName: "s.csv", data: b64(data), mapping: { Contact: "passwordHash" } });
    expect(bad.status).toBe(400);
    const res = await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/student-import/preview`, { fileName: "s.csv", data: b64(data), mapping: { Contact: "phone" } });
    expect(res.status).toBe(200);
    expect(res.body.rows[0]).toMatchObject({ name: "Asha Rao", phone: "+919876543210", status: "READY" });
    expect(res.body.columns).toEqual(expect.arrayContaining([{ header: "Contact", field: "phone" }]));
  });
  it("returns the columns instead of failing when no heading was understood, so they can be matched", async () => {
    const res = await preview(Buffer.from("Aaa,Bbb\nfoo,bar\n"), "odd.csv");
    expect(res.status).toBe(200);
    expect(res.body.rows).toEqual([]);
    expect(res.body.columns.map((c: { header: string }) => c.header)).toEqual(["Aaa", "Bbb"]);
  });
  it("rejects an old .xls clearly", async () => {
    const res = await preview(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]), "old.xls");
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe("XLS_NOT_SUPPORTED");
  });
});
