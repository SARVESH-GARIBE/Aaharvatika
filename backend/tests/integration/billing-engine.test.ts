import { randomUUID, createHash } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PassRefusedError } from "../../src/modules/meals/meals.service.js";
import { planFee, weekdaysToMask } from "../../src/modules/billing/plan-pricing.js";
import {
  actorOf,
  as,
  at,
  balanceOf,
  buildWorld,
  collect,
  day,
  entriesOf,
  kitchenOf,
  lastDay,
  messwala,
  openCycle,
  publishRange,
  servicesAt,
  voidAt,
  type World,
} from "../helpers/billing-engine.js";
import { createTestPrisma } from "../helpers/db.js";

/**
 * Payments & Billing · M4c against the real disposable database: cycles (open with preview + hash, close in order),
 * fees and prorations, meal adjustments, settlement at close, statements, summary, reconciliation, late events
 * through the outbox, pass eligibility, permissions and tenant isolation. Months m(0), m(1)… are after the real
 * current month; the services stand inside them through the fixed-clock test seam.
 */

const prisma = createTestPrisma();
afterAll(() => prisma.$disconnect());

let w: World;
const P1_MEALS = () => [
  { mealTypeId: w.meal.Lunch, ratePaise: 5_000n, weekdays: weekdaysToMask([1, 2, 3, 4, 5, 6, 7]) },
  { mealTypeId: w.meal.Dinner, ratePaise: 4_550n, weekdays: weekdaysToMask([1, 2, 3, 4, 5, 6, 7]) },
];
const p1Fee = (month: string, from?: string, to?: string) => Number(planFee(300_000n, P1_MEALS(), month, from || to ? { from: from ?? `${month}-01`, to: to ?? lastDay(month) } : undefined).fee);
const billing = (messId = w.messA) => `/api/v1/messes/${messId}/billing`;
const api = () => as(w.server, w.boss);
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as { code?: string; status?: number; details?: unknown });
const subscribe = async (memberId: string, startsOn: string, planVersionId = w.plan.versionId) => {
  const res = await api().post(`${billing()}/subscriptions`, { memberId, planVersionId, startsOn });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
};
const adjust = (t: Date, body: Record<string, unknown>) =>
  servicesAt(prisma, t).adjustments.record(messwala(w.messA), {
    itemId: null,
    quantity: 1,
    requestedVia: "IN_PERSON",
    requestedAt: null,
    overrideReason: null,
    ...body,
  } as never, actorOf(w.boss));
const auditActions = async () => (await prisma.auditLog.findMany({ where: { messId: w.messA }, select: { action: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })).map((a) => a.action);
const mealEntries = async (memberId: string) =>
  (await entriesOf(prisma, memberId)).filter((e) => !["PLAN_FEE", "FEE_PRORATION", "PAYMENT", "REFUND", "ADJUSTMENT"].includes(e.entryType));

beforeEach(async () => {
  w = await buildWorld(prisma);
}, 60_000);

// ── Cycles and fees ───────────────────────────────────────────────────────────

describe("opening a cycle", () => {
  it("previews the prorated fees with a hash, opens with it (policy pinned, fees posted, audited); stale hashes and gaps are refused", async () => {
    const m0 = w.m(0);
    await subscribe(w.ravi, `${m0}-01`);
    await subscribe(w.priya, day(m0, 20));

    const preview = await api().post(`${billing()}/cycles/preview-open`, { month: m0 });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const fees = Object.fromEntries(preview.body.fees.map((f: { memberId: string; feePaise: number }) => [f.memberId, f.feePaise]));
    expect(fees).toEqual({ [w.ravi]: 300_000, [w.priya]: p1Fee(m0, day(m0, 20)) });
    expect(preview.body.previewHash).toMatch(/^[0-9a-f]{64}$/);

    const stale = await api().post(`${billing()}/cycles/open`, { month: m0, previewHash: createHash("sha256").update("x").digest("hex") });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("PREVIEW_STALE");
    expect(await prisma.billingCycle.count()).toBe(0);

    const opened = await api().post(`${billing()}/cycles/open`, { month: m0, previewHash: preview.body.previewHash });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    expect(opened.body.cycle).toMatchObject({ month: m0, state: "OPEN", periodStart: `${m0}-01`, periodEnd: lastDay(m0), openedByName: "Boss" });
    const policy = await prisma.billingPolicy.findFirstOrThrow({ where: { messId: w.messA } });
    expect(opened.body.cycle.policyId).toBe(policy.id);
    const fee = (await entriesOf(prisma, w.ravi)).filter((e) => e.entryType === "PLAN_FEE");
    expect(fee).toMatchObject([{ amount: 300_000, postedCycleId: opened.body.cycle.id }]);
    expect(fee[0]!.sourceKey).toMatch(new RegExp(`^fee:[0-9a-f-]{36}:${opened.body.cycle.id}$`));
    expect(await auditActions()).toContain("billing_cycle.opened");

    expect((await api().post(`${billing()}/cycles/preview-open`, { month: m0 })).body.error.code).toBe("CYCLE_EXISTS");
    expect((await api().post(`${billing()}/cycles/preview-open`, { month: w.m(2) })).body.error.code).toBe("CYCLE_NOT_CONSECUTIVE");
    // Never more than one month ahead of the mess's today.
    expect((await api().post(`${billing()}/cycles/preview-open`, { month: w.m(1) })).body.error.code).toBe("CYCLE_TOO_FAR_AHEAD");
    // The month's policy is now pinned: a policy for it is refused; one for a later month is fine.
    const late = await api().post(`${billing()}/policy`, { effectiveFrom: `${m0}-01`, skipCreditBps: 0, closureCreditBps: 0, skipCutoffMinutes: 0, uncoveredCollections: "IGNORE" });
    expect(late.body.error.code).toBe("POLICY_EFFECTIVE_DATE_INVALID");
    expect((await api().post(`${billing()}/policy`, { effectiveFrom: `${w.m(1)}-01`, skipCreditBps: 4000, closureCreditBps: 10000, skipCutoffMinutes: 60, uncoveredCollections: "FLAG" })).status).toBe(201);
  });

  it("joining an open cycle posts the prorated fee at once; leaving posts FEE_PRORATION; a plan change does both", async () => {
    const m0 = w.m(0);
    const cycle = (await openCycle(w, m0, new Date())).cycle;
    const sub = await subscribe(w.ravi, day(m0, 10));
    const joinFee = p1Fee(m0, day(m0, 10));
    expect((await entriesOf(prisma, w.ravi)).map((e) => [e.entryType, e.amount, e.sourceKey])).toEqual([["PLAN_FEE", joinFee, `fee:${sub}:${cycle.id}`]]);

    const ended = await api().post(`${billing()}/subscriptions/${sub}/end`, { endsOn: day(m0, 20) });
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);
    const prorated = p1Fee(m0, day(m0, 10), day(m0, 20));
    expect((await entriesOf(prisma, w.ravi)).at(-1)).toMatchObject({ entryType: "FEE_PRORATION", amount: prorated - joinFee, sourceKey: `fee-end:${sub}:${cycle.id}` });
    expect(await balanceOf(prisma, w.ravi)).toBe(prorated);

    // Priya: full month, then Lunch-only (P2) from the 11th: leave + join in one transaction.
    const p2 = await api().post(`${billing()}/plans`, { name: "Lunch only", pricePaise: 160_000, meals: [{ mealTypeId: w.meal.Lunch, ratePaise: 5_000, weekdays: [1, 2, 3, 4, 5, 6, 7] }] });
    const first = await subscribe(w.priya, `${m0}-01`);
    const changed = await api().post(`${billing()}/subscriptions/${first}/change-plan`, { planVersionId: p2.body.currentVersion.id, effectiveFrom: day(m0, 11) });
    expect(changed.status, JSON.stringify(changed.body)).toBe(201);
    const p2Fee = Number(planFee(160_000n, [P1_MEALS()[0]!], m0, { from: day(m0, 11), to: lastDay(m0) }).fee);
    expect((await entriesOf(prisma, w.priya)).map((e) => [e.entryType, e.amount])).toEqual([
      ["PLAN_FEE", 300_000],
      ["FEE_PRORATION", p1Fee(m0, `${m0}-01`, day(m0, 10)) - 300_000],
      ["PLAN_FEE", p2Fee],
    ]);
  });
});

/** The standard month: ravi on P1 all month, priya from the 20th; d25 not served; adjustments and collections. */
async function standardMonth() {
  const m0 = w.m(0);
  await subscribe(w.ravi, `${m0}-01`);
  await publishRange(w, `${m0}-01`, lastDay(m0), [day(m0, 25)]);
  // Priya: subscribed from the 1st, given passes for the 10th and 11th, then her subscription is ended on the 9th
  // (the documented race: passes already issued stay valid), and she subscribes again from the 20th.
  const early = await subscribe(w.priya, `${m0}-01`);
  const passD10 = await servicesAt(prisma, at(day(m0, 10), "12:15")).meals.issuePass({ messId: w.messA, memberId: w.priya, date: day(m0, 10), mealTypeId: w.meal.Lunch, channel: "DEV" });
  const passD11 = await servicesAt(prisma, at(day(m0, 11), "12:15")).meals.issuePass({ messId: w.messA, memberId: w.priya, date: day(m0, 11), mealTypeId: w.meal.Lunch, channel: "DEV" });
  expect((await api().post(`${billing()}/subscriptions/${early}/end`, { endsOn: day(m0, 9) })).status).toBe(200);
  await subscribe(w.priya, day(m0, 20));
  const cycle = (await openCycle(w, m0, new Date())).cycle;
  const before = at(`${m0}-01`, "06:00");
  const skipD2 = await adjust(before, { memberId: w.ravi, kind: "SKIP", date: day(m0, 2), mealTypeId: w.meal.Lunch });
  const skipD3 = await adjust(before, { memberId: w.ravi, kind: "SKIP", date: day(m0, 3), mealTypeId: w.meal.Lunch });
  const skipD4 = await adjust(before, { memberId: w.ravi, kind: "SKIP", date: day(m0, 4), mealTypeId: w.meal.Dinner });
  const roti = await adjust(before, { memberId: w.ravi, kind: "EXTRA_ITEM", date: day(m0, 5), mealTypeId: w.meal.Lunch, itemId: w.roti.id, quantity: 2 });
  // Guest meals are recorded after serving (the dinner window ends 21:30).
  const guest = await adjust(at(day(m0, 6), "22:00"), { memberId: w.ravi, kind: "GUEST_MEAL", date: day(m0, 6), mealTypeId: w.meal.Dinner, itemId: w.guestMeal.id });
  const priyaSkip = await adjust(before, { memberId: w.priya, kind: "SKIP", date: day(m0, 22), mealTypeId: w.meal.Lunch });
  const collectedD2 = await collect(w, w.ravi, day(m0, 2), w.meal.Lunch); // skipped, but collected: no credit
  const collectedD10 = await collect(w, w.ravi, day(m0, 10), w.meal.Lunch);
  const scanD10 = await servicesAt(prisma, at(day(m0, 10), "12:20")).meals.collect(kitchenOf(w.messA, w.kitchenMemberId), passD10.token, actorOf(w.kitchen));
  const uncovered = scanD10.status === "COLLECTED" ? scanD10.collection.id : ""; // no subscription covers it: flagged
  return { m0, cycle, skipD2, skipD3, skipD4, roti, guest, priyaSkip, collectedD2, collectedD10, uncovered, passD11 };
}

describe("closing a cycle", () => {
  it("refuses until the next cycle is open, the month is over and no pass is live; then settles every meal, freezes statements and closes", async () => {
    const s = await standardMonth();
    const { m0 } = s;
    const m1 = w.m(1);
    const afterMonth = at(day(m1, 2));

    expect(await errorOf(servicesAt(prisma, afterMonth).cycles.close(messwala(w.messA), s.cycle.id, actorOf(w.boss)))).toMatchObject({ code: "NEXT_CYCLE_NOT_OPEN" });
    await openCycle(w, m1, at(day(m0, 15)));
    expect(await errorOf(servicesAt(prisma, at(lastDay(m0), "23:00")).cycles.close(messwala(w.messA), s.cycle.id, actorOf(w.boss)))).toMatchObject({ code: "CYCLE_NOT_OVER" });
    // A pass for the month that is still valid blocks the close (CYCLE_NOT_SETTLED) until it expires or is revoked.
    const live = randomUUID();
    await prisma.$executeRaw`INSERT INTO meal_passes (id, mess_id, member_id, date, meal_type_id, token_hash, channel, valid_from, valid_until)
      VALUES (${live}::uuid, ${w.messA}::uuid, ${w.ravi}::uuid, ${lastDay(m0)}::date, ${w.meal.Dinner}::uuid, ${createHash("sha256").update(live).digest("hex")}, 'DEV',
              ${at(lastDay(m0), "18:30")}, ${at(day(m1, 3))})`;
    expect(await errorOf(servicesAt(prisma, afterMonth).cycles.close(messwala(w.messA), s.cycle.id, actorOf(w.boss)))).toMatchObject({ code: "CYCLE_NOT_SETTLED" });
    await prisma.$executeRaw`UPDATE meal_passes SET revoked_at = clock_timestamp() WHERE id = ${live}::uuid`;

    const preview = await servicesAt(prisma, afterMonth).cycles.previewClose(messwala(w.messA), s.cycle.id);
    expect(preview.blockers).toEqual([]);
    expect(preview.toPost.count).toBeGreaterThan(0);

    const closed = await servicesAt(prisma, afterMonth).cycles.close(messwala(w.messA), s.cycle.id, actorOf(w.boss));
    expect(closed.cycle).toMatchObject({ state: "CLOSED", closedByName: "Boss" });
    expect(closed.posted).toBe(preview.toPost.count);

    const lunchD25 = `${day(m0, 25)}`;
    const raviMeals = (await mealEntries(w.ravi)).map((e) => [e.entryType, e.serviceDate, e.amount]).sort();
    expect(raviMeals).toEqual(
      [
        ["SKIP_CREDIT", day(m0, 3), -2_500],
        ["SKIP_CREDIT", day(m0, 4), -2_275],
        ["CLOSURE_CREDIT", lunchD25, -5_000],
        ["CLOSURE_CREDIT", lunchD25, -4_550],
        ["ADDON_CHARGE", day(m0, 5), 1_600],
        ["ADDON_CHARGE", day(m0, 6), 7_000],
      ].sort(),
    );
    expect((await mealEntries(w.priya)).map((e) => [e.entryType, e.serviceDate, e.amount]).sort()).toEqual(
      [
        ["SKIP_CREDIT", day(m0, 22), -2_500],
        ["CLOSURE_CREDIT", lunchD25, -5_000],
        ["CLOSURE_CREDIT", lunchD25, -4_550],
      ].sort(),
    );
    expect((await mealEntries(w.ravi)).every((e) => e.postedCycleId === s.cycle.id)).toBe(true);
    expect((await mealEntries(w.ravi)).find((e) => e.entryType === "SKIP_CREDIT" && e.serviceDate === day(m0, 3))?.sourceKey).toBe(`skip:${s.skipD3.id}`);

    // Statements: frozen, balanced against the ledger, lines = entries posted in the cycle.
    const summary = await api().get(`${billing()}/summary?cycle=${s.cycle.id}`);
    expect(summary.status, JSON.stringify(summary.body)).toBe(200);
    expect(summary.body.basis).toBe("FROZEN");
    const raviRow = summary.body.accounts.find((a: { memberId: string }) => a.memberId === w.ravi);
    expect(raviRow).toMatchObject({
      openingBalancePaise: 0,
      feesPaise: 300_000,
      mealCreditsPaise: -2_500 - 2_275 - 5_000 - 4_550,
      addonChargesPaise: 8_600,
      closingBalancePaise: 300_000 - 14_325 + 8_600,
      entryCount: 7,
    });
    const statement = await api().get(`${billing()}/statements/${raviRow.statementId}`);
    expect(statement.status).toBe(200);
    expect(statement.body.lines).toHaveLength(7);
    expect(statement.body.lines.every((l: { postedCycleId: string }) => l.postedCycleId === s.cycle.id)).toBe(true);

    const rec = await api().get(`${billing()}/cycles/${s.cycle.id}/reconciliation`);
    expect(rec.status).toBe(200);
    expect(rec.body).toMatchObject({ balanced: true, uncoveredPolicy: "FLAG", pendingEvents: [], lateCorrections: [] });
    expect(rec.body.uncoveredCollections).toMatchObject([{ collectionId: s.uncovered, memberId: w.priya, date: day(m0, 10), studentName: "Priya Sharma" }]);
    expect(await auditActions()).toContain("billing_cycle.closed");

    // Idempotent and final: a second close is refused, nothing more is posted; the month cannot be changed any more.
    const count = await prisma.ledgerEntry.count();
    expect(await errorOf(servicesAt(prisma, afterMonth).cycles.close(messwala(w.messA), s.cycle.id, actorOf(w.boss)))).toMatchObject({ code: "CYCLE_ALREADY_CLOSED" });
    expect(await prisma.ledgerEntry.count()).toBe(count);
    expect(await errorOf(adjust(afterMonth, { memberId: w.ravi, kind: "SKIP", date: day(m0, 28), mealTypeId: w.meal.Lunch, overrideReason: "Asked in time" }))).toMatchObject({ code: "CYCLE_CLOSED" });
    expect(await errorOf(servicesAt(prisma, afterMonth).adjustments.cancel(messwala(w.messA), s.skipD3.id, { reason: null, overrideReason: "Wrong student" }, actorOf(w.boss)))).toMatchObject({ code: "CYCLE_CLOSED" });
    const sub = (await prisma.subscription.findFirstOrThrow({ where: { memberId: w.ravi } })).id;
    expect(await errorOf(servicesAt(prisma, afterMonth).subscriptions.end(messwala(w.messA), sub, day(m0, 15), actorOf(w.boss)))).toMatchObject({ code: "CYCLE_CLOSED" });
    // Corrections are ledger adjustments, posted into the open cycle.
    const fix = await servicesAt(prisma, afterMonth).ledger.recordAdjustment(messwala(w.messA), w.ravi, "fix-closed-month-1", { amountPaise: -1_000, reason: "Goodwill for the 25th" }, actorOf(w.boss));
    const m1Cycle = await prisma.billingCycle.findFirstOrThrow({ where: { messId: w.messA, state: "OPEN" } });
    expect(fix.body.entry.postedCycleId).toBe(m1Cycle.id);
    // The database refuses any posting into the closed cycle.
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(billing_period_lock_key(${w.messA}::uuid, ${`${m0}-01`}::date))`;
        const id = randomUUID();
        await tx.$executeRaw`INSERT INTO ledger_entries (id, mess_id, member_id, entry_type, amount_paise, posted_on, source_key, reason, created_by, posted_cycle_id)
          VALUES (${id}::uuid, ${w.messA}::uuid, ${w.ravi}::uuid, 'ADJUSTMENT', 100, CURRENT_DATE, ${`adjustment:${id}`}, 'Sneaky', ${w.boss.id}::uuid, ${s.cycle.id}::uuid)`;
      }),
    ).rejects.toThrow(/CYCLE_CLOSED/);
    // Statements and cycles are immutable.
    await expect(prisma.$executeRaw`UPDATE billing_statements SET closing_balance_paise = 0`).rejects.toThrow();
    await expect(prisma.$executeRaw`UPDATE billing_cycles SET state = 'OPEN', closed_at = NULL, closed_by = NULL WHERE id = ${s.cycle.id}::uuid`).rejects.toThrow(/only change is closing/);
  }, 90_000);
});

describe("late events (outbox)", () => {
  it("a void and a re-collection after the close are settled into the open cycle: credit, reversal, re-post #g2 — exactly once each", async () => {
    const s = await standardMonth();
    const { m0 } = s;
    const m1 = w.m(1);
    await openCycle(w, m1, at(day(m0, 15)));
    await servicesAt(prisma, at(day(m1, 2))).cycles.close(messwala(w.messA), s.cycle.id, actorOf(w.boss));
    const m1Cycle = await prisma.billingCycle.findFirstOrThrow({ where: { messId: w.messA, state: "OPEN" } });
    const later = at(day(m1, 3));

    // Voiding the skipped-but-collected lunch of the 2nd: now the skip earns its credit.
    await voidAt(w, s.collectedD2, later);
    const [row] = await prisma.billingOutbox.findMany();
    expect(row).toMatchObject({ memberId: w.ravi, eventKey: expect.stringMatching(/^void:/), processedAt: null, attempts: 0 });
    expect(await servicesAt(prisma, later).outbox.run()).toEqual({ processed: 1, failed: 0, skipped: 0 });
    const credit = (await mealEntries(w.ravi)).filter((e) => e.serviceDate === day(m0, 2));
    expect(credit).toMatchObject([{ entryType: "SKIP_CREDIT", amount: -2_500, sourceKey: `skip:${s.skipD2.id}`, postedCycleId: m1Cycle.id }]);
    expect(await prisma.billingOutbox.findFirstOrThrow()).toMatchObject({ processedCycleId: m1Cycle.id });
    expect(await auditActions()).toContain("billing.late_correction_posted");
    // Running again posts nothing.
    expect(await servicesAt(prisma, later).outbox.run()).toEqual({ processed: 0, failed: 0, skipped: 0 });

    // The student collects that lunch after all (a late scan): the credit is reversed.
    await collect(w, w.ravi, day(m0, 2), w.meal.Lunch, at(day(m0, 2), "12:20"));
    await servicesAt(prisma, later).outbox.run();
    let d2 = (await mealEntries(w.ravi)).filter((e) => e.serviceDate === day(m0, 2));
    expect(d2.map((e) => [e.entryType, e.amount])).toEqual([
      ["SKIP_CREDIT", -2_500],
      ["REVERSAL", 2_500],
    ]);
    // …and that scan is voided too: the credit is posted again under the next generation key.
    const again = await prisma.mealCollection.findFirstOrThrow({ where: { memberId: w.ravi, date: new Date(`${day(m0, 2)}T00:00:00Z`), void: { is: null } } });
    await voidAt(w, again.id, later);
    await servicesAt(prisma, later).outbox.run();
    d2 = (await mealEntries(w.ravi)).filter((e) => e.serviceDate === day(m0, 2));
    expect(d2.map((e) => [e.entryType, e.amount, e.sourceKey.replace(s.skipD2.id, "S").replace(/reversal:.*/, "reversal")])).toEqual([
      ["SKIP_CREDIT", -2_500, "skip:S"],
      ["REVERSAL", 2_500, "reversal"],
      ["SKIP_CREDIT", -2_500, "skip:S#g2"],
    ]);
    const events = await prisma.billingOutbox.findMany({ orderBy: { createdAt: "asc" } });
    expect(events).toHaveLength(3);
    expect(new Set(events.map((e) => e.eventKey)).size).toBe(3);
    expect(events.every((e) => e.processedCycleId === m1Cycle.id)).toBe(true);

    const rec = await api().get(`${billing()}/cycles/${m1Cycle.id}/reconciliation`);
    expect(rec.body.lateCorrections).toHaveLength(3);
    expect(rec.body.lateCorrections.every((e: { status: string }) => e.status === "PROCESSED")).toBe(true);
  }, 90_000);

  it("a late collection no subscription covers is settled (nothing posted) and listed, never charged", async () => {
    const s = await standardMonth();
    const { m0 } = s;
    const m1 = w.m(1);
    await openCycle(w, m1, at(day(m0, 15)));
    await servicesAt(prisma, at(day(m1, 2))).cycles.close(messwala(w.messA), s.cycle.id, actorOf(w.boss));
    const before = await balanceOf(prisma, w.priya);
    const scan = await servicesAt(prisma, at(day(m0, 11), "12:20")).meals.collect(kitchenOf(w.messA, w.kitchenMemberId), s.passD11.token, actorOf(w.kitchen));
    expect(scan.status).toBe("COLLECTED");
    expect(await servicesAt(prisma, at(day(m1, 3))).outbox.run()).toMatchObject({ processed: 1, failed: 0 });
    expect(await balanceOf(prisma, w.priya)).toBe(before);
    const rec = await api().get(`${billing()}/cycles/${s.cycle.id}/reconciliation`);
    expect(rec.body.uncoveredCollections.map((c: { date: string }) => c.date).sort()).toEqual([day(m0, 10), day(m0, 11)]);
  }, 90_000);
});

// ── Meal adjustments and eligibility ─────────────────────────────────────────

describe("meal adjustments", () => {
  it("on time before the cutoff; late only with a reason and an open cycle; one active skip; cancellations on time or overridden; audited without reasons", async () => {
    const m0 = w.m(0);
    await subscribe(w.ravi, `${m0}-01`);
    const d = day(m0, 9);
    const cutoff = at(d, "10:00"); // lunch 12:00 − 120 minutes
    const skip = await adjust(at(d, "09:59"), { memberId: w.ravi, kind: "SKIP", date: d, mealTypeId: w.meal.Lunch });
    expect(skip).toMatchObject({ kind: "SKIP", timeliness: "ON_TIME", cutoffAt: cutoff.toISOString(), recordedByName: "Boss", cancellation: null });
    expect(await errorOf(adjust(at(d, "09:00"), { memberId: w.ravi, kind: "SKIP", date: d, mealTypeId: w.meal.Lunch }))).toMatchObject({ code: "ALREADY_SKIPPED" });
    expect(await errorOf(adjust(at(d, "09:00"), { memberId: w.ravi, kind: "SKIP", date: d, mealTypeId: w.meal.Dinner, overrideReason: "Not needed" }))).toMatchObject({ code: "OVERRIDE_NOT_NEEDED" });

    // After the cutoff: a reason is required, and the month's cycle must be open.
    const lateDinner = { memberId: w.ravi, kind: "SKIP", date: d, mealTypeId: w.meal.Dinner };
    expect(await errorOf(adjust(at(d, "18:00"), lateDinner))).toMatchObject({ code: "OVERRIDE_REASON_REQUIRED" });
    expect(await errorOf(adjust(at(d, "18:00"), { ...lateDinner, overrideReason: "Phoned at noon" }))).toMatchObject({ code: "CYCLE_NOT_OPEN" });
    await openCycle(w, m0, new Date());
    const late = await adjust(at(d, "18:00"), { ...lateDinner, overrideReason: "Phoned at noon" });
    expect(late).toMatchObject({ timeliness: "LATE_OVERRIDE", overrideReason: "Phoned at noon" });

    // Cancelling: on time, then never twice; late needs a reason.
    const cancelled = await servicesAt(prisma, at(d, "08:00")).adjustments.cancel(messwala(w.messA), skip.id, { reason: "Changed plans", overrideReason: null }, actorOf(w.boss));
    expect(cancelled.cancellation).toMatchObject({ timeliness: "ON_TIME", reason: "Changed plans", cancelledByName: "Boss" });
    expect(await errorOf(servicesAt(prisma, at(d, "08:00")).adjustments.cancel(messwala(w.messA), skip.id, { reason: null, overrideReason: null }, actorOf(w.boss)))).toMatchObject({ code: "ALREADY_CANCELLED" });
    expect(await errorOf(servicesAt(prisma, at(d, "20:00")).adjustments.cancel(messwala(w.messA), late.id, { reason: null, overrideReason: null }, actorOf(w.boss)))).toMatchObject({ code: "OVERRIDE_REASON_REQUIRED" });
    expect((await servicesAt(prisma, at(d, "20:00")).adjustments.cancel(messwala(w.messA), late.id, { reason: null, overrideReason: "Recorded for the wrong student" }, actorOf(w.boss))).cancellation).toMatchObject({ timeliness: "LATE_OVERRIDE" });
    // After a cancellation the slot can be skipped again (a new row).
    expect((await adjust(at(d, "09:00"), { memberId: w.ravi, kind: "SKIP", date: d, mealTypeId: w.meal.Lunch })).id).not.toBe(skip.id);

    const actions = await prisma.auditLog.findMany({ where: { messId: w.messA, action: { startsWith: "meal_adjustment." } }, select: { action: true, metadata: true } });
    expect(actions.map((a) => a.action).sort()).toEqual(["meal_adjustment.cancelled", "meal_adjustment.cancelled_late", "meal_adjustment.recorded", "meal_adjustment.recorded", "meal_adjustment.recorded_late"].sort());
    expect(JSON.stringify(actions)).not.toMatch(/Phoned at noon|wrong student|Changed plans/);

    // The database keeps adjustments append-only and the stamp single.
    await expect(prisma.$executeRaw`UPDATE meal_adjustments SET quantity = 2 WHERE id = ${skip.id}::uuid`).rejects.toThrow(/only the cancellation stamp/);
    await expect(prisma.$executeRaw`DELETE FROM meal_adjustment_cancellations`).rejects.toThrow();
  }, 60_000);

  it("validates the slot and the item: skips only on scheduled meals, extra meals only off-plan, matching item kinds, reductions only where offered", async () => {
    const m0 = w.m(0);
    await subscribe(w.ravi, `${m0}-01`);
    const t = at(`${m0}-01`, "06:00");
    const d = day(m0, 9);
    expect(await errorOf(adjust(t, { memberId: w.priya, kind: "SKIP", date: d, mealTypeId: w.meal.Lunch }))).toMatchObject({ code: "NOT_SCHEDULED" });
    expect(await errorOf(adjust(t, { memberId: w.ravi, kind: "EXTRA_MEAL", date: d, mealTypeId: w.meal.Lunch, itemId: w.guestMeal.id }))).toMatchObject({ code: "ALREADY_COVERED" });
    expect(await errorOf(adjust(t, { memberId: w.ravi, kind: "EXTRA_ITEM", date: d, mealTypeId: w.meal.Lunch, itemId: w.guestMeal.id }))).toMatchObject({ code: "ITEM_KIND_MISMATCH" });
    expect(await errorOf(adjust(t, { memberId: w.ravi, kind: "SKIP", date: d, mealTypeId: w.meal.Breakfast }))).toMatchObject({ code: "NO_SERVICE_TIME" });
    expect(await errorOf(adjust(t, { memberId: w.ravi, kind: "SKIP", date: `${w.m(-1)}-15`, mealTypeId: w.meal.Lunch }))).toMatchObject({ code: "BILLING_NOT_ENABLED" });
    const reduction = await adjust(t, { memberId: w.ravi, kind: "ITEM_REDUCTION", date: d, mealTypeId: w.meal.Lunch, itemId: w.roti.id });
    expect(reduction).toMatchObject({ unitPricePaise: 500, itemName: "Roti" }); // the reduction credit, copied
    const extra = await adjust(t, { memberId: w.ravi, kind: "EXTRA_ITEM", date: d, mealTypeId: w.meal.Lunch, itemId: w.roti.id, quantity: 3 });
    expect(extra).toMatchObject({ unitPricePaise: 800, quantity: 3 });
    // Over HTTP: messwala only, the student and ids are the mess's own.
    const body = { memberId: w.ravi, kind: "SKIP", date: day(m0, 12), mealTypeId: w.meal.Lunch, requestedVia: "PHONE" };
    expect((await as(w.server, w.kitchen).post(`${billing()}/meal-adjustments`, body)).status).toBe(403);
    expect((await as(w.server, w.bossB).post(`${billing(w.messB)}/meal-adjustments`, body)).status).toBe(404);
    const ok = await api().post(`${billing()}/meal-adjustments`, body);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const listed = await api().get(`${billing()}/meal-adjustments?memberId=${w.ravi}&from=${m0}-01&to=${lastDay(m0)}`);
    expect(listed.body.items).toHaveLength(3);
  }, 60_000);

  it("pass eligibility: an EXTRA_MEAL order lets an unsubscribed student collect; cancelled, it does not; dues never block", async () => {
    const m0 = w.m(0);
    await publishRange(w, day(m0, 9), day(m0, 9));
    const d = day(m0, 9);
    const t = at(d, "12:15");
    const meals = servicesAt(prisma, t).meals;
    const refusal = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof PassRefusedError ? e.refusal : e));
    expect(await refusal(meals.issuePass({ messId: w.messA, memberId: w.priya, date: d, mealTypeId: w.meal.Lunch, channel: "DEV" }))).toBe("NOT_SUBSCRIBED");
    const order = await adjust(at(d, "06:00"), { memberId: w.priya, kind: "EXTRA_MEAL", date: d, mealTypeId: w.meal.Lunch, itemId: w.guestMeal.id });
    expect(await refusal(meals.issuePass({ messId: w.messA, memberId: w.priya, date: d, mealTypeId: w.meal.Lunch, channel: "DEV" }))).toBeNull();
    await servicesAt(prisma, at(d, "06:30")).adjustments.cancel(messwala(w.messA), order.id, { reason: null, overrideReason: null }, actorOf(w.boss));
    expect(await refusal(meals.issuePass({ messId: w.messA, memberId: w.priya, date: d, mealTypeId: w.meal.Lunch, channel: "DEV" }))).toBe("NOT_SUBSCRIBED");
    // Ravi owes ₹3,000.00 and still gets his pass.
    await subscribe(w.ravi, `${m0}-01`);
    await openCycle(w, m0, new Date());
    expect(await balanceOf(prisma, w.ravi)).toBe(300_000);
    expect(await refusal(meals.issuePass({ messId: w.messA, memberId: w.ravi, date: d, mealTypeId: w.meal.Lunch, channel: "DEV" }))).toBeNull();
  }, 60_000);
});

// ── Access ───────────────────────────────────────────────────────────────────

describe("permissions and tenant isolation", () => {
  it("messwala only; another mess's cycles, statements and adjustments are 404; manual postings land in the open cycle", async () => {
    const m0 = w.m(0);
    await subscribe(w.ravi, `${m0}-01`);
    const opened = await openCycle(w, m0, new Date());
    const cycleId = opened.cycle.id;
    expect((await as(w.server, w.kitchen).get(`${billing()}/cycles`)).status).toBe(403);
    expect((await as(w.server, w.bossB).get(`${billing()}/cycles`)).status).toBe(404);
    expect((await as(w.server, w.bossB).get(`${billing(w.messB)}/cycles/${cycleId}/reconciliation`)).status).toBe(404);
    expect((await as(w.server, w.bossB).get(`${billing(w.messB)}/summary?cycle=${cycleId}`)).status).toBe(404);
    expect((await as(w.server, w.bossB).post(`${billing(w.messB)}/cycles/${cycleId}/close`)).status).toBe(404);
    expect((await as(w.server, w.bossB).get(`${billing(w.messB)}/statements/${randomUUID()}`)).status).toBe(404);
    expect((await api().get(`${billing()}/cycles`)).body).toMatchObject({ cycles: [{ id: cycleId, state: "OPEN" }], nextMonthToOpen: null });
    expect((await as(w.server, w.bossB).get(`${billing(w.messB)}/cycles`)).body.cycles).toEqual([]);
    const live = await api().get(`${billing()}/summary?cycle=${cycleId}`);
    expect(live.body).toMatchObject({ basis: "LIVE", totals: { feesPaise: 300_000 } });

    // A payment goes into the open cycle containing today… or, today being before m0, the next open one.
    const pay = await api().post(`${billing()}/accounts/${w.ravi}/payments`, { amountPaise: 100_000, method: "UPI", receivedOn: new Date().toISOString().slice(0, 10) }).set("Idempotency-Key", "engine-pay-0001");
    expect(pay.status, JSON.stringify(pay.body)).toBe(201);
    expect(pay.body.entry.postedCycleId).toBe(cycleId);
    // The dashboard's recent entries: newest first, this mess only, with the student's name; view permission.
    const recent = await api().get(`${billing()}/ledger/recent?limit=5`);
    expect(recent.status).toBe(200);
    expect(recent.body.entries.map((e: { type: string; studentName: string; amountPaise: number }) => [e.type, e.studentName, e.amountPaise])).toEqual([
      ["PAYMENT", "Ravi Kumar", -100_000],
      ["PLAN_FEE", "Ravi Kumar", 300_000],
    ]);
    expect((await api().get(`${billing()}/ledger/recent?limit=0`)).status).toBe(400);
    expect((await as(w.server, w.kitchen).get(`${billing()}/ledger/recent`)).status).toBe(403);
    expect((await as(w.server, w.bossB).get(`${billing(w.messB)}/ledger/recent`)).body.entries).toEqual([]);
    // Another mess has no billing cycle: its payment is refused, nothing written (every entry belongs to a cycle).
    const payB = await as(w.server, w.bossB).post(`${billing(w.messB)}/accounts/${w.studentB}/payments`, { amountPaise: 5_000, method: "CASH", receivedOn: new Date().toISOString().slice(0, 10) }).set("Idempotency-Key", "engine-pay-0002");
    expect(payB.status).toBe(409);
    expect(payB.body.error.code).toBe("NO_OPEN_CYCLE");
    expect(await prisma.payment.count({ where: { messId: w.messB } })).toBe(0);
    // Outbox retry is the mess's own.
    expect((await api().post(`${billing()}/outbox/retry`)).body).toEqual({ reset: 0, processed: 0, failed: 0, skipped: 0 });
    expect((await as(w.server, w.kitchen).post(`${billing()}/outbox/retry`)).status).toBe(403);
  }, 60_000);
});

// ── M4c corrections: R3, guest meals, cycle assignment, dismissal ─────────────

describe("R3: extra items and extra meals", () => {
  it("cutoff boundary: at the cutoff instant is on time (recording and cancelling); one millisecond later needs an override", async () => {
    const m0 = w.m(0);
    await subscribe(w.ravi, `${m0}-01`);
    await openCycle(w, m0, new Date());
    const d = day(m0, 9);
    const cutoff = at(d, "10:00"); // lunch 12:00 − 120 minutes
    const order = { memberId: w.ravi, kind: "EXTRA_ITEM", date: d, mealTypeId: w.meal.Lunch, itemId: w.roti.id };
    expect(await adjust(cutoff, order)).toMatchObject({ timeliness: "ON_TIME", cutoffAt: cutoff.toISOString() });
    const justLate = new Date(cutoff.getTime() + 1);
    expect(await errorOf(adjust(justLate, { ...order, mealTypeId: w.meal.Lunch, quantity: 2 }))).toMatchObject({ code: "OVERRIDE_REASON_REQUIRED" });
    const second = await adjust(at(d, "09:00"), { ...order, quantity: 2 });
    const onTime = await servicesAt(prisma, cutoff).adjustments.cancel(messwala(w.messA), second.id, { reason: null, overrideReason: null }, actorOf(w.boss));
    expect(onTime.cancellation).toMatchObject({ timeliness: "ON_TIME", chargeRetained: false });
    const third = await adjust(at(d, "09:00"), { ...order, quantity: 3 });
    expect(await errorOf(servicesAt(prisma, justLate).adjustments.cancel(messwala(w.messA), third.id, { reason: null, overrideReason: null }, actorOf(w.boss)))).toMatchObject({
      code: "OVERRIDE_REASON_REQUIRED",
    });
  }, 60_000);

  it("charged unless cancelled on time: served or not, collected or not; a late (wrong-student) cancellation keeps the charge", async () => {
    const m0 = w.m(0);
    const m1 = w.m(1);
    await subscribe(w.ravi, `${m0}-01`);
    await publishRange(w, `${m0}-01`, lastDay(m0), [day(m0, 12)]); // the 12th is not served at all
    const cycle = (await openCycle(w, m0, new Date())).cycle;
    const early = at(`${m0}-01`, "06:00");
    const extra = (date: string, quantity: number) => adjust(early, { memberId: w.ravi, kind: "EXTRA_ITEM", date, mealTypeId: w.meal.Lunch, itemId: w.roti.id, quantity });
    const notCollected = await extra(day(m0, 11), 1); // served, never collected → 800
    const notServed = await extra(day(m0, 12), 2); // not served → still 1600
    const onTime = await extra(day(m0, 13), 3); // cancelled on time → nothing
    const late = await extra(day(m0, 14), 4); // cancelled late (wrong student) → still 3200
    // Priya (no plan) orders an extra meal on the unserved 12th: charged too.
    const extraMeal = await adjust(early, { memberId: w.priya, kind: "EXTRA_MEAL", date: day(m0, 12), mealTypeId: w.meal.Lunch, itemId: w.guestMeal.id });
    await servicesAt(prisma, at(day(m0, 13), "08:00")).adjustments.cancel(messwala(w.messA), onTime.id, { reason: "Changed plans", overrideReason: null }, actorOf(w.boss));
    expect(await errorOf(servicesAt(prisma, at(day(m0, 14), "13:00")).adjustments.cancel(messwala(w.messA), late.id, { reason: null, overrideReason: null }, actorOf(w.boss)))).toMatchObject({
      code: "OVERRIDE_REASON_REQUIRED",
    });
    const lateCancel = await servicesAt(prisma, at(day(m0, 14), "13:00")).adjustments.cancel(
      messwala(w.messA),
      late.id,
      { reason: null, overrideReason: "Recorded for the wrong student" },
      actorOf(w.boss),
    );
    expect(lateCancel.cancellation).toMatchObject({ timeliness: "LATE_OVERRIDE", chargeRetained: true });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "meal_adjustment.cancelled_late" } });
    expect(audit.metadata).toMatchObject({ chargeRetained: true });
    expect(JSON.stringify(audit.metadata)).not.toContain("wrong student");

    await openCycle(w, m1, at(day(m0, 15)));
    await servicesAt(prisma, at(day(m1, 2))).cycles.close(messwala(w.messA), cycle.id, actorOf(w.boss));
    const orders = await prisma.ledgerEntry.findMany({ where: { entryType: "ADDON_CHARGE" }, select: { sourceKey: true, amountPaise: true } });
    expect(Object.fromEntries(orders.map((o) => [o.sourceKey, Number(o.amountPaise)]))).toEqual({
      [`order:${notCollected.id}`]: 800,
      [`order:${notServed.id}`]: 1_600,
      [`order:${late.id}`]: 3_200,
      [`order:${extraMeal.id}`]: 7_000, // the meal item's price
    });
  }, 90_000);

  it("item reductions are credited only when the meal was collected", async () => {
    const m0 = w.m(0);
    const m1 = w.m(1);
    await subscribe(w.ravi, `${m0}-01`);
    await publishRange(w, `${m0}-01`, lastDay(m0));
    const cycle = (await openCycle(w, m0, new Date())).cycle;
    const early = at(`${m0}-01`, "06:00");
    const collectedRed = await adjust(early, { memberId: w.ravi, kind: "ITEM_REDUCTION", date: day(m0, 10), mealTypeId: w.meal.Lunch, itemId: w.roti.id, quantity: 2 });
    await adjust(early, { memberId: w.ravi, kind: "ITEM_REDUCTION", date: day(m0, 11), mealTypeId: w.meal.Lunch, itemId: w.roti.id });
    await collect(w, w.ravi, day(m0, 10), w.meal.Lunch);
    await openCycle(w, m1, at(day(m0, 15)));
    await servicesAt(prisma, at(day(m1, 2))).cycles.close(messwala(w.messA), cycle.id, actorOf(w.boss));
    const credits = await prisma.ledgerEntry.findMany({ where: { entryType: "REDUCTION_CREDIT" }, select: { sourceKey: true, amountPaise: true } });
    expect(credits).toEqual([{ sourceKey: `order:${collectedRed.id}`, amountPaise: -1_000n }]);
  }, 90_000);
});

describe("guest meals", () => {
  it("are recorded only after the meal was served, always charged, and can never be cancelled (service and database)", async () => {
    const m0 = w.m(0);
    await subscribe(w.ravi, `${m0}-01`);
    await publishRange(w, `${m0}-01`, day(m0, 10), [day(m0, 9)]);
    await openCycle(w, m0, new Date());
    const guest = { memberId: w.ravi, kind: "GUEST_MEAL", date: day(m0, 8), mealTypeId: w.meal.Lunch, itemId: w.guestMeal.id, quantity: 2 };
    expect(await errorOf(adjust(at(day(m0, 8), "06:00"), guest))).toMatchObject({ code: "GUEST_MEAL_TOO_EARLY" });
    expect(await errorOf(adjust(at(day(m0, 8), "14:29"), guest))).toMatchObject({ code: "GUEST_MEAL_TOO_EARLY" }); // still being served
    expect(await errorOf(adjust(at(day(m0, 9), "20:00"), { ...guest, date: day(m0, 9) }))).toMatchObject({ code: "MEAL_NOT_SERVED" });
    expect(await errorOf(adjust(at(day(m0, 8), "15:00"), { ...guest, overrideReason: "Late entry" }))).toMatchObject({ code: "OVERRIDE_NOT_NEEDED" });
    const recorded = await adjust(at(day(m0, 8), "14:30"), guest);
    expect(recorded).toMatchObject({ kind: "GUEST_MEAL", timeliness: "AFTER_SERVICE", quantity: 2, unitPricePaise: 7_000 });
    expect(await errorOf(servicesAt(prisma, at(day(m0, 8), "15:00")).adjustments.cancel(messwala(w.messA), recorded.id, { reason: null, overrideReason: "Not a guest" }, actorOf(w.boss)))).toMatchObject({
      code: "GUEST_MEAL_NOT_CANCELLABLE",
    });
    // Even direct SQL holding the period lock cannot cancel it.
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(billing_period_lock_key(${w.messA}::uuid, ${day(m0, 8)}::date))`;
        await tx.$executeRaw`INSERT INTO meal_adjustment_cancellations (id, mess_id, adjustment_id, cancelled_by, timeliness, override_reason)
          VALUES (${randomUUID()}::uuid, ${w.messA}::uuid, ${recorded.id}::uuid, ${w.boss.id}::uuid, 'LATE_OVERRIDE', 'Direct cancel')`;
      }),
    ).rejects.toThrow(/GUEST_MEAL_NOT_CANCELLABLE/);
  }, 60_000);
});

describe("every ledger entry belongs to a billing cycle", () => {
  it("no open cycle containing or after the date → NO_OPEN_CYCLE (payments, refunds, adjustments, reversals), nothing written; never another cycle", async () => {
    const m0 = w.m(0);
    const today = new Date().toISOString().slice(0, 10);
    const paymentBody = { amountPaise: 10_000, method: "CASH" as const, reference: null, receivedOn: today };
    // No cycle at all.
    const refused = await servicesAt(prisma, new Date()).ledger.recordAdjustment(messwala(w.messA), w.ravi, "no-cycle-adj-1", { amountPaise: 500, reason: "Opening dues" }, actorOf(w.boss)).then(
      () => null,
      (e: { code?: string }) => e.code,
    );
    expect(refused).toBe("NO_OPEN_CYCLE");
    // Only m0 open: a payment today (before m0) goes into m0, the oldest open cycle after the date…
    const c0 = (await openCycle(w, m0, new Date())).cycle;
    const paid = await servicesAt(prisma, new Date()).ledger.recordPayment(messwala(w.messA), w.ravi, "cycle-pay-0001", paymentBody, actorOf(w.boss));
    expect(paid.body.entry.postedCycleId).toBe(c0.id);
    // …but standing after m0 (m1 not opened) every manual posting is refused — no fallback to m0.
    const after = servicesAt(prisma, at(day(w.m(1), 3))).ledger;
    const codeOf = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code);
    expect(await codeOf(after.recordPayment(messwala(w.messA), w.ravi, "cycle-pay-0002", paymentBody, actorOf(w.boss)))).toBe("NO_OPEN_CYCLE");
    expect(await codeOf(after.recordAdjustment(messwala(w.messA), w.ravi, "cycle-adj-0002", { amountPaise: -500, reason: "Goodwill" }, actorOf(w.boss)))).toBe("NO_OPEN_CYCLE");
    expect(await codeOf(after.reverseEntry(messwala(w.messA), paid.body.entry.id, "cycle-rev-0002", { reason: "Bounced" }, actorOf(w.boss)))).toBe("NO_OPEN_CYCLE");
    expect(await codeOf(after.recordRefund(messwala(w.messA), w.ravi, "cycle-ref-0002", { paymentId: paid.body.payment.id, amountPaise: 100, method: "CASH", reference: null, paidOn: today, reason: "Overpaid" }, actorOf(w.boss)))).toBe(
      "NO_OPEN_CYCLE",
    );
    expect(await prisma.ledgerEntry.count()).toBe(1);
    expect(await prisma.payment.count()).toBe(1);
    // The database: posted_cycle_id is NOT NULL, and a manual entry always names its actor.
    const column = await prisma.$queryRaw<{ nullable: string }[]>`SELECT is_nullable AS nullable FROM information_schema.columns WHERE table_name = 'ledger_entries' AND column_name = 'posted_cycle_id'`;
    expect(column[0]?.nullable).toBe("NO");
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(billing_period_lock_key(${w.messA}::uuid, ${`${m0}-01`}::date))`;
        const id = randomUUID();
        await tx.$executeRaw`INSERT INTO ledger_entries (id, mess_id, member_id, entry_type, amount_paise, posted_on, source_key, reason, posted_cycle_id)
          VALUES (${id}::uuid, ${w.messA}::uuid, ${w.ravi}::uuid, 'ADJUSTMENT', 100, CURRENT_DATE, ${`adjustment:${id}`}, 'No actor', ${c0.id}::uuid)`;
      }),
    ).rejects.toThrow(/ledger_entries_creator/);
  }, 60_000);
});

describe("dismissing uncovered collections", () => {
  it("needs a reason; records actor and time; idempotent; immutable; never a ledger entry; only for an uncovered, counted collection", async () => {
    const s = await standardMonth();
    const { m0 } = s;
    await openCycle(w, w.m(1), at(day(m0, 15)));
    await servicesAt(prisma, at(day(w.m(1), 2))).cycles.close(messwala(w.messA), s.cycle.id, actorOf(w.boss));
    const url = `${billing()}/cycles/${s.cycle.id}/uncovered-collections/${s.uncovered}/dismiss`;
    const entries = await prisma.ledgerEntry.count();

    expect((await api().post(url, { reason: "  " })).status).toBe(400);
    expect((await as(w.server, w.kitchen).post(url, { reason: "Paid in cash at the counter" })).status).toBe(403);
    expect((await as(w.server, w.bossB).post(`${billing(w.messB)}/cycles/${s.cycle.id}/uncovered-collections/${s.uncovered}/dismiss`, { reason: "Not ours" })).status).toBe(404);
    // A covered collection is not "uncovered".
    expect((await api().post(`${billing()}/cycles/${s.cycle.id}/uncovered-collections/${s.collectedD10}/dismiss`, { reason: "Covered anyway" })).body.error.code).toBe("NOT_UNCOVERED");

    const first = await api().post(url, { reason: "Paid in cash at the counter" });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body).toMatchObject({ collectionId: s.uncovered, cycleId: s.cycle.id, reason: "Paid in cash at the counter", dismissedByName: "Boss" });
    // Same request again (or at the same time): the same dismissal, marked as a replay.
    const [again, parallel] = await Promise.all([api().post(url, { reason: "Paid in cash at the counter" }), api().post(url, { reason: "Paid in cash at the counter" })]);
    for (const r of [again, parallel]) {
      expect(r.status).toBe(200);
      expect(r.headers["idempotent-replayed"]).toBe("true");
      expect(r.body.id).toBe(first.body.id);
    }
    expect((await api().post(url, { reason: "Something else" })).body.error.code).toBe("ALREADY_DISMISSED");
    expect(await prisma.uncoveredCollectionDismissal.count()).toBe(1);
    expect(await prisma.ledgerEntry.count()).toBe(entries); // never a financial entry

    const rec = (await api().get(`${billing()}/cycles/${s.cycle.id}/reconciliation`)).body;
    expect(rec.openUncoveredCount).toBe(0);
    expect(rec.uncoveredCollections[0].dismissal).toMatchObject({ id: first.body.id, reason: "Paid in cash at the counter" });
    const audit = await prisma.auditLog.findMany({ where: { action: "billing.uncovered_collection_dismissed" } });
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain("Paid in cash");
    await expect(prisma.$executeRaw`UPDATE billing_uncovered_dismissals SET reason = 'Edited'`).rejects.toThrow();
    await expect(prisma.$executeRaw`DELETE FROM billing_uncovered_dismissals`).rejects.toThrow();

    // A voided collection needs no review.
    const scan = await servicesAt(prisma, at(day(m0, 11), "12:20")).meals.collect(kitchenOf(w.messA, w.kitchenMemberId), s.passD11.token, actorOf(w.kitchen));
    if (scan.status !== "COLLECTED") throw new Error("not collected");
    await voidAt(w, scan.collection.id, at(day(w.m(1), 3)));
    expect((await api().post(`${billing()}/cycles/${s.cycle.id}/uncovered-collections/${scan.collection.id}/dismiss`, { reason: "Voided anyway" })).body.error.code).toBe("COLLECTION_VOIDED");
  }, 90_000);
});
