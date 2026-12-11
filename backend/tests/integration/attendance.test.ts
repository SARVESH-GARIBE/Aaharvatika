import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/** Staff attendance: messwala only, one mark per staff per date, audited corrections, no deletes, tenant-scoped. */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
let w: World;
let base: string;
let today: string;
const shift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  w = await buildWorld(prisma);
  base = `/api/v1/messes/${w.messA}/attendance`;
  today = (await as(w.server, w.boss).get(base)).body.businessDate;
}, 60_000);

describe("staff attendance", () => {
  it("marks once per date, refuses duplicates and future dates, and lists the day", async () => {
    const day = await as(w.server, w.boss).get(`${base}?date=${today}`);
    expect(day.status).toBe(200);
    expect(day.body.staff).toEqual([expect.objectContaining({ memberId: w.kitchenMemberId, active: true, record: null })]);

    const marked = await as(w.server, w.boss).post(base, { date: today, memberId: w.kitchenMemberId, status: "PRESENT" });
    expect(marked.status).toBe(201);
    expect(marked.body).toMatchObject({ status: "PRESENT", date: today, corrected: false });

    const again = await as(w.server, w.boss).post(base, { date: today, memberId: w.kitchenMemberId, status: "ABSENT" });
    expect([again.status, again.body.error.code]).toEqual([409, "ALREADY_MARKED"]);
    const future = await as(w.server, w.boss).post(base, { date: shift(today, 1), memberId: w.kitchenMemberId, status: "PRESENT" });
    expect([future.status, future.body.error.code]).toEqual([409, "FUTURE_DATE"]);
    expect((await as(w.server, w.boss).post(base, { date: today, memberId: w.kitchenMemberId, status: "LATE" })).status).toBe(400);
    expect((await as(w.server, w.boss).get(`${base}?date=${today}`)).body.staff[0].record.status).toBe("PRESENT");
  });

  it("corrects only through Correct, with a reason and a before/after audit; records cannot be deleted", async () => {
    const yesterday = shift(today, -1);
    const { body: rec } = await as(w.server, w.boss).post(base, { date: yesterday, memberId: w.kitchenMemberId, status: "ABSENT" });
    expect((await as(w.server, w.boss).put(`${base}/records/${rec.id}`, { status: "ON_LEAVE" })).status).toBe(400); // no reason
    const fixed = await as(w.server, w.boss).put(`${base}/records/${rec.id}`, { status: "ON_LEAVE", reason: "Leave was approved" });
    expect(fixed.status).toBe(200);
    expect(fixed.body).toMatchObject({ status: "ON_LEAVE", corrected: true });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { messId: w.messA, action: "attendance.corrected", targetId: rec.id } });
    expect(audit.metadata).toMatchObject({ from: "ABSENT", to: "ON_LEAVE", reason: "Leave was approved", date: yesterday });
    expect(await prisma.auditLog.count({ where: { messId: w.messA, action: "attendance.marked" } })).toBe(2);
    await expect(prisma.staffAttendance.delete({ where: { id: rec.id } })).rejects.toThrow();
  });

  it("summarises the month and exports CSV", async () => {
    const month = await as(w.server, w.boss).get(`${base}/month?month=${today.slice(0, 7)}`);
    expect(month.status).toBe(200);
    const sameMonth = shift(today, -1).slice(0, 7) === today.slice(0, 7);
    expect(month.body.summary[0]).toMatchObject({ memberId: w.kitchenMemberId, present: 1, absent: 0, onLeave: sameMonth ? 1 : 0 });
    const csv = await as(w.server, w.boss).get(`${base}/month.csv?month=${today.slice(0, 7)}`);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.text).toContain("Date,Staff,Status,Marked by,Corrected");
    expect(csv.text).toContain(`${today},`);
  });

  it("is messwala-only and tenant-scoped", async () => {
    // Kitchen staff: no access at all.
    expect((await as(w.server, w.kitchen).get(base)).status).toBe(403);
    expect((await as(w.server, w.kitchen).post(base, { date: today, memberId: w.kitchenMemberId, status: "PRESENT" })).status).toBe(403);
    // Another mess's owner: neither mess A's page nor its records.
    expect((await as(w.server, w.bossB).get(base)).status).toBe(404);
    const rec = await prisma.staffAttendance.findFirstOrThrow({ where: { messId: w.messA } });
    const B = `/api/v1/messes/${w.messB}/attendance`;
    expect((await as(w.server, w.bossB).put(`${B}/records/${rec.id}`, { status: "ABSENT", reason: "Trying across messes" })).status).toBe(404);
    expect((await as(w.server, w.bossB).post(B, { date: today, memberId: w.kitchenMemberId, status: "ABSENT" })).status).toBe(404);
    expect((await as(w.server, w.bossB).get(`${B}?date=${today}`)).body.staff).toEqual([]);
  });
});
