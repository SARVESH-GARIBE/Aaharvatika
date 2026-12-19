import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { alertExpiringBatches } from "../../src/modules/inventory/expiry.js";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/** Expiry reminders per purchase batch: messwala only, one alert each, and stock totals that stay exactly right. */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());
let w: World;
let base: string;
let item: string;
let today: string;
const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const boss = () => as(w.server, w.boss);
const buy = (expiresOn: string | undefined, quantity = "5", occurredOn = today) => boss().post(`${base}/items/${item}/movements`, { kind: "PURCHASE", quantity, occurredOn, ...(expiresOn ? { expiresOn } : {}) });
const balance = async () => (await boss().get(`${base}/items/${item}`)).body.balance as string;
const batches = async () => (await boss().get(`${base}/batches`)).body.items as { id: string; expiresOn: string; state: string }[];
const alerts = () => prisma.notification.findMany({ where: { messId: w.messA, kind: "inventory_expiry" } });
const movements = () => prisma.stockMovement.count({ where: { itemId: item } });

beforeAll(async () => {
  w = await buildWorld(prisma);
  base = `/api/v1/messes/${w.messA}/inventory`;
  today = (await boss().get(`${base}/items`)).body.businessDate;
  item = (await boss().post(`${base}/items`, { name: "Curd", unit: "KG", lowStockLevel: null })).body.id;
}, 60_000);

describe("inventory expiry", () => {
  it("tracks a batch per dated purchase and alerts once, now or when it comes near", async () => {
    expect((await buy(day(-1), "1", day(0))).body.error.code).toBe("EXPIRY_BEFORE_PURCHASE");
    expect(await balance()).toBe("0"); // the whole movement was refused
    expect((await buy(day(3))).status).toBe(201);
    expect((await buy(day(30))).status).toBe(201);
    expect((await buy(undefined)).status).toBe(201);
    expect((await buy(day(-2), "2", day(-3))).status).toBe(201); // arrived already past its date
    expect(await balance()).toBe("17");
    expect((await batches()).map((b) => [b.expiresOn, b.state])).toEqual([[day(-2), "EXPIRED"], [day(3), "EXPIRING"], [day(30), "LATER"]]);
    expect((await alerts()).map((a) => [a.audience, a.title]).sort()).toEqual([["MESSWALA", "Expired: Curd"], ["MESSWALA", "Expiring soon: Curd"]]);

    await alertExpiringBatches(prisma);
    expect(await alerts()).toHaveLength(2);
    const later = new Date(Date.parse(`${day(25)}T06:00:00Z`));
    expect(await alertExpiringBatches(prisma, later)).toBe(1);
    expect(await alertExpiringBatches(prisma, later)).toBe(0);
    expect(await alerts()).toHaveLength(3);
  });

  it("used changes no stock; discarded records wastage once; history is kept", async () => {
    const [expired, soon] = await batches();
    const before = await movements();
    expect((await boss().post(`${base}/batches/${soon!.id}/used`)).status).toBe(204);
    expect([await movements(), await balance()]).toEqual([before, "17"]);
    expect((await boss().post(`${base}/batches/${soon!.id}/used`)).body.error.code).toBe("BATCH_ALREADY_CLEARED");

    const url = `${base}/batches/${expired!.id}/discard`;
    expect((await boss().post(url, { quantity: "3", reason: "Gone sour" })).status).toBe(400); // more than it brought in
    const results = await Promise.all([boss().post(url, { quantity: "2", reason: "Gone sour" }), boss().post(url, { quantity: "2", reason: "Gone sour" })]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 409]);
    expect([await movements(), await balance()]).toEqual([before + 1, "15"]);
    const sum = await prisma.stockMovement.aggregate({ where: { itemId: item }, _sum: { quantityMilli: true } });
    expect(sum._sum.quantityMilli).toBe(15_000n);
    expect(await prisma.auditLog.count({ where: { messId: w.messA, action: "inventory.batch_cleared" } })).toBe(2);
    expect((await batches()).map((b) => b.expiresOn)).toEqual([day(30)]);
    await expect(prisma.inventoryBatch.delete({ where: { id: expired!.id } })).rejects.toThrow();
    await expect(prisma.inventoryBatch.update({ where: { id: expired!.id }, data: { expiresOn: new Date() } })).rejects.toThrow();
  });

  it("is closed to kitchen staff and other messes", async () => {
    const [batch] = await batches();
    const other = as(w.server, w.bossB);
    for (const who of [as(w.server, w.kitchen), other]) {
      expect((await who.get(`${base}/batches`)).status).toBeGreaterThanOrEqual(403);
      expect((await who.post(`${base}/batches/${batch!.id}/used`)).status).toBeGreaterThanOrEqual(403);
    }
    expect((await other.post(`/api/v1/messes/${w.messB}/inventory/batches/${batch!.id}/used`)).status).toBe(404);
    expect((await other.get(`/api/v1/messes/${w.messB}/inventory/batches`)).body.items).toEqual([]);
  });
});
