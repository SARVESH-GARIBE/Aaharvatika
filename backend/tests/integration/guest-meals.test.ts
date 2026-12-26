import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createPlatformBillingService } from "../../src/modules/platform-billing/platform-billing.service.js";
import { as, buildWorld, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * Guest meals: walk-ins and guests registered ahead, each its own bill, apart from every student's account. Mess A is
 * UTC with two students; mess B is another tenant. Everything goes through the real HTTP stack.
 */
const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

let w: World;
let n = 0;
let today: string;
let tomorrow: string;
const boss = () => as(w.server, w.boss);
const kitchen = () => as(w.server, w.kitchen);
const base = (messId = w.messA) => `/api/v1/messes/${messId}/guest-meals`;
const KITCHEN = "/api/v1/kitchen/guest-meals";
const key = () => `guest-test-key-${++n}-${Date.now()}`;
const dateAfter = (d: string, days: number) => new Date(Date.parse(`${d}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

async function post(who: { cookie: string }, url: string, body: object, k: string | null = key()) {
  const req = request(w.server).post(url).set("Cookie", who.cookie);
  if (k) req.set("Idempotency-Key", k);
  return req.send(body);
}
const entry = (over: Record<string, unknown> = {}) => ({ guestName: "Rahul Verma", serviceDate: today, mealTypeId: w.meal.Lunch, quantity: 2, collectNow: false, ...over });
async function price(mealTypeId = w.meal.Lunch, pricePaise = 8_000, messId = w.messA, who = w.boss) {
  const res = await as(w.server, who).put(`${base(messId)}/prices/${mealTypeId}`, { pricePaise });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}
async function register(over: Record<string, unknown> = {}, who = w.boss) {
  const res = await post(who, base(), entry(over));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; amountPaise: number; paymentState: string; status: string };
}
const pay = (id: string, amountPaise: number, over: Record<string, unknown> = {}, k: string | null = key()) => post(w.boss, `${base()}/${id}/payments`, { amountPaise, method: "CASH", receivedOn: today, ...over }, k);

beforeEach(async () => {
  w = await buildWorld(prisma);
  today = (await prisma.$queryRaw<{ d: string }[]>`SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS d`)[0]!.d;
  tomorrow = dateAfter(today, 1);
}, 60_000);

describe("guest prices", () => {
  it("are set by the messwala per meal; there is no entry for a meal without a price", async () => {
    const before = await boss().get(`${base()}/prices`);
    expect(before.body.items.find((i: { mealTypeId: string }) => i.mealTypeId === w.meal.Lunch).pricePaise).toBeNull();
    const refused = await post(w.boss, base(), entry());
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe("GUEST_PRICE_NOT_SET");
    await price();
    const after = await boss().get(`${base()}/prices`);
    expect(after.body.items.find((i: { mealTypeId: string }) => i.mealTypeId === w.meal.Lunch).pricePaise).toBe(8_000);
  });

  it("cannot be set by kitchen staff, by another mess's messwala, or for another mess's meal", async () => {
    expect((await as(w.server, w.kitchen).put(`${base()}/prices/${w.meal.Lunch}`, { pricePaise: 100 })).status).toBe(403);
    expect((await as(w.server, w.bossB).put(`${base()}/prices/${w.meal.Lunch}`, { pricePaise: 100 })).status).toBe(404);
    expect((await boss().put(`${base()}/prices/00000000-0000-4000-8000-000000000000`, { pricePaise: 100 })).status).toBe(404);
    expect((await boss().put(`${base()}/prices/${w.meal.Lunch}`, { pricePaise: 0 })).status).toBe(400);
  });

  it("a later price change never alters an existing entry", async () => {
    await price();
    const g = await register();
    expect(g.amountPaise).toBe(16_000);
    await price(w.meal.Lunch, 9_500);
    const again = await boss().get(`${base()}/${g.id}`);
    expect(again.body).toMatchObject({ unitPricePaise: 8_000, amountPaise: 16_000 });
    expect((await register()).amountPaise).toBe(19_000);
  });
});

describe("registering and walk-ins", () => {
  beforeEach(() => price());

  it("registers a guest ahead (served later) and records a walk-in as already served", async () => {
    const ahead = await register({ serviceDate: tomorrow, quantity: 3, note: "Birthday lunch" });
    expect(ahead).toMatchObject({ status: "REGISTERED", amountPaise: 24_000, paymentState: "PENDING" });
    const walkIn = await register({ collectNow: true, guestName: "Walk In" });
    expect(walkIn.status).toBe("COLLECTED");
  });

  it("refuses a walk-in for another day, a date far outside the window, a bad name or quantity, and unknown fields", async () => {
    expect((await post(w.boss, base(), entry({ serviceDate: tomorrow, collectNow: true }))).body.error.code).toBe("GUEST_NOT_SERVICE_DATE");
    expect((await post(w.boss, base(), entry({ serviceDate: dateAfter(today, 45) }))).body.error.code).toBe("GUEST_DATE_OUT_OF_RANGE");
    expect((await post(w.boss, base(), entry({ serviceDate: dateAfter(today, -30) }))).body.error.code).toBe("GUEST_DATE_OUT_OF_RANGE");
    expect((await post(w.boss, base(), entry({ guestName: "A" }))).status).toBe(400);
    expect((await post(w.boss, base(), entry({ quantity: 0 }))).status).toBe(400);
    expect((await post(w.boss, base(), entry({ quantity: 51 }))).status).toBe(400);
    expect((await post(w.boss, base(), { ...entry(), amountPaise: 1 })).status).toBe(400);
  });

  it("a retry with the same Idempotency-Key returns the same entry; the same key for a different entry is refused; no key is refused", async () => {
    const k = key();
    const first = await post(w.boss, base(), entry(), k);
    const retry = await post(w.boss, base(), entry(), k);
    expect([first.status, retry.status]).toEqual([201, 200]);
    expect(retry.body.id).toBe(first.body.id);
    expect(await prisma.guestMeal.count({ where: { messId: w.messA } })).toBe(1);
    const other = await post(w.boss, base(), entry({ quantity: 5 }), k);
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect((await post(w.boss, base(), entry(), null)).status).toBe(400);
  });

  it("only the messwala can register: kitchen staff and other messes cannot", async () => {
    expect((await post(w.kitchen, base(), entry())).status).toBe(403);
    expect((await post(w.bossB, base(), entry())).status).toBe(404);
  });
});

describe("kitchen collection", () => {
  beforeEach(() => price());

  it("shows the kitchen who and how many for the day, never a price or a payment", async () => {
    await register({ guestName: "Meera Joshi" });
    await register({ guestName: "Tomorrow Guest", serviceDate: tomorrow });
    const res = await kitchen().get(KITCHEN);
    expect(res.status).toBe(200);
    expect(res.body.items.map((i: { guestName: string }) => i.guestName)).toEqual(["Meera Joshi"]);
    expect(JSON.stringify(res.body)).not.toMatch(/paise|price|payment/i);
    const next = await kitchen().get(`${KITCHEN}?date=${tomorrow}`);
    expect(next.body.items.map((i: { guestName: string }) => i.guestName)).toEqual(["Tomorrow Guest"]);
  });

  it("serves an entry once: a second collection (even at the same moment) is refused", async () => {
    const g = await register();
    const [a, b] = await Promise.all([post(w.kitchen, `${KITCHEN}/${g.id}/collect`, {}, null), post(w.kitchen, `${KITCHEN}/${g.id}/collect`, {}, null)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const refused = a.status === 409 ? a : b;
    expect(refused.body.error.code).toBe("GUEST_ALREADY_COLLECTED");
    expect((await post(w.kitchen, `${KITCHEN}/${g.id}/collect`, {}, null)).body.error.code).toBe("GUEST_ALREADY_COLLECTED");
    expect((await prisma.auditLog.count({ where: { action: "guest_meal.collected", messId: w.messA } }))).toBe(1);
    expect(JSON.stringify((await post(w.kitchen, `${KITCHEN}/${g.id}/collect`, {}, null)).body)).not.toMatch(/paise/i);
  });

  it("cannot serve a guest registered for another day, a cancelled entry, and the kitchen door is closed to a messwala", async () => {
    const future = await register({ serviceDate: tomorrow });
    expect((await post(w.kitchen, `${KITCHEN}/${future.id}/collect`, {}, null)).body.error.code).toBe("GUEST_NOT_SERVICE_DATE");
    const cancelled = await register();
    expect((await post(w.boss, `${base()}/${cancelled.id}/cancel`, { reason: "Guest did not come" }, null)).status).toBe(200);
    expect((await post(w.kitchen, `${KITCHEN}/${cancelled.id}/collect`, {}, null)).body.error.code).toBe("GUEST_CANCELLED");
    // The kitchen door is for kitchen staff only: a messwala has no kitchen membership, so it is not theirs to open.
    expect((await post(w.boss, `${KITCHEN}/${future.id}/collect`, {}, null)).status).toBe(404);
  });
});

describe("guest bills and payments", () => {
  beforeEach(() => price());

  it("moves from pending to partial to paid, and shows the history", async () => {
    const g = await register();
    const part = await pay(g.id, 6_000);
    expect(part.status).toBe(201);
    expect(part.body).toMatchObject({ paymentState: "PARTIAL", paidPaise: 6_000, duePaise: 10_000 });
    const rest = await pay(g.id, 10_000, { method: "UPI" });
    expect(rest.body).toMatchObject({ paymentState: "PAID", duePaise: 0 });
    expect(rest.body.payments.map((p: { amountPaise: number }) => p.amountPaise)).toEqual([6_000, 10_000]);
  });

  it("never takes more than the bill, nor a payment dated in the future", async () => {
    const g = await register();
    const over = await pay(g.id, 16_001);
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe("GUEST_OVERPAYMENT");
    expect((await pay(g.id, 100, { receivedOn: tomorrow })).body.error.code).toBe("PAYMENT_IN_FUTURE");
    await pay(g.id, 16_000);
    expect((await pay(g.id, 1)).body.error.code).toBe("GUEST_OVERPAYMENT");
  });

  it("a retried payment is recorded once; a reused key with another amount is refused", async () => {
    const g = await register();
    const k = key();
    const a = await pay(g.id, 5_000, {}, k);
    const b = await pay(g.id, 5_000, {}, k);
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(await prisma.guestPayment.count({ where: { guestMealId: g.id } })).toBe(1);
    expect((await pay(g.id, 6_000, {}, k)).body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect((await pay(g.id, 100, {}, null)).status).toBe(400);
  });

  it("two payments at the same moment can never add up to more than the bill", async () => {
    const g = await register();
    const [a, b] = await Promise.all([pay(g.id, 10_000), pay(g.id, 10_000)]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const paid = await prisma.guestPayment.aggregate({ where: { guestMealId: g.id }, _sum: { amountPaise: true } });
    expect(Number(paid._sum.amountPaise)).toBe(10_000);
  });

  it("a cancelled payment counts for nothing, keeps its reason on record, and cannot be cancelled twice", async () => {
    const g = await register();
    const paid = await pay(g.id, 16_000);
    const p = paid.body.payments[0];
    expect((await post(w.boss, `${base()}/${g.id}/payments/${p.id}/cancel`, { reason: "ab" }, null)).status).toBe(400);
    const cancelled = await post(w.boss, `${base()}/${g.id}/payments/${p.id}/cancel`, { reason: "Entered on the wrong guest" }, null);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toMatchObject({ paymentState: "PENDING", paidPaise: 0, duePaise: 16_000 });
    expect(cancelled.body.payments[0]).toMatchObject({ cancelReason: "Entered on the wrong guest" });
    expect((await post(w.boss, `${base()}/${g.id}/payments/${p.id}/cancel`, { reason: "Again" }, null)).body.error.code).toBe("GUEST_PAYMENT_CANCELLED");
    expect((await pay(g.id, 16_000)).body.paymentState).toBe("PAID"); // the bill can be paid again in full
  });

  it("an entry is cancelled with a reason only while nobody has eaten and nobody has paid", async () => {
    const unserved = await register({ serviceDate: tomorrow });
    expect((await post(w.boss, `${base()}/${unserved.id}/cancel`, { reason: "x" }, null)).status).toBe(400);
    const ok = await post(w.boss, `${base()}/${unserved.id}/cancel`, { reason: "Plans changed" }, null);
    expect(ok.body).toMatchObject({ status: "CANCELLED", paymentState: null, duePaise: 0, cancelReason: "Plans changed" });
    expect((await post(w.boss, `${base()}/${unserved.id}/cancel`, { reason: "Again" }, null)).body.error.code).toBe("GUEST_CANCELLED");
    expect((await pay(unserved.id, 100)).body.error.code).toBe("GUEST_CANCELLED");

    const paidEntry = await register({ serviceDate: tomorrow });
    await pay(paidEntry.id, 1_000);
    expect((await post(w.boss, `${base()}/${paidEntry.id}/cancel`, { reason: "Changed mind" }, null)).body.error.code).toBe("GUEST_HAS_PAYMENTS");

    const eaten = await register({ collectNow: true });
    expect((await post(w.boss, `${base()}/${eaten.id}/cancel`, { reason: "Changed mind" }, null)).body.error.code).toBe("GUEST_ALREADY_COLLECTED");
  });

  it("is kept apart from students: no student payment, ledger entry or account is touched, and no member is created", async () => {
    const [payments, ledger, members] = [await prisma.payment.count(), await prisma.ledgerEntry.count(), await prisma.messMember.count()];
    const g = await register({ collectNow: true });
    await pay(g.id, 16_000);
    expect([await prisma.payment.count(), await prisma.ledgerEntry.count(), await prisma.messMember.count()]).toEqual([payments, ledger, members]);
  });
});

describe("guest revenue", () => {
  beforeEach(() => price());

  it("reports billed, collected and outstanding over a range, by meal, by day and by payment state, leaving cancelled entries out", async () => {
    await price(w.meal.Dinner, 12_000);
    const paid = await register({ quantity: 1 }); // 8000
    await pay(paid.id, 8_000);
    const partial = await register({ quantity: 2, mealTypeId: w.meal.Dinner }); // 24000
    await pay(partial.id, 10_000);
    await register({ serviceDate: tomorrow, quantity: 1 }); // 8000 pending
    const gone = await register({ quantity: 4 });
    await post(w.boss, `${base()}/${gone.id}/cancel`, { reason: "Did not come" }, null);

    const res = await boss().get(`${base()}/report?from=${today}&to=${tomorrow}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ entries: 3, meals: 4, billedPaise: 40_000, collectedPaise: 18_000, outstandingPaise: 22_000, cancelledEntries: 1, byState: { pending: 1, partial: 1, paid: 1 } });
    expect(res.body.byMeal).toEqual(expect.arrayContaining([{ mealTypeId: w.meal.Dinner, mealName: "Dinner", meals: 2, billedPaise: 24_000 }]));
    expect(res.body.byDay.map((d: { date: string }) => d.date)).toEqual([today, tomorrow]);
    expect((await boss().get(`${base()}/report?from=${tomorrow}&to=${today}`)).status).toBe(400);
    expect((await boss().get(`${base()}/report?from=2020-01-01&to=${today}`)).body.error.code).toBe("GUEST_RANGE_TOO_LONG");
    expect((await kitchen().get(`${base()}/report?from=${today}&to=${tomorrow}`)).status).toBe(403);
  });

  it("lists entries with their payment state, filtered by status", async () => {
    await register();
    const done = await register({ collectNow: true });
    const all = await boss().get(base());
    expect(all.body.items).toHaveLength(2);
    const served = await boss().get(`${base()}?status=COLLECTED`);
    expect(served.body.items.map((i: { id: string }) => i.id)).toEqual([done.id]);
  });
});

describe("tenant isolation", () => {
  beforeEach(() => price());

  it("another mess's messwala can neither read nor change this mess's guests, and sees none in its own list", async () => {
    const g = await register();
    const other = as(w.server, w.bossB);
    expect((await other.get(`${base()}/${g.id}`)).status).toBe(404);
    expect((await other.get(`${base(w.messB)}/${g.id}`)).status).toBe(404);
    expect((await post(w.bossB, `${base(w.messB)}/${g.id}/payments`, { amountPaise: 100, method: "CASH", receivedOn: today })).status).toBe(404);
    expect((await post(w.bossB, `${base(w.messB)}/${g.id}/cancel`, { reason: "Not theirs" }, null)).status).toBe(404);
    expect((await other.get(base(w.messB))).body.items).toEqual([]);
    expect((await other.get(base())).status).toBe(404);
  });
});

describe("platform billing and the database rules", () => {
  beforeEach(() => price());

  it("a guest is never a billable student", async () => {
    const platform = createPlatformBillingService(prisma, {});
    const month = `${today.slice(0, 7)}-01`;
    const before = await platform.billableMembers(w.messA, month);
    for (let i = 0; i < 3; i++) await register({ guestName: `Guest ${i + 1}`, collectNow: true });
    expect((await platform.billableMembers(w.messA, month)).sort()).toEqual(before.sort());
    expect(before.sort()).toEqual([w.ravi, w.priya].sort());
  });

  it("the database itself refuses to change an entry's money or delete a bill, a payment, or a cancelled payment's state", async () => {
    const g = await register({ collectNow: true });
    await pay(g.id, 1_000);
    await expect(prisma.$executeRaw`UPDATE guest_meals SET amount_paise = 1, unit_price_paise = 1 WHERE id = ${g.id}::uuid`).rejects.toThrow();
    await expect(prisma.$executeRaw`UPDATE guest_meals SET quantity = 9 WHERE id = ${g.id}::uuid`).rejects.toThrow();
    await expect(prisma.$executeRaw`DELETE FROM guest_meals WHERE id = ${g.id}::uuid`).rejects.toThrow();
    await expect(prisma.$executeRaw`UPDATE guest_payments SET amount_paise = 5 WHERE guest_meal_id = ${g.id}::uuid`).rejects.toThrow();
    await expect(prisma.$executeRaw`DELETE FROM guest_payments WHERE guest_meal_id = ${g.id}::uuid`).rejects.toThrow();
    await expect(prisma.$executeRaw`UPDATE guest_meals SET status = 'CANCELLED', cancelled_at = now(), cancelled_by = ${w.boss.id}::uuid, cancel_reason = 'x y z' WHERE id = ${g.id}::uuid`).rejects.toThrow();
  });
});
