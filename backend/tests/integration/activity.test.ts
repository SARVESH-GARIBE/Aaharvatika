import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { safeDetails } from "../../src/modules/audit/activity.service.js";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/** The messwala's activity log (dashboard S8): one mess's audit rows, read-only, newest first. */

const prisma = createTestPrisma();
let w: World;
const url = (messId = w.messA) => `/api/v1/messes/${messId}/activity`;

beforeAll(async () => {
  w = await buildWorld(prisma);
  const sub = await as(w.server, w.boss).post(`/api/v1/messes/${w.messA}/billing/subscriptions`, { memberId: w.ravi, planVersionId: w.plan.versionId, startsOn: `${w.m(0)}-01` });
  expect(sub.status, JSON.stringify(sub.body)).toBe(201);
  // Another mess's activity, which must never appear in mess A's log.
  expect((await as(w.server, w.bossB).post(`/api/v1/messes/${w.messB}/students/${w.studentB}/name`, { name: "Bina Rao" })).status).toBe(200);
}, 60_000);
afterAll(() => prisma.$disconnect());

describe("activity log", () => {
  it("lists this mess's actions newest first, with the actor and student names and safe details only", async () => {
    const res = await as(w.server, w.boss).get(url());
    expect(res.status).toBe(200);
    expect(res.body.timeZone).toBe("UTC");
    const items = res.body.items as Array<Record<string, unknown>>;
    expect(items.length).toBeGreaterThan(3);
    const times = items.map((i) => i.at as string);
    expect([...times].sort().reverse()).toEqual(times);
    expect(items[0]).toMatchObject({ action: "subscription.started", actorName: "Boss", studentId: w.ravi, studentName: "Ravi Kumar", details: { startsOn: `${w.m(0)}-01` } });
    expect(items.find((i) => i.action === "member.added" && i.studentId === w.priya)).toMatchObject({ studentName: "Priya Sharma" });
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/\+91|ipAddress|"planVersionId"|"memberId"/);
    // Mess B's rename and its student never appear.
    expect(items.some((i) => i.studentId === w.studentB)).toBe(false);
    const rows = await prisma.auditLog.findMany({ where: { messId: w.messA }, select: { id: true } });
    expect(items.every((i) => rows.some((r) => r.id === i.id))).toBe(true);
  });

  it("pages with an opaque cursor without gaps or repeats, and filters by category", async () => {
    const all = (await as(w.server, w.boss).get(url()).query({ limit: 100 })).body.items as Array<{ id: string }>;
    const seen: string[] = [];
    let before: string | undefined;
    for (let i = 0; i < 50; i += 1) {
      const page = await as(w.server, w.boss).get(url()).query({ limit: 3, ...(before ? { before } : {}) });
      expect(page.status).toBe(200);
      seen.push(...page.body.items.map((x: { id: string }) => x.id));
      before = page.body.nextCursor ?? undefined;
      if (!before) break;
    }
    expect(seen).toEqual(all.map((x) => x.id));
    expect((await as(w.server, w.boss).get(url()).query({ before: "not-a-cursor" })).status).toBe(400);
    expect((await as(w.server, w.boss).get(url()).query({ category: "nope" })).status).toBe(400);

    const billing = (await as(w.server, w.boss).get(url()).query({ category: "billing" })).body.items as Array<{ action: string }>;
    expect(billing.length).toBeGreaterThan(0);
    expect(billing.every((i) => /^(billing|billing_\w+|subscription|payment|refund|ledger|meal_adjustment)\./.test(i.action))).toBe(true);
    const students = (await as(w.server, w.boss).get(url()).query({ category: "students" })).body.items as Array<{ action: string }>;
    expect(students.length).toBeGreaterThan(0);
    expect(students.every((i) => /^(member|students)\./.test(i.action))).toBe(true);
  });

  it("is messwala-only and mess-scoped: kitchen 403, another mess's messwala 404, signed out 401", async () => {
    expect((await as(w.server, w.kitchen).get(url())).status).toBe(403);
    expect((await as(w.server, w.bossB).get(url())).status).toBe(404);
    const own = await as(w.server, w.bossB).get(url(w.messB));
    expect(own.status).toBe(200);
    expect(own.body.items.some((i: { studentId: string | null }) => i.studentId === w.ravi)).toBe(false);
    const { default: request } = await import("supertest");
    expect((await request(w.server).get(url())).status).toBe(401);
  });

  it("never shows contact details, secrets or raw ids among the details", () => {
    expect(safeDetails({ phone: "+919876500001", email: "a@b.c", ipAddress: "1.2.3.4", tokenHash: "x", code: "ABCD", memberId: "id", passIds: ["a"], amountPaise: 5, reason: "Wrong student", ok: true, nested: { a: 1 } })).toEqual({
      amountPaise: 5,
      reason: "Wrong student",
      ok: true,
    });
    expect(safeDetails(null)).toEqual({});
    expect(safeDetails(["a"])).toEqual({});
  });
});
