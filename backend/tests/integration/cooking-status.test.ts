import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClosureService } from "../../src/modules/closures/closure.service.js";
import { createPgNotificationHub } from "../../src/modules/notifications/hub.js";
import { createTodayService } from "../../src/modules/operations/today.service.js";
import { buildTestApp } from "../helpers/app.js";
import { actorOf, as, at, buildWorld, day, kitchenOf, messwala, type World } from "../helpers/billing-engine.js";
import { createCapturingLogger } from "../helpers/capture-logger.js";
import { createTestPrisma } from "../helpers/db.js";
import { getTestDatabaseUrl } from "../helpers/test-database.js";

/**
 * Dashboard S1: the kitchen sets each of today's meals to Not started → Cooking → Ready; the messwala's Today read shows
 * it, with who and when. Mess A is UTC; Lunch 12:00–14:30 and Dinner 19:00–21:30 every day; Breakfast has no service
 * time. Fixed clocks for the service; HTTP for access rules; the database listener for live delivery.
 */

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
let w: World;
let D: string;
const svc = (t: Date) => createTodayService(prisma, { clock: () => t });
const kitchen = () => kitchenOf(w.messA, w.kitchenMemberId);
const set = (t: Date, mealTypeId: string, status: "NOT_STARTED" | "COOKING" | "READY", date = t.toISOString().slice(0, 10)) =>
  svc(t).setCooking(kitchen(), { date, mealTypeId, status }, actorOf(w.kitchen));
const cookingOf = async (t: Date, mealTypeId: string, audience: "MESSWALA" | "KITCHEN" = "MESSWALA") =>
  (await svc(t).today(audience === "MESSWALA" ? messwala(w.messA) : kitchen(), audience)).meals.find((m) => m.mealTypeId === mealTypeId)!.cooking;
const codeOf = (p: Promise<unknown>) => p.then(() => "resolved", (e: { code?: string }) => e.code ?? String(e));

beforeAll(async () => {
  w = await buildWorld(prisma);
  D = day(w.m(0), 10);
}, 60_000);

describe("cooking status (Today S1)", () => {
  it("starts as Not started; moves one step at a time, records who and when, and shows on both Today reads", async () => {
    const ledgerBefore = await prisma.ledgerEntry.count({ where: { messId: w.messA } });
    expect(await cookingOf(at(D, "08:00"), w.meal.Lunch)).toEqual({ status: "NOT_STARTED", updatedAt: null, updatedByName: null });

    expect(await set(at(D, "09:15"), w.meal.Lunch, "COOKING")).toMatchObject({ changed: true, status: "COOKING", updatedAt: `${D}T09:15:00.000Z`, updatedByName: "Kitchen" });
    expect(await cookingOf(at(D, "09:20"), w.meal.Lunch)).toEqual({ status: "COOKING", updatedAt: `${D}T09:15:00.000Z`, updatedByName: "Kitchen" });
    expect((await cookingOf(at(D, "09:20"), w.meal.Lunch, "KITCHEN")).status).toBe("COOKING");
    expect((await cookingOf(at(D, "09:20"), w.meal.Dinner)).status).toBe("NOT_STARTED"); // per meal

    // Skipping a step is refused; a step back corrects a mistake.
    expect(await codeOf(set(at(D, "09:30"), w.meal.Dinner, "READY"))).toBe("INVALID_COOKING_TRANSITION");
    await set(at(D, "11:40"), w.meal.Lunch, "READY");
    expect(await codeOf(set(at(D, "11:41"), w.meal.Lunch, "NOT_STARTED"))).toBe("INVALID_COOKING_TRANSITION");
    await set(at(D, "11:42"), w.meal.Lunch, "COOKING");
    await set(at(D, "11:50"), w.meal.Lunch, "READY");

    // The same status again changes nothing (no new time, no audit entry).
    const audits = () => prisma.auditLog.count({ where: { messId: w.messA, action: "meal.cooking_status_changed" } });
    const before = await audits();
    expect(await set(at(D, "12:30"), w.meal.Lunch, "READY")).toMatchObject({ changed: false, status: "READY", updatedAt: `${D}T11:50:00.000Z` });
    expect(await audits()).toBe(before);
    expect(before).toBe(4);
    const last = await prisma.auditLog.findFirstOrThrow({ where: { messId: w.messA, action: "meal.cooking_status_changed" }, orderBy: { createdAt: "desc" } });
    expect(last).toMatchObject({ targetType: "meal_type", targetId: w.meal.Lunch, metadata: { date: D, from: "COOKING", to: "READY" } });

    // Kept apart from collections and billing: no pass, collection or ledger rows were written.
    expect(await prisma.mealCollection.count({ where: { messId: w.messA } })).toBe(0);
    expect(await prisma.ledgerEntry.count({ where: { messId: w.messA } })).toBe(ledgerBefore);
  });

  it("is for the mess's today only: another date is refused, and each date has its own status", async () => {
    const E = day(w.m(0), 12);
    // Yesterday's or tomorrow's meal cannot be changed, even by a screen left open.
    expect(await codeOf(set(at(E, "09:00"), w.meal.Lunch, "COOKING", day(w.m(0), 11)))).toBe("NOT_TODAY");
    expect(await codeOf(set(at(E, "09:00"), w.meal.Lunch, "COOKING", day(w.m(0), 13)))).toBe("NOT_TODAY");
    // The last minute of the day is still today; one minute later it is not.
    await set(at(E, "23:59"), w.meal.Dinner, "COOKING");
    expect(await codeOf(set(at(day(w.m(0), 13), "00:00"), w.meal.Dinner, "READY", E))).toBe("NOT_TODAY");
    // A new day starts at Not started.
    expect((await cookingOf(at(day(w.m(0), 13), "08:00"), w.meal.Dinner)).status).toBe("NOT_STARTED");
    expect((await cookingOf(at(E, "23:59"), w.meal.Dinner)).status).toBe("COOKING");
  });

  it("refuses closed meals, meals without a service time today, and unknown meals", async () => {
    const F = day(w.m(0), 14);
    await createClosureService(prisma, { clock: () => at(F, "08:00") }).create(
      messwala(w.messA),
      { date: F, kind: "EMERGENCY", wholeDay: false, mealTypeIds: [w.meal.Dinner], reason: "Gas leak" },
      actorOf(w.boss),
    );
    expect(await codeOf(set(at(F, "09:00"), w.meal.Dinner, "COOKING"))).toBe("MEAL_CLOSED");
    expect(await codeOf(set(at(F, "09:00"), w.meal.Lunch, "COOKING"))).toBe("resolved");
    expect(await codeOf(set(at(F, "09:00"), w.meal.Breakfast, "COOKING"))).toBe("MEAL_NOT_AVAILABLE");
    expect(await codeOf(set(at(F, "09:00"), "0190beef-0000-7000-8000-000000000099", "COOKING"))).toBe("NOT_FOUND");
  });

  it("kitchen staff only, their own mess only; no student or billing data in the answer", async () => {
    const url = "/api/v1/kitchen/cooking";
    const today = new Date().toISOString().slice(0, 10); // mess A is UTC
    // The messwala sees the status but does not set it; a messwala of another mess has no kitchen membership at all.
    // (The kitchen routes answer as if the route were not there for anyone without a kitchen membership.)
    for (const who of [w.boss, w.bossB]) expect([403, 404]).toContain((await as(w.server, who).post(url, { date: today, mealTypeId: w.meal.Lunch, status: "COOKING" })).status);
    expect(await prisma.mealCookingStatus.count({ where: { messId: w.messA, date: new Date(`${today}T00:00:00Z`) } })).toBe(0);
    // Another mess's meal is not found from mess A's kitchen (the mess comes from the membership, never the request).
    const typeB = await prisma.mealType.findFirstOrThrow({ where: { messId: w.messB }, select: { id: true } });
    const other = await as(w.server, w.kitchen).post(url, { date: today, mealTypeId: typeB.id, status: "COOKING", messId: w.messB });
    expect(other.status).toBe(404);
    // Validation.
    expect((await as(w.server, w.kitchen).post(url, { date: today, mealTypeId: w.meal.Lunch, status: "BURNT" })).status).toBe(400);
    expect((await as(w.server, w.kitchen).post(url, { mealTypeId: w.meal.Lunch, status: "COOKING" })).status).toBe(400);
    // The permission passes for the kitchen (service times start tomorrow in this world, so today's meal is not served).
    const ok = await as(w.server, w.kitchen).post(url, { date: today, mealTypeId: w.meal.Lunch, status: "COOKING" });
    expect(ok.status).toBe(409);
    expect(ok.body.error.code).toBe("MEAL_NOT_AVAILABLE");

    const result = await set(at(day(w.m(0), 16), "09:00"), w.meal.Lunch, "COOKING");
    expect(Object.keys(result).sort()).toEqual(["changed", "date", "mealTypeId", "status", "updatedAt", "updatedByName"]);
    // The messwala's own Today read and the kitchen's carry it; the kitchen's still has no attention items.
    const k = await svc(at(day(w.m(0), 16), "09:05")).today(kitchen(), "KITCHEN");
    expect(k.attention).toEqual([]);
    expect(JSON.stringify(k)).not.toMatch(/Ravi|Priya|\+91|paise/i);
  });

  it("live: a committed change reaches the messwala's and the kitchen's streams of that mess only", async () => {
    const capture = createCapturingLogger();
    const hub = createPgNotificationHub(getTestDatabaseUrl(), capture.logger);
    const server = buildTestApp({ prisma, notificationHub: hub }).app.listen(0);
    try {
      await expect.poll(() => capture.lines().filter((l) => l["msg"] === "Notification listener ready").length, { timeout: 10_000 }).toBe(1);
      const port = (server.address() as AddressInfo).port;
      const open = async (path: string, cookie: string) => {
        const res = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { Cookie: cookie } });
        expect(res.status).toBe(200);
        const reader = res.body!.getReader();
        const s = { text: "", reader };
        const until = async (needle: string) => {
          while (!s.text.includes(needle)) {
            const { value, done } = await reader.read();
            if (done) break;
            s.text += new TextDecoder().decode(value);
          }
        };
        await until("retry:");
        return { s, until };
      };
      const boss = await open(`/api/v1/messes/${w.messA}/notifications/stream`, w.boss.cookie);
      const kit = await open("/api/v1/kitchen/notifications/stream", w.kitchen.cookie);
      const bossB = await open(`/api/v1/messes/${w.messB}/notifications/stream`, w.bossB.cookie);

      await set(at(day(w.m(0), 18), "10:00"), w.meal.Dinner, "COOKING");
      const event = `event: cooking\ndata: {"mealTypeId":"${w.meal.Dinner}"}`;
      await boss.until(event);
      await kit.until(event);
      expect(boss.s.text).toContain(event);
      expect(kit.s.text).toContain(event);
      // A refused change writes nothing, so nothing is announced; another mess hears nothing either.
      await expect(set(at(day(w.m(0), 18), "10:01"), w.meal.Lunch, "READY")).rejects.toMatchObject({ code: "INVALID_COOKING_TRANSITION" });
      await set(at(day(w.m(0), 18), "10:02"), w.meal.Lunch, "COOKING");
      await boss.until(w.meal.Lunch);
      expect(boss.s.text.match(/event: cooking/g)).toHaveLength(2);
      expect(bossB.s.text).not.toContain("event: cooking");
      for (const r of [boss, kit, bossB]) await r.s.reader.cancel();
    } finally {
      await hub.close();
      await new Promise((resolve) => server.close(resolve));
    }
  }, 40_000);
});
