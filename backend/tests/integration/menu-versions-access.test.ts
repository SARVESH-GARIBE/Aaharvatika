import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as, buildWorld, day, publishRange, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * Version comparison reads two snapshots through the existing version-history routes. Those reads are messwala
 * only (`menus:manage`), scoped to the caller's mess, and never write: published versions stay as they were.
 */

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
let w: World;
let D: string;
const versions = (messId: string, date: string, mealTypeId: string) => `/api/v1/messes/${messId}/published-menus/${date}/meals/${mealTypeId}/versions`;

beforeAll(async () => {
  w = await buildWorld(prisma);
  D = day(w.m(0), 2);
  await publishRange(w, D, D);
  const base = `/api/v1/messes/${w.messA}`;
  expect((await as(w.server, w.boss).put(`${base}/menu-days/${D}/overrides/${w.meal.Lunch}`, { kind: "CONTENT", items: [{ name: "Dal" }, { name: "Kheer" }] })).status).toBe(200);
  await publishRange(w, D, D);
}, 120_000);

describe("published menu versions for comparison", () => {
  it("the messwala reads both versions of a meal; the reads change nothing", async () => {
    const snapshot = () => prisma.publishedMeal.findMany({ where: { messId: w.messA }, orderBy: [{ date: "asc" }, { mealTypeId: "asc" }, { version: "asc" }], include: { items: true } });
    const before = JSON.stringify(await snapshot());
    const list = await as(w.server, w.boss).get(versions(w.messA, D, w.meal.Lunch));
    expect(list.status).toBe(200);
    expect(list.body.items.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    const [v1, v2] = await Promise.all([1, 2].map((n) => as(w.server, w.boss).get(`${versions(w.messA, D, w.meal.Lunch)}/${n}`)));
    expect(v1!.body.items.map((i: { name: string }) => i.name)).toEqual(["Dal", "Rice"]);
    expect(v2!.body.items.map((i: { name: string }) => i.name)).toEqual(["Dal", "Kheer"]);
    expect(v1!.body.contentHash).not.toBe(v2!.body.contentHash);
    expect(JSON.stringify(await snapshot())).toBe(before);
  });

  it("a missing version is 404; kitchen staff are refused; another mess cannot read them", async () => {
    expect((await as(w.server, w.boss).get(`${versions(w.messA, D, w.meal.Lunch)}/9`)).status).toBe(404);
    expect((await as(w.server, w.kitchen).get(versions(w.messA, D, w.meal.Lunch))).status).toBe(403);
    expect((await as(w.server, w.kitchen).get(`${versions(w.messA, D, w.meal.Lunch)}/1`)).status).toBe(403);
    expect([403, 404]).toContain((await as(w.server, w.bossB).get(`${versions(w.messA, D, w.meal.Lunch)}/1`)).status);
    // Mess B's messwala asking about mess A's meal type through their own mess: not one of theirs.
    expect((await as(w.server, w.bossB).get(`${versions(w.messB, D, w.meal.Lunch)}/1`)).status).toBe(404);
  });
});
