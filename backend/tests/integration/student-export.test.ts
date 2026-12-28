import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildTestApp } from "../helpers/app.js";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/** The student CSV / Excel / PDF download: this mess's students only, messwala only, and every download is on record. */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
let w: World;
let server: World["server"];
let base: string;
const download = (path: string, who: World["boss"] | null = w.boss) => {
  const req = request(server).get(path);
  return (who ? req.set("Cookie", who.cookie) : req).buffer(true).parse((res, cb) => {
    const chunks: Buffer[] = [];
    res.on("data", (c: Buffer) => chunks.push(c));
    res.on("end", () => cb(null, Buffer.concat(chunks)));
  });
};
const text = (res: request.Response) => Buffer.from(res.body).toString("utf8");

beforeAll(async () => {
  w = await buildWorld(prisma);
  server = buildTestApp({ prisma }).app as unknown as World["server"];
  base = `/api/v1/messes/${w.messA}/students/export`;
}, 60_000);

describe("student export", () => {
  it("downloads a CSV of this mess's active students with name, number and status", async () => {
    const res = await download(`${base}?format=csv`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["cache-control"]).toContain("no-store");
    expect(res.headers["content-disposition"]).toMatch(/^attachment; filename="students_\d{4}-\d{2}-\d{2}\.csv"$/);
    const csv = text(res);
    expect(csv.startsWith("\uFEFFName,Mobile number,Status,WhatsApp confirmed,Enrolled on,Deactivated on")).toBe(true);
    const list = (await as(server, w.boss).get(`/api/v1/messes/${w.messA}/students?limit=100`)).body;
    expect(list.total).toBeGreaterThan(0);
    expect(csv.split("\r\n").filter(Boolean)).toHaveLength(list.total + 1);
    for (const s of list.items) expect(csv).toContain(s.name);
  });

  it("downloads an Excel workbook and a PDF", async () => {
    const xlsx = await download(`${base}?format=xlsx`);
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers["content-type"]).toContain("spreadsheetml");
    expect(Buffer.from(xlsx.body).subarray(0, 2).toString("latin1")).toBe("PK");
    const pdf = await download(`${base}?format=pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    expect(Buffer.from(pdf.body).toString("latin1")).toMatch(/^%PDF-1\.4/);
    expect(Buffer.from(pdf.body).toString("latin1")).toContain("Active students");
  });

  it("follows the same filters as the list", async () => {
    const all = (await as(server, w.boss).get(`/api/v1/messes/${w.messA}/students?status=all&limit=100`)).body;
    const csv = text(await download(`${base}?format=csv&status=all`));
    expect(csv.split("\r\n").filter(Boolean)).toHaveLength(all.total + 1);
    const none = text(await download(`${base}?format=csv&q=zzzznomatch`));
    expect(none.split("\r\n").filter(Boolean)).toHaveLength(1);
    expect((await download(`${base}?status=nonsense`)).status).toBe(400);
  });

  it("is the messwala's alone, and never includes another mess's students", async () => {
    expect((await download(base, null)).status).toBe(401);
    expect((await download(base, w.kitchen)).status).toBe(403);
    expect([403, 404]).toContain((await download(base, w.bossB)).status);
    const mine = text(await download(`${base}?format=csv`));
    const theirs = text(await download(`/api/v1/messes/${w.messB}/students/export?format=csv`, w.bossB));
    const namesB = (await as(server, w.bossB).get(`/api/v1/messes/${w.messB}/students?limit=100`)).body.items.map((s: { name: string }) => s.name);
    for (const n of namesB) expect(mine).not.toContain(n);
    const namesA = (await as(server, w.boss).get(`/api/v1/messes/${w.messA}/students?limit=100`)).body.items.map((s: { name: string }) => s.name);
    for (const n of namesA) expect(theirs).not.toContain(n);
  });

  it("records each download, without the students' details", async () => {
    const before = await prisma.auditLog.count({ where: { action: "students.exported", messId: w.messA } });
    await download(`${base}?format=pdf`);
    const rows = await prisma.auditLog.findMany({ where: { action: "students.exported", messId: w.messA }, orderBy: { createdAt: "asc" } });
    expect(rows).toHaveLength(before + 1);
    expect(rows.at(-1)).toMatchObject({ messId: w.messA, actorUserId: w.boss.id, metadata: { format: "pdf", count: expect.any(Number) } });
    expect(JSON.stringify(rows.at(-1)!.metadata)).not.toMatch(/\+91\d/);
  });

  it("does not take /export for a student id", async () => {
    expect((await as(server, w.boss).get(`/api/v1/messes/${w.messA}/students/export`)).status).toBe(200);
  });
});
