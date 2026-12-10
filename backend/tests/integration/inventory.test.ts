import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";
import { addDays } from "../../src/modules/menus/domain/calendar.js";

/**
 * Inventory: messwala only; ingredients in a fixed unit; balances kept by the database from append-only movements
 * (never negative, never future-dated, never edited); every change audited; kitchen staff have no access at all.
 */

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
let w: World;
let today: string;
const base = () => `/api/v1/messes/${w.messA}/inventory`;
const boss = () => as(w.server, w.boss);
const patch = (url: string, body: object) => import("supertest").then(({ default: request }) => request(w.server).patch(url).set("Cookie", w.boss.cookie).send(body));

async function ingredient(name: string, unit: string, lowStockLevel: string | null = null): Promise<string> {
  const res = await boss().post(`${base()}/items`, { name, unit, lowStockLevel });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}
const move = (itemId: string, body: object) => boss().post(`${base()}/items/${itemId}/movements`, { occurredOn: today, ...body });

beforeAll(async () => {
  w = await buildWorld(prisma);
  today = new Date().toISOString().slice(0, 10); // mess A runs in UTC
}, 120_000);

describe("inventory", () => {
  it("purchases, usage, wastage and a count keep the balance; low stock shows; history has dates, quantities, reasons and costs", async () => {
    const rice = await ingredient("Basmati rice", "KG", "10");
    expect((await move(rice, { kind: "PURCHASE", quantity: "25.5", costPaise: 255_000, supplier: "Sharma Traders" })).status).toBe(201);
    const used = await move(rice, { kind: "USAGE", quantity: "12.25", reason: "Lunch and dinner" });
    expect(used.status).toBe(201);
    expect(used.body.item).toMatchObject({ balance: "13.25", low: false });
    expect(used.body.movement).toMatchObject({ kind: "USAGE", quantity: "-12.25", balanceAfter: "13.25", occurredOn: today, recordedBy: "Boss" });

    // Wastage needs a reason; more than is in stock is refused with what is available.
    expect((await move(rice, { kind: "WASTAGE", quantity: "1" })).status).toBe(400);
    const tooMuch = await move(rice, { kind: "USAGE", quantity: "20" });
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.body.error).toMatchObject({ code: "INSUFFICIENT_STOCK", details: { available: "13.25" } });
    expect((await move(rice, { kind: "WASTAGE", quantity: "0.25", reason: "Got wet in the store" })).body.item.balance).toBe("13");

    // A physical count sets the balance; the difference is what is recorded.
    const count = await move(rice, { kind: "ADJUSTMENT", countedQuantity: "9.5", reason: "Monthly stock count" });
    expect(count.body.movement).toMatchObject({ quantity: "-3.5", balanceAfter: "9.5" });
    expect(count.body.item).toMatchObject({ balance: "9.5", low: true });
    expect((await move(rice, { kind: "ADJUSTMENT", countedQuantity: "9.5", reason: "Again" })).body.error.code).toBe("STOCK_COUNT_UNCHANGED");

    const list = await boss().get(`${base()}/items`);
    expect(list.body).toMatchObject({ businessDate: today, lowCount: 1 });
    expect(list.body.items.find((i: { id: string }) => i.id === rice)).toMatchObject({ unit: "KG", balance: "9.5", lowStockLevel: "10", low: true });

    const history = await boss().get(`${base()}/movements?itemId=${rice}`);
    expect(history.body.items.map((m: { kind: string; quantity: string; balanceAfter: string }) => [m.kind, m.quantity, m.balanceAfter])).toEqual([
      ["ADJUSTMENT", "-3.5", "9.5"],
      ["WASTAGE", "-0.25", "13"],
      ["USAGE", "-12.25", "13.25"],
      ["PURCHASE", "+25.5", "25.5"],
    ]);
    expect(history.body.items[3]).toMatchObject({ costPaise: 255_000, supplier: "Sharma Traders", reason: null });
    expect(history.body.items[1]).toMatchObject({ reason: "Got wet in the store", costPaise: null });

    // Paging, newest first.
    const first = await boss().get(`${base()}/movements?itemId=${rice}&limit=3`);
    const second = await boss().get(`${base()}/movements?itemId=${rice}&limit=3&before=${first.body.nextCursor}`);
    expect([...first.body.items, ...second.body.items].map((m: { id: string }) => m.id)).toEqual(history.body.items.map((m: { id: string }) => m.id));
    expect(second.body.nextCursor).toBeNull();
  });

  it("validates units, quantities, dates and names", async () => {
    const eggs = await ingredient("Eggs", "PIECE");
    expect((await move(eggs, { kind: "PURCHASE", quantity: "30.5" })).status).toBe(400); // whole numbers for pieces
    for (const quantity of ["0", "-2", "abc", "1.2345", "2000000"]) expect((await move(eggs, { kind: "STOCK_IN", quantity })).status, quantity).toBe(400);
    expect((await move(eggs, { kind: "STOCK_IN", quantity: "30", occurredOn: addDays(today, 1) })).body.error.code).toBe("STOCK_DATE_IN_FUTURE");
    expect((await move(eggs, { kind: "STOCK_IN", quantity: "30", occurredOn: addDays(today, -40) })).body.error.code).toBe("STOCK_DATE_TOO_OLD");
    expect((await move(eggs, { kind: "STOCK_IN", quantity: "30", occurredOn: addDays(today, -2), costPaise: 100 })).status).toBe(201); // cost ignored outside purchases
    expect((await boss().get(`${base()}/movements?itemId=${eggs}`)).body.items[0]).toMatchObject({ occurredOn: addDays(today, -2), costPaise: null });

    expect((await boss().post(`${base()}/items`, { name: "  eggs ", unit: "PIECE" })).body.error.code).toBe("INGREDIENT_NAME_TAKEN");
    expect((await boss().post(`${base()}/items`, { name: "Oil", unit: "BARREL" })).status).toBe(400);
    expect((await boss().post(`${base()}/items`, { name: "Bread", unit: "PACKET", lowStockLevel: "1.5" })).status).toBe(400);
    expect((await boss().post(`${base()}/items/not-an-id/movements`, { kind: "STOCK_IN", quantity: "1", occurredOn: today })).status).toBe(404);
  });

  it("archived ingredients take no stock until restored; the unit never changes; every change is audited under Inventory", async () => {
    const oil = await ingredient("Sunflower oil", "LITRE", "5");
    await move(oil, { kind: "PURCHASE", quantity: "15", costPaise: 270_000 });
    const archived = await patch(`${base()}/items/${oil}`, { archived: true, name: "Sunflower oil (old brand)", lowStockLevel: null });
    expect(archived.body).toMatchObject({ archived: true, name: "Sunflower oil (old brand)", lowStockLevel: null, balance: "15" });
    expect((await move(oil, { kind: "USAGE", quantity: "1" })).body.error.code).toBe("INGREDIENT_ARCHIVED");
    expect((await boss().get(`${base()}/items`)).body.items.some((i: { id: string }) => i.id === oil)).toBe(false);
    expect((await boss().get(`${base()}/items?archived=include`)).body.items.some((i: { id: string }) => i.id === oil)).toBe(true);
    expect((await patch(`${base()}/items/${oil}`, { archived: false })).body.archived).toBe(false);
    expect((await move(oil, { kind: "USAGE", quantity: "1" })).status).toBe(201);
    expect((await patch(`${base()}/items/${oil}`, { unit: "KG" })).status).toBe(400); // not a changeable field

    const activity = await boss().get(`/api/v1/messes/${w.messA}/activity?category=inventory`);
    const actions = activity.body.items.map((e: { action: string }) => e.action);
    expect(actions).toContain("inventory.item_created");
    expect(actions).toContain("inventory.item_updated");
    expect(actions).toContain("inventory.stock_recorded");
    expect(activity.body.items.find((e: { action: string; details: Record<string, unknown> }) => e.action === "inventory.stock_recorded" && e.details["kind"] === "PURCHASE" && e.details["ingredient"] === "Sunflower oil")?.details).toMatchObject({ quantity: "+15", costPaise: 270_000 });
  });

  it("the database keeps the history append-only and the balance honest, whatever the caller does", async () => {
    const dal = await ingredient("Toor dal", "KG");
    const { body } = await move(dal, { kind: "PURCHASE", quantity: "5" });
    const id = body.movement.id as string;
    await expect(prisma.$executeRaw`UPDATE stock_movements SET quantity_milli = 99000 WHERE id = ${id}::uuid`).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRaw`DELETE FROM stock_movements WHERE id = ${id}::uuid`).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRaw`UPDATE inventory_items SET balance_milli = 1 WHERE id = ${dal}::uuid`).rejects.toThrow(/only through a stock movement/);
    await expect(prisma.$executeRaw`UPDATE inventory_items SET unit = 'GRAM' WHERE id = ${dal}::uuid`).rejects.toThrow(/fixed/);
    await expect(prisma.$executeRaw`DELETE FROM inventory_items WHERE id = ${dal}::uuid`).rejects.toThrow(/never deleted/);
    const raw = (qty: number, kind = "USAGE", messId = w.messA) =>
      prisma.$executeRaw`INSERT INTO stock_movements (id, mess_id, item_id, kind, quantity_milli, balance_after_milli, occurred_on, recorded_by)
        VALUES (gen_random_uuid(), ${messId}::uuid, ${dal}::uuid, ${kind}::stock_movement_kind, ${qty}, 0, ${today}::date, ${w.boss.id}::uuid)`;
    await expect(raw(-6000)).rejects.toThrow(/not enough stock/);
    await expect(raw(1000)).rejects.toThrow(/stock_movements_quantity/); // usage must be negative
    await expect(raw(-1000, "USAGE", w.messB)).rejects.toThrow(); // another mess's ingredient

    // Two simultaneous usages that together exceed the stock: exactly one wins.
    const results = await Promise.all([move(dal, { kind: "USAGE", quantity: "3" }), move(dal, { kind: "USAGE", quantity: "3" })]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await boss().get(`${base()}/items/${dal}`)).body.balance).toBe("2");
    const [sum] = await prisma.$queryRaw<{ s: bigint }[]>`SELECT sum(quantity_milli)::bigint AS s FROM stock_movements WHERE item_id = ${dal}::uuid`;
    expect(Number(sum!.s)).toBe(2000);
  });

  it("messwala only and own mess only: kitchen staff and other messes get nothing", async () => {
    const salt = await ingredient("Salt", "KG");
    const kitchen = as(w.server, w.kitchen);
    for (const res of [
      await kitchen.get(`${base()}/items`),
      await kitchen.get(`${base()}/items/${salt}`),
      await kitchen.get(`${base()}/movements`),
      await kitchen.post(`${base()}/items`, { name: "Sugar", unit: "KG" }),
      await kitchen.post(`${base()}/items/${salt}/movements`, { kind: "USAGE", quantity: "1", occurredOn: today }),
    ]) expect(res.status).toBe(403);
    expect((await as(w.server, w.kitchen).get("/api/v1/kitchen/inventory")).status).toBe(404);

    const other = as(w.server, w.bossB);
    expect([403, 404]).toContain((await other.get(`${base()}/items`)).status);
    // Bina's mess cannot reach mess A's ingredient through its own mess either.
    expect((await other.get(`/api/v1/messes/${w.messB}/inventory/items/${salt}`)).status).toBe(404);
    expect((await other.post(`/api/v1/messes/${w.messB}/inventory/items/${salt}/movements`, { kind: "STOCK_IN", quantity: "1", occurredOn: today })).status).toBe(404);
    expect((await other.get(`/api/v1/messes/${w.messB}/inventory/items`)).body.items).toEqual([]);
  });

  describe("low-stock alerts (S6)", () => {
    const alerts = (itemId: string) =>
      prisma.notification.findMany({ where: { messId: w.messA, kind: "inventory_low", link: { endsWith: itemId } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

    it("alerts once when stock crosses to the low level, never again while it stays low, and again after a refill", async () => {
      const milk = await ingredient("Milk", "LITRE", "10");
      await move(milk, { kind: "PURCHASE", quantity: "25" }); // never low: no alert
      await move(milk, { kind: "USAGE", quantity: "12" }); // 13: still above
      expect(await alerts(milk)).toHaveLength(0);

      await move(milk, { kind: "USAGE", quantity: "3" }); // 10: at the level → crossing
      const [first] = await alerts(milk);
      expect(first).toMatchObject({ audience: "MESSWALA", severity: "WARNING", important: true, title: "Low stock: Milk", body: "10 litre left (low at 10 litre).", link: `/m/${w.messA}/inventory/${milk}` });

      await move(milk, { kind: "USAGE", quantity: "2" }); // still low
      await move(milk, { kind: "WASTAGE", quantity: "1", reason: "Went sour" });
      await move(milk, { kind: "ADJUSTMENT", countedQuantity: "6", reason: "Counted" });
      expect(await alerts(milk)).toHaveLength(1);

      await move(milk, { kind: "PURCHASE", quantity: "20" }); // 26: replenished
      expect(await alerts(milk)).toHaveLength(1);
      await move(milk, { kind: "USAGE", quantity: "17" }); // 9: dropped again → a new alert
      expect(await alerts(milk)).toHaveLength(2);

      // The alert is unread for the messwala, even the one who recorded the usage, and is in their list.
      const list = await boss().get(`/api/v1/messes/${w.messA}/notifications`);
      expect(list.body.items.find((n: { id: string }) => n.id === first!.id)).toMatchObject({ read: false, kind: "inventory_low" });
    });

    it("a raised level or a restored ingredient that is already low alerts once; lowering or clearing the level does not", async () => {
      const ghee = await ingredient("Ghee", "KG");
      await move(ghee, { kind: "PURCHASE", quantity: "5" });
      await patch(`${base()}/items/${ghee}`, { lowStockLevel: "6" }); // newly low
      await patch(`${base()}/items/${ghee}`, { lowStockLevel: "7" }); // still low
      await patch(`${base()}/items/${ghee}`, { name: "Desi ghee" }); // unrelated change
      expect(await alerts(ghee)).toHaveLength(1);

      await patch(`${base()}/items/${ghee}`, { lowStockLevel: "2" }); // above the level now
      await patch(`${base()}/items/${ghee}`, { lowStockLevel: null });
      expect(await alerts(ghee)).toHaveLength(1);

      await patch(`${base()}/items/${ghee}`, { lowStockLevel: "8", archived: true }); // archived: not "active", no alert
      expect(await alerts(ghee)).toHaveLength(1);
      await patch(`${base()}/items/${ghee}`, { archived: false }); // back in use and low
      expect(await alerts(ghee)).toHaveLength(2);
    });

    it("simultaneous movements around the level produce exactly one alert", async () => {
      const sugar = await ingredient("Sugar", "KG", "10");
      await move(sugar, { kind: "PURCHASE", quantity: "11" });
      const results = await Promise.all([move(sugar, { kind: "USAGE", quantity: "1" }), move(sugar, { kind: "USAGE", quantity: "1" })]);
      expect(results.map((r) => r.status)).toEqual([201, 201]);
      expect((await boss().get(`${base()}/items/${sugar}`)).body.balance).toBe("9");
      expect(await alerts(sugar)).toHaveLength(1);
    });

    it("never reaches kitchen staff, and a refused movement alerts nobody", async () => {
      const paneer = await ingredient("Paneer", "KG", "2");
      await move(paneer, { kind: "PURCHASE", quantity: "3" });
      expect((await move(paneer, { kind: "USAGE", quantity: "5" })).status).toBe(409); // refused: nothing written
      expect(await alerts(paneer)).toHaveLength(0);
      await move(paneer, { kind: "USAGE", quantity: "2" });
      expect(await alerts(paneer)).toHaveLength(1);

      expect(await prisma.notification.count({ where: { kind: "inventory_low", audience: "KITCHEN_STAFF" } })).toBe(0);
      const kitchen = await as(w.server, w.kitchen).get("/api/v1/kitchen/notifications?limit=50");
      expect(kitchen.status).toBe(200);
      expect(JSON.stringify(kitchen.body)).not.toMatch(/inventory|Paneer|Low stock/);
    });
  });
});
