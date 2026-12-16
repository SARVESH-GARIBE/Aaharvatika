import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createManualPassService } from "../../src/modules/meals/manual-pass.service.js";
import { createMealsService } from "../../src/modules/meals/meals.service.js";
import { createTodayService } from "../../src/modules/operations/today.service.js";
import { createShortageService } from "../../src/modules/shortages/shortage.service.js";
import { createWhatsAppDispatcher } from "../../src/modules/whatsapp/dispatcher.js";
import { createMockProvider, type MockWhatsAppProvider } from "../../src/modules/whatsapp/provider.js";
import { createWhatsAppService } from "../../src/modules/whatsapp/whatsapp.service.js";
import { AppError } from "../../src/shared/errors/app-error.js";
import { actorOf, as, at, buildWorld, day, kitchenOf, messwala, publishRange, type World } from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * The manual meal pass (fallback without WhatsApp) and WhatsApp W3–W4 (collection confirmations, shortages), against
 * the real disposable database with fixed clocks and the mock provider. Mess A: UTC, Lunch 12:00–14:30 and Dinner
 * 19:00–21:30, billing on from m(0); Ravi and Priya are opted in to WhatsApp.
 */

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

let w: World;
let mock: MockWhatsAppProvider;
let D: string;
let seq = 0;
const base = (messId = w.messA) => `/api/v1/messes/${messId}`;
const boss = () => as(w.server, w.boss);
const meals = (t: Date) => createMealsService(prisma, { clock: () => t });
const manual = (t: Date) => createManualPassService(prisma, meals(t), { clock: () => t });
const shortages = (t: Date) => createShortageService(prisma, { clock: () => t });
const dispatch = (t: Date) => createWhatsAppDispatcher(prisma, mock, meals(t), { clock: () => t }).run();
const scan = (t: Date, token: string) => meals(t).collect(kitchenOf(w.messA, w.kitchenMemberId), token, actorOf(w.kitchen));
const errorOf = (p: Promise<unknown>) => p.then((v) => ({ ok: v }), (e: unknown) => (e instanceof AppError ? { code: e.code, status: e.statusCode } : e));
const subscribe = async (memberId: string) => {
  const res = await boss().post(`${base()}/billing/subscriptions`, { memberId, planVersionId: w.plan.versionId, startsOn: `${w.m(0)}-01` });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
};
const enroll = async (name: string, phone: string) => {
  const res = await boss().post(`${base()}/students`, { name, phone });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
};
const issue = (t: Date, memberId: string, o: { mealTypeId?: string; replace?: boolean } = {}) =>
  manual(t).issue(messwala(w.messA), memberId, { date: D, mealTypeId: o.mealTypeId ?? w.meal.Lunch, replace: o.replace ?? false }, actorOf(w.boss));
const whatsappPass = async (t: Date, phone: string) => {
  await createWhatsAppService(prisma, { clock: () => t }).handleInbound({ providerMessageId: `wamid.${++seq}`, from: phone, text: "PASS" });
  await dispatch(t);
  const sent = mock.sent.at(-1) as { kind: string; token: string };
  expect(sent.kind).toBe("MEAL_PASS");
  return sent.token;
};
const notices = (shortageId: string) => prisma.whatsAppMessage.findMany({ where: { shortageId }, orderBy: { memberId: "asc" } });

let asha: string; // enrolled, never opted in to WhatsApp

beforeEach(async () => {
  w = await buildWorld(prisma);
  mock = createMockProvider();
  D = day(w.m(0), 10);
  await publishRange(w, D, D);
  asha = await enroll("Asha", "+919876500041");
  for (const id of [w.ravi, w.priya, asha]) await subscribe(id);
}, 60_000);

describe("manual meal pass (no WhatsApp needed)", () => {
  it("issues the same pass as WhatsApp, shown once as a QR; the kitchen scans it; nothing is sent; the token is stored nowhere", async () => {
    const t = at(D, "12:15");
    const options = await manual(t).options(messwala(w.messA), asha);
    expect(options).toMatchObject({ eligible: true, timeZone: "UTC", meals: [{ date: D, mealTypeId: w.meal.Lunch, mealName: "Lunch", livePass: null, collected: false }] });

    const pass = await issue(t, asha);
    expect(pass).toMatchObject({ studentName: "Asha", date: D, mealName: "Lunch", replaced: 0, validFrom: `${D}T11:30:00.000Z`, validUntil: `${D}T15:00:00.000Z` });
    expect(pass.token).toMatch(/^AHV1\./);
    expect(pass.qr.size).toBeGreaterThanOrEqual(21);
    expect(pass.qr.rows).toHaveLength(pass.qr.size);
    expect(pass.qr.rows.every((r) => /^[01]+$/.test(r) && r.length === pass.qr.size)).toBe(true);
    expect(await prisma.mealPass.findUniqueOrThrow({ where: { id: pass.passId } })).toMatchObject({ channel: "MESSWALA", memberId: asha });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "meal_pass.issued", targetId: pass.passId } });
    expect(audit).toMatchObject({ actorUserId: w.boss.id, metadata: { channel: "MESSWALA", memberId: asha, replaced: 0 } });
    const stored = JSON.stringify([await prisma.auditLog.findMany(), await prisma.mealPass.findMany(), await prisma.whatsAppMessage.findMany()]);
    expect(stored).not.toContain(pass.token);

    expect((await manual(t).options(messwala(w.messA), asha)).meals[0]?.livePass).toMatchObject({ channel: "MESSWALA" });
    await expect(scan(at(D, "12:20"), pass.token)).resolves.toMatchObject({ status: "COLLECTED", collection: { studentName: "Asha" } });
    expect((await manual(at(D, "12:21")).options(messwala(w.messA), asha)).meals[0]).toMatchObject({ collected: true, livePass: null });
    expect(await errorOf(issue(at(D, "12:21"), asha))).toEqual({ code: "ALREADY_COLLECTED", status: 409 });
    expect(await prisma.whatsAppMessage.count()).toBe(0);
  });

  it("never replaces a working pass unless asked; an explicit replacement revokes the old one", async () => {
    const t = at(D, "12:15");
    const first = await issue(t, asha);
    expect(await errorOf(issue(t, asha))).toEqual({ code: "PASS_ALREADY_ISSUED", status: 409 });
    const second = await issue(t, asha, { replace: true });
    expect(second.replaced).toBe(1);
    expect(await errorOf(scan(t, first.token))).toMatchObject({ code: "PASS_INVALID" });
    await expect(scan(t, second.token)).resolves.toMatchObject({ status: "COLLECTED" });
    // A pass Ravi got over WhatsApp is also protected from a silent manual replacement.
    await whatsappPass(t, "+919876500001");
    expect(await errorOf(issue(t, w.ravi))).toEqual({ code: "PASS_ALREADY_ISSUED", status: 409 });
  });

  it("applies every issuing rule: window, closure, plan, student status", async () => {
    expect((await manual(at(D, "09:00")).options(messwala(w.messA), asha)).meals).toEqual([]);
    expect(await errorOf(issue(at(D, "09:00"), asha))).toEqual({ code: "NOT_YET_OPEN", status: 409 });
    expect(await errorOf(issue(at(D, "15:00"), asha))).toEqual({ code: "WINDOW_OVER", status: 409 });
    const unsubscribed = await enroll("Ben", "+919876500042");
    expect(await errorOf(issue(at(D, "12:15"), unsubscribed))).toEqual({ code: "NOT_SUBSCRIBED", status: 409 });
    const closed = createManualPassService(prisma, createMealsService(prisma, { clock: () => at(D, "12:15"), closures: { forDates: async (_m, dates) => new Map(dates.map((d) => [d, { kind: "EMERGENCY" as const, wholeDay: true }])) } }), { clock: () => at(D, "12:15") });
    expect(await errorOf(closed.issue(messwala(w.messA), asha, { date: D, mealTypeId: w.meal.Lunch, replace: false }, actorOf(w.boss)))).toEqual({ code: "CLOSED", status: 409 });
    expect((await boss().post(`${base()}/students/${unsubscribed}/deactivate`)).status).toBe(200);
    expect((await manual(at(D, "12:15")).options(messwala(w.messA), unsubscribed)).eligible).toBe(false);
    expect(await errorOf(issue(at(D, "12:15"), unsubscribed))).toEqual({ code: "NOT_ELIGIBLE", status: 409 });
    expect(await errorOf(manual(at(D, "12:15")).options(messwala(w.messA), w.kitchenMemberId))).toEqual({ code: "NOT_FOUND", status: 404 });
    expect(await prisma.mealPass.count()).toBe(0);
  });

  it("HTTP: messwala only, own mess only, validated, never cached", async () => {
    const path = `${base()}/students/${asha}/meal-passes`;
    const kitchen = as(w.server, w.kitchen);
    expect((await kitchen.get(`${path}/open`)).status).toBe(403);
    expect((await kitchen.post(path, { date: D, mealTypeId: w.meal.Lunch })).status).toBe(403);
    const other = as(w.server, w.bossB);
    expect((await other.post(path, { date: D, mealTypeId: w.meal.Lunch })).status).toBe(404);
    expect((await other.post(`${base(w.messB)}/students/${asha}/meal-passes`, { date: D, mealTypeId: w.meal.Lunch })).status).toBe(404);
    expect((await boss().post(path, { date: "2026-02-30", mealTypeId: w.meal.Lunch })).status).toBe(400);
    expect((await boss().get(`${path}/open`)).status).toBe(200);
    // D is next month: right now the window is not open.
    const res = await boss().post(path, { date: D, mealTypeId: w.meal.Lunch });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("NOT_YET_OPEN");
    expect(res.headers["cache-control"]).toBe("no-store");
  });
});

describe("W3 · collection confirmations", () => {
  it("confirms a scan of a WhatsApp pass once; never for a manual pass; a void before sending cancels it", async () => {
    const t = at(D, "12:15");
    const token = await whatsappPass(t, "+919876500001");
    const scanned = await scan(at(D, "12:20"), token);
    expect(await prisma.whatsAppMessage.count({ where: { kind: "COLLECTION_CONFIRMED" } })).toBe(1);
    expect(await dispatch(at(D, "12:20"))).toMatchObject({ sent: 1 });
    expect(mock.sent.at(-1)).toMatchObject({ kind: "COLLECTION_CONFIRMED", to: "+919876500001", mealName: "Lunch", date: D });
    if (scanned.status !== "COLLECTED") throw new Error("not collected");
    expect(await prisma.whatsAppMessage.findFirstOrThrow({ where: { collectionId: scanned.collection.id } })).toMatchObject({ status: "SENT", deliveredAt: null });

    // Priya is opted in, but her pass was shown on screen: no confirmation.
    const manualPass = await issue(t, w.priya);
    await scan(at(D, "12:21"), manualPass.token);
    expect(await prisma.whatsAppMessage.count({ where: { kind: "COLLECTION_CONFIRMED" } })).toBe(1);

    // Dinner: collected, then voided before the confirmation went out.
    const d = at(D, "19:10");
    const dinner = await whatsappPass(d, "+919876500001");
    const c = await scan(d, dinner);
    if (c.status !== "COLLECTED") throw new Error("not collected");
    expect((await boss().post(`${base()}/meal-collections/${c.collection.id}/void`, { reason: "Wrong student" })).status).toBe(201);
    expect(await prisma.whatsAppMessage.findFirstOrThrow({ where: { collectionId: c.collection.id } })).toMatchObject({ status: "CANCELLED", detail: "VOIDED" });
    const before = mock.sent.length;
    await dispatch(at(D, "19:11"));
    expect(mock.sent.length).toBe(before);
  });
});

describe("W4 · shortages", () => {
  const kitchenTenant = () => kitchenOf(w.messA, w.kitchenMemberId);
  const report = (t: Date, itemNames: string[] = ["dal"], mealTypeId = w.meal.Lunch) => shortages(t).report(kitchenTenant(), { mealTypeId, itemNames }, actorOf(w.kitchen));

  it("a kitchen report sends nothing; an authorized notice targets only opted-in, expected students who have not collected, and a later collection cancels it", async () => {
    const deepa = await enroll("Deepa", "+919876500043"); // no plan, but an extra-meal order: expected
    const chetan = await enroll("Chetan", "+919876500044"); // opted in, no plan: not expected
    for (const id of [deepa, chetan]) await prisma.messMember.update({ where: { id }, data: { whatsappConfirmedAt: new Date() } });
    const adj = await boss().post(`${base()}/billing/meal-adjustments`, { memberId: deepa, kind: "EXTRA_MEAL", date: D, mealTypeId: w.meal.Lunch, itemId: w.guestMeal.id, quantity: 1, requestedVia: "IN_PERSON" });
    expect(adj.status, JSON.stringify(adj.body)).toBe(201);
    // Ravi collected before the report (over a manual pass).
    await scan(at(D, "12:05"), (await issue(at(D, "12:05"), w.ravi)).token);

    const reported = await report(at(D, "12:10"));
    expect(reported).toMatchObject({ status: "REPORTED", itemNames: ["Dal"], mealName: "Lunch", reportedByName: "Kitchen", notices: null });
    expect(await errorOf(report(at(D, "12:10")))).toEqual({ code: "SHORTAGE_ALREADY_REPORTED", status: 409 });
    expect(await errorOf(report(at(D, "12:10"), ["Paneer"], w.meal.Dinner))).toEqual({ code: "UNKNOWN_ITEM", status: 400 });
    expect(await prisma.whatsAppMessage.count()).toBe(0);
    const attention = await createTodayService(prisma, { clock: () => at(D, "12:10") }).today(messwala(w.messA), "MESSWALA");
    expect(attention.attention).toEqual(expect.arrayContaining([expect.objectContaining({ code: "SHORTAGES_REPORTED", count: 1, path: "shortages" })]));

    const authorized = await shortages(at(D, "12:11")).authorize(messwala(w.messA), reported.id, actorOf(w.boss));
    // Priya and Deepa: not Ravi (collected), Asha (no WhatsApp), Chetan (not expected).
    expect(authorized).toMatchObject({ status: "AUTHORIZED", targetCount: 2, decidedByName: "Boss", notices: { QUEUED: 2 } });
    expect((await notices(reported.id)).map((n) => n.memberId).sort()).toEqual([w.priya, deepa].sort());
    expect(await errorOf(shortages(at(D, "12:11")).authorize(messwala(w.messA), reported.id, actorOf(w.boss)))).toEqual({ code: "SHORTAGE_ALREADY_DECIDED", status: 409 });

    // Priya collects: her queued notice is cancelled in the same transaction. Only Deepa is told.
    await scan(at(D, "12:12"), (await issue(at(D, "12:12"), w.priya)).token);
    expect((await notices(reported.id)).find((n) => n.memberId === w.priya)).toMatchObject({ status: "CANCELLED", detail: "COLLECTED" });
    expect(await dispatch(at(D, "12:13"))).toMatchObject({ sent: 1 });
    expect(mock.sent).toEqual([expect.objectContaining({ kind: "SHORTAGE_NOTICE", to: "+919876500043", mealName: "Lunch", itemNames: ["Dal"] })]);
    // Sent is not delivered.
    const listed = await shortages(at(D, "12:14")).list(messwala(w.messA), D);
    expect(listed.items[0]?.notices).toMatchObject({ SENT: 1, CANCELLED: 1, DELIVERED: 0 });
    expect((await shortages(at(D, "12:14")).kitchenList(kitchenTenant())).items[0]).toMatchObject({ status: "AUTHORIZED", notices: null });
    expect(await prisma.auditLog.count({ where: { action: { in: ["shortage.reported", "shortage.authorized"] } } })).toBe(2);
  });

  it("re-checks at send time: opt-out, a collection that slipped past, the meal ending; dismissal sends nothing; decisions are final", async () => {
    const s = await report(at(D, "12:10"), []);
    await shortages(at(D, "12:11")).authorize(messwala(w.messA), s.id, actorOf(w.boss));
    const [priyaNotice, raviNotice] = [(await notices(s.id)).find((n) => n.memberId === w.priya)!, (await notices(s.id)).find((n) => n.memberId === w.ravi)!];
    // Ravi opts out before sending.
    expect((await boss().post(`${base()}/students/${w.ravi}/whatsapp/opt-out`, { confirm: true })).status).toBe(200);
    expect(await prisma.whatsAppMessage.findUniqueOrThrow({ where: { id: raviNotice.id } })).toMatchObject({ status: "CANCELLED", detail: "OPTED_OUT" });
    // Priya collected and her notice is (artificially) still queued: the sender never sends it.
    await scan(at(D, "12:12"), (await issue(at(D, "12:12"), w.priya)).token);
    await prisma.whatsAppMessage.update({ where: { id: priyaNotice.id }, data: { status: "QUEUED", cancelledAt: null, detail: null } });
    expect(await dispatch(at(D, "12:13"))).toMatchObject({ sent: 0 });
    expect(await prisma.whatsAppMessage.findUniqueOrThrow({ where: { id: priyaNotice.id } })).toMatchObject({ status: "CANCELLED", detail: "COLLECTED" });
    expect(mock.sent).toEqual([]);

    // Dinner: authorized, but the sender only runs after collection is over.
    const dinner = await report(at(D, "19:00"), ["Roti"], w.meal.Dinner);
    await shortages(at(D, "19:01")).authorize(messwala(w.messA), dinner.id, actorOf(w.boss));
    // Ravi has opted out, so only Priya was targeted.
    expect(dinner.id && (await notices(dinner.id)).map((n) => n.memberId)).toEqual([w.priya]);
    expect(await dispatch(at(D, "22:00"))).toMatchObject({ sent: 0 });
    expect((await notices(dinner.id)).map((n) => [n.status, n.detail])).toEqual([["CANCELLED", "WINDOW_OVER"]]);
    // Authorizing after the meal is over is refused.
    expect(await errorOf(report(at(D, "22:00"), [], w.meal.Dinner))).toEqual({ code: "MEAL_OVER", status: 409 });

    // Dismissed: nothing queued; final.
    const other = await shortages(at(D, "12:30")).report(kitchenTenant(), { mealTypeId: w.meal.Lunch, itemNames: ["Rice"] }, actorOf(w.kitchen));
    expect(await shortages(at(D, "12:31")).dismiss(messwala(w.messA), other.id, actorOf(w.boss))).toMatchObject({ status: "DISMISSED", targetCount: null });
    expect(await prisma.whatsAppMessage.count({ where: { shortageId: other.id } })).toBe(0);
    expect(await errorOf(shortages(at(D, "12:31")).authorize(messwala(w.messA), other.id, actorOf(w.boss)))).toEqual({ code: "SHORTAGE_ALREADY_DECIDED", status: 409 });
    await expect(prisma.$executeRaw`UPDATE meal_shortages SET status = 'REPORTED', decided_by = NULL, decided_at = NULL WHERE id = ${other.id}::uuid`).rejects.toThrow(/MEAL_SHORTAGE_IMMUTABLE/);
    await expect(prisma.$executeRaw`DELETE FROM meal_shortages WHERE id = ${other.id}::uuid`).rejects.toThrow(/MEAL_SHORTAGE_IMMUTABLE/);
  });

  it("HTTP: kitchen reports only through the kitchen routes; only a messwala of the mess authorizes; no student data for the kitchen", async () => {
    const kitchen = as(w.server, w.kitchen);
    // Today (real clock) has no published menu: refused, nothing recorded.
    const res = await kitchen.post("/api/v1/kitchen/shortages", { mealTypeId: w.meal.Lunch, itemNames: [] });
    expect(res.status).toBe(409);
    expect((await kitchen.post("/api/v1/kitchen/shortages", { mealTypeId: "nope" })).status).toBe(400);
    expect((await kitchen.get("/api/v1/kitchen/shortages")).status).toBe(200);
    expect((await boss().post("/api/v1/kitchen/shortages", { mealTypeId: w.meal.Lunch })).status).toBe(404); // not a kitchen account

    const s = await report(at(D, "12:10"));
    expect((await kitchen.get(`${base()}/shortages`)).status).toBe(403);
    expect((await kitchen.post(`${base()}/shortages/${s.id}/authorize`)).status).toBe(403);
    expect((await as(w.server, w.bossB).post(`${base(w.messB)}/shortages/${s.id}/authorize`)).status).toBe(404);
    expect((await as(w.server, w.bossB).post(`${base()}/shortages/${s.id}/dismiss`)).status).toBe(404);
    const list = await boss().get(`${base()}/shortages?date=${D}`);
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toMatch(/9876500/);
  });

  it("lists who must be told in person: names only, for the messwala, and honest about delivery", async () => {
    const off = createShortageService(prisma, { clock: () => at(D, "12:10") });
    const on = createShortageService(prisma, { clock: () => at(D, "12:10"), deliveryEnabled: true });
    const s = await report(at(D, "12:10"));
    expect(await errorOf(off.recipients(messwala(w.messA), s.id))).toEqual({ code: "SHORTAGE_NOT_AUTHORIZED", status: 409 });
    await off.authorize(messwala(w.messA), s.id, actorOf(w.boss));

    const reasons = async (service: typeof off) => Object.fromEntries((await service.recipients(messwala(w.messA), s.id)).students.map((x) => [x.memberId, x.reason]));
    expect(await reasons(off)).toEqual({ [w.ravi]: "DELIVERY_OFF", [w.priya]: "DELIVERY_OFF", [asha]: "NO_WHATSAPP" });
    expect((await off.list(messwala(w.messA), D)).deliveryEnabled).toBe(false);
    expect((await on.recipients(messwala(w.messA), s.id)).waiting).toBe(2);
    expect(await reasons(on)).toEqual({ [asha]: "NO_WHATSAPP" });

    const [first, second] = await notices(s.id);
    await prisma.whatsAppMessage.update({ where: { id: first!.id }, data: { status: "FAILED", failedAt: new Date(), lastError: "INVALID_RECIPIENT" } });
    await prisma.whatsAppMessage.update({ where: { id: second!.id }, data: { status: "SENT", sentAt: new Date(), providerMessageId: "wamid.sent" } });
    expect(await reasons(on)).toEqual({ [first!.memberId]: "FAILED", [asha]: "NO_WHATSAPP" });
    await scan(at(D, "12:15"), (await issue(at(D, "12:15"), asha)).token); // collected: no need to tell her
    expect(await reasons(on)).toEqual({ [first!.memberId]: "FAILED" });

    const url = `${base()}/shortages/${s.id}/recipients`;
    const res = await boss().get(url);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toMatch(/9876500|phone/);
    expect((await as(w.server, w.kitchen).get(url)).status).toBe(403);
    expect((await as(w.server, w.kitchen).get(`/api/v1/kitchen/shortages/${s.id}/recipients`)).status).toBe(404);
    expect((await as(w.server, w.bossB).get(`${base(w.messB)}/shortages/${s.id}/recipients`)).status).toBe(404);
    expect((await as(w.server, w.bossB).get(url)).status).toBe(404);
    expect(JSON.stringify((await as(w.server, w.kitchen).get("/api/v1/kitchen/shortages")).body)).not.toContain("Asha");
  });
});
