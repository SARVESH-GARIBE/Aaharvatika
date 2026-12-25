import { STUDENT_QR_TOKEN_PATTERN } from "@aaharvatika/shared";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { setMessStatus } from "../../src/modules/mess/mess-status.js";
import { createStudentQrCipher } from "../../src/modules/student-qr/student-qr-cipher.js";
import { createStudentQrService, hashStudentQrToken } from "../../src/modules/student-qr/student-qr.service.js";
import { buildTestApp } from "../helpers/app.js";
import { createTestPrisma, resetDatabase } from "../helpers/db.js";

const prisma = createTestPrisma();
const cipher = createStudentQrCipher(`1:${Buffer.alloc(32, 5).toString("base64")}`);
afterAll(() => prisma.$disconnect());

let server: Express;
let boss: string, bossB: string, kitchen: string;
let messA: string, messB: string;

async function person(name: string): Promise<string> {
  const res = await request(server).post("/api/v1/auth/register").send({ email: `${name}@example.com`, name, password: "correct horse battery" });
  expect(res.status).toBe(201);
  return ((res.headers["set-cookie"] as unknown as string[])[0] ?? "").split(";")[0] ?? "";
}
const get = (cookie: string, url: string) => request(server).get(url).set("Cookie", cookie);
const post = (cookie: string, url: string, body: object = {}) => request(server).post(url).set("Cookie", cookie).send(body);

async function mess(owner: string, name: string): Promise<string> {
  const res = await post(owner, "/api/v1/messes", { name });
  expect(res.status).toBe(201);
  await setMessStatus(prisma, res.body.id, "ACTIVE");
  return res.body.id;
}
async function student(n: number, owner = boss, messId = messA): Promise<string> {
  const res = await post(owner, `/api/v1/messes/${messId}/students`, { name: `Student ${n}`, phone: `98765 000${String(n).padStart(2, "0")}` });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id;
}
const qrUrl = (id: string, messId = messA) => `/api/v1/messes/${messId}/students/${id}/qr`;
const liveCodes = (memberId: string) => prisma.studentQrCredential.count({ where: { memberId, revokedAt: null } });

async function setup(withKey = true) {
  await resetDatabase(prisma);
  server = buildTestApp({ prisma, ...(withKey ? { studentQrCipher: cipher } : {}) }).app;
  [boss, bossB, kitchen] = (await Promise.all(["boss", "bossb", "kitchen"].map(person))) as [string, string, string];
  messA = await mess(boss, "Annapurna Mess");
  messB = await mess(bossB, "Bhojan Mess");
  expect((await post(boss, `/api/v1/messes/${messA}/members`, { email: "kitchen@example.com", role: "KITCHEN_STAFF" })).status).toBe(201);
}

describe("student QR codes", () => {
  beforeEach(() => setup());

  it("creates one when the student is added and keeps returning the same one", async () => {
    const id = await student(1);
    expect(await liveCodes(id)).toBe(1);

    const first = await get(boss, qrUrl(id));
    expect(first.status).toBe(200);
    expect(first.headers["cache-control"]).toBe("no-store");
    expect(first.body.studentName).toBe("Student 1");
    expect(first.body.token).toMatch(STUDENT_QR_TOKEN_PATTERN);
    expect(first.body.qr.rows).toHaveLength(first.body.qr.size);
    expect((await get(boss, qrUrl(id))).body.token).toBe(first.body.token);

    const row = await prisma.studentQrCredential.findFirstOrThrow({ where: { memberId: id } });
    expect(row.tokenHash).toBe(hashStudentQrToken(first.body.token));
    expect(Buffer.from(row.tokenCiphertext).toString("utf8")).not.toContain(first.body.token);
    const audit = await prisma.auditLog.findMany({ where: { action: { startsWith: "student_qr." } } });
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(first.body.token);
  });

  it("creates them for imported students too", async () => {
    const res = await post(boss, `/api/v1/messes/${messA}/students/import`, { rows: [{ line: 2, name: "A", phone: "9876500011" }, { line: 3, name: "B", phone: "9876500012" }] });
    expect(res.body.totals.enrolled).toBe(2);
    expect(await prisma.studentQrCredential.count()).toBe(2);
  });

  it("reissuing retires the old code", async () => {
    const id = await student(1);
    const before = (await get(boss, qrUrl(id))).body.token;
    const res = await post(boss, `${qrUrl(id)}/reissue`);
    expect(res.status).toBe(201);
    expect(res.body.token).not.toBe(before);
    expect(await liveCodes(id)).toBe(1);
    expect(await prisma.studentQrCredential.count({ where: { memberId: id } })).toBe(2);
    expect((await get(boss, qrUrl(id))).body.token).toBe(res.body.token);
  });

  it("is refused to kitchen staff and to another mess", async () => {
    const id = await student(1);
    expect((await get(kitchen, qrUrl(id))).status).toBe(403);
    expect((await get(bossB, qrUrl(id))).status).toBe(404);
    expect((await get(bossB, qrUrl(id, messB))).status).toBe(404);
    expect((await post(bossB, `${qrUrl(id, messB)}/reissue`)).status).toBe(404);
  });

  it("is not shown for a deactivated student", async () => {
    const id = await student(1);
    expect((await post(boss, `/api/v1/messes/${messA}/students/${id}/deactivate`)).status).toBe(200);
    const res = await get(boss, qrUrl(id));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("STUDENT_INACTIVE");
  });

  it("creates only one code when asked twice at once", async () => {
    const id = await student(1);
    await prisma.studentQrCredential.updateMany({ where: { memberId: id }, data: { revokedAt: new Date() } });
    const [a, b] = await Promise.all([get(boss, qrUrl(id)), get(boss, qrUrl(id))]);
    expect(a.body.token).toBe(b.body.token);
    expect(await liveCodes(id)).toBe(1);
  });

  it("the database only lets a code be retired, once", async () => {
    const id = await student(1);
    const row = await prisma.studentQrCredential.findFirstOrThrow({ where: { memberId: id } });
    await expect(prisma.studentQrCredential.delete({ where: { id: row.id } })).rejects.toThrow(/STUDENT_QR_IMMUTABLE/);
    await expect(prisma.studentQrCredential.update({ where: { id: row.id }, data: { keyVersion: 2 } })).rejects.toThrow(/STUDENT_QR_IMMUTABLE/);
    await prisma.studentQrCredential.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
    await expect(prisma.studentQrCredential.update({ where: { id: row.id }, data: { revokedAt: null } })).rejects.toThrow(/STUDENT_QR_IMMUTABLE/);
  });
});

describe("without the encryption key", () => {
  beforeEach(() => setup(false));

  it("still adds students, says QR codes are not set up, and the script fills them in later", async () => {
    const id = await student(1);
    expect(await liveCodes(id)).toBe(0);
    const res = await get(boss, qrUrl(id));
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("QR_NOT_CONFIGURED");

    const service = createStudentQrService(prisma, { cipher });
    expect(await service.createMissing()).toEqual({ created: 1, skipped: 0 });
    expect(await service.createMissing()).toEqual({ created: 0, skipped: 0 });
    expect(await liveCodes(id)).toBe(1);
  });
});
