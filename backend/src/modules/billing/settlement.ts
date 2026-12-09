import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../shared/errors/app-error.js";
import { addDays, isoWeekday } from "../menus/domain/calendar.js";
import { applyBps, type Paise } from "./money.js";
import { maskIncludes, type WeekdayMask } from "./plan-pricing.js";

/**
 * Settlement (approved design v2 §4 and §7, v4 C2/C3): from PINNED inputs only, the meal entries one student's
 * account should have for one month, compared with the entries it has.
 *
 * Per (student, date, meal type) a subscription covers — the first matching rule applies:
 *   1. not in the plan's schedule                → nothing (only one-off orders apply)
 *   2. scheduled, NOT SERVED (latest published   → CLOSURE_CREDIT  = rate × closure bps (approved: 100 %);
 *      version missing or withdrawn)                skips and standing portion changes are ignored
 *   3. served and COLLECTED (a collection that   → no skip credit; standing portion changes (ADDON_CHARGE /
 *      was not voided)                              REDUCTION_CREDIT) and one-off ITEM_REDUCTIONs apply
 *   4. served, not collected, a live SKIP        → SKIP_CREDIT = round_half_up(rate × skip bps / 10000)
 *   5. otherwise                                 → nothing
 * One-off orders (approved R3): EXTRA_ITEM and EXTRA_MEAL are charged unless cancelled ON TIME (by the stored
 * cutoff) — whether or not the meal was served or collected; a late (override) cancellation keeps the charge.
 * GUEST_MEAL (recorded after serving, never cancellable) is always charged. ITEM_REDUCTION is credited only when
 * the meal was collected (rule 3), and not after any cancellation.
 * A counted collection on a slot no subscription covers (and no live EXTRA_MEAL order) is never charged: it is
 * listed for review (policy FLAG) or ignored.
 *
 * Closures (Batch B, approved decisions A and B) — the slot's closure kind comes from `mess_closed_meals`:
 *   HOLIDAY / WEEKLY_OFF (planned) → the meal counts as NOT SERVED, so rule 2 (CLOSURE_CREDIT) applies — the
 *                                    existing policy for closed, unserved meals, unchanged.
 *   EMERGENCY                      → NO closure credit for anyone, collected or not: rule 2 never applies; rules 3–5
 *                                    apply as on any other day (a live SKIP keeps its skip credit).
 *   Orders on ANY closed slot: an EXTRA_ITEM / EXTRA_MEAL is charged only if it was DELIVERED (the student has a
 *   counted collection of that meal) — the mess, not the student, stopped the service, so an undelivered order is
 *   waived even after its cancellation deadline. A delivered one keeps R3 as usual. GUEST_MEAL (recorded after
 *   serving) keeps its charge. On days without a closure R3 is unchanged.
 *
 * Source keys: skip:{adj} · closure:{sub}:{date}:{meal} · standing:{change}:{date}:{meal} · order:{adj}; after a
 * settlement reversal the base key is re-posted as {base}#g{n}, n = 1 + the number of reversed entries with it.
 * Rounding: per unit, half up, then × quantity — every total is a plain integer sum.
 */

export const MEAL_ENTRY_TYPES = ["SKIP_CREDIT", "CLOSURE_CREDIT", "ADDON_CHARGE", "REDUCTION_CREDIT"] as const;
export type MealEntryType = (typeof MEAL_ENTRY_TYPES)[number];
export const SETTLEMENT_REVERSAL_REASON = "Settlement: no longer applies";

export interface SettlementPolicy {
  skipCreditBps: number;
  closureCreditBps: number;
}

export interface MonthFacts {
  monthStart: string;
  monthEnd: string;
  subscriptions: Array<{
    id: string;
    startsOn: string;
    endsOn: string | null;
    meals: Array<{ mealTypeId: string; ratePaise: Paise; weekdays: WeekdayMask }>;
  }>;
  /** Standing portion changes of those subscriptions (effective on or before the month's end). */
  itemChanges: Array<{
    id: string;
    subscriptionId: string;
    itemId: string;
    mealTypeId: string;
    quantityDelta: number;
    effectiveFrom: string;
    /** Tie-break among changes from the same date: later rows win (created_at, then id). */
    createdAt: string;
    unitPricePaise: Paise;
    reductionCreditPaise: Paise | null;
  }>;
  adjustments: Array<{
    id: string;
    kind: "SKIP" | "EXTRA_ITEM" | "ITEM_REDUCTION" | "EXTRA_MEAL" | "GUEST_MEAL";
    date: string;
    mealTypeId: string;
    quantity: number;
    unitPricePaise: Paise | null;
    cancelled: boolean;
    /** How the cancellation was judged (null: not cancelled). Only an ON_TIME one removes an order's charge. */
    cancellation?: "ON_TIME" | "LATE_OVERRIDE" | null;
  }>;
  /** Counted (not voided) collections. */
  collections: Array<{ id: string; date: string; mealTypeId: string; createdAt: string }>;
  /** Slots whose latest published version is PUBLISHED (not withdrawn). */
  served: Set<string>;
  /** Closed slots and the closure that applies (EMERGENCY > HOLIDAY > WEEKLY_OFF). Absent: no closures. */
  closures?: Map<string, ClosureKindFact>;
}

export type ClosureKindFact = "HOLIDAY" | "WEEKLY_OFF" | "EMERGENCY";

export interface ExistingMealEntry {
  id: string;
  sourceKey: string;
  type: MealEntryType;
  amountPaise: Paise;
  serviceDate: string;
  mealTypeId: string;
  reversed: boolean;
}

export interface ExpectedEntry {
  baseKey: string;
  type: MealEntryType;
  amountPaise: Paise;
  serviceDate: string;
  mealTypeId: string;
}

/** R3: an order is charged unless it was cancelled ON TIME (a late, overridden cancellation keeps the charge). */
export const orderCharged = (a: Pick<MonthFacts["adjustments"][number], "cancelled" | "cancellation">): boolean =>
  !a.cancelled || (a.cancellation !== undefined && a.cancellation !== null && a.cancellation !== "ON_TIME");

export const slotKey = (date: string, mealTypeId: string): string => `${date}|${mealTypeId}`;
export const baseKeyOf = (sourceKey: string): string => sourceKey.replace(/#g\d+$/, "");

interface CoveredSlot {
  subscriptionId: string;
  date: string;
  mealTypeId: string;
  ratePaise: Paise;
}

/** The slots the month's subscriptions schedule (rule 1 filters the rest out). */
function coveredSlots(facts: MonthFacts): Map<string, CoveredSlot> {
  const covered = new Map<string, CoveredSlot>();
  for (const s of facts.subscriptions) {
    if (s.endsOn !== null && s.endsOn < s.startsOn) continue; // cancelled before it started
    const from = s.startsOn > facts.monthStart ? s.startsOn : facts.monthStart;
    const to = s.endsOn !== null && s.endsOn < facts.monthEnd ? s.endsOn : facts.monthEnd;
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const weekday = isoWeekday(d);
      for (const m of s.meals) {
        if (maskIncludes(m.weekdays, weekday)) covered.set(slotKey(d, m.mealTypeId), { subscriptionId: s.id, date: d, mealTypeId: m.mealTypeId, ratePaise: m.ratePaise });
      }
    }
  }
  return covered;
}

/** The standing changes in force for one subscription, meal and date: per item, the newest (0 = none). */
function standingChanges(facts: MonthFacts, subscriptionId: string, mealTypeId: string, date: string) {
  const newest = new Map<string, MonthFacts["itemChanges"][number]>();
  for (const c of facts.itemChanges) {
    if (c.subscriptionId !== subscriptionId || c.mealTypeId !== mealTypeId || c.effectiveFrom > date) continue;
    const seen = newest.get(c.itemId);
    if (
      !seen ||
      c.effectiveFrom > seen.effectiveFrom ||
      (c.effectiveFrom === seen.effectiveFrom && (c.createdAt > seen.createdAt || (c.createdAt === seen.createdAt && c.id > seen.id)))
    ) {
      newest.set(c.itemId, c);
    }
  }
  return [...newest.values()].filter((c) => c.quantityDelta !== 0);
}

/**
 * The meal entries the account should have for the month (optionally only for some slots). Pure: the same facts
 * always give the same entries.
 */
export function expectedEntries(facts: MonthFacts, policy: SettlementPolicy, only?: ReadonlySet<string>): ExpectedEntry[] {
  const out: ExpectedEntry[] = [];
  const push = (baseKey: string, type: MealEntryType, amountPaise: Paise, serviceDate: string, mealTypeId: string) => {
    if (amountPaise !== 0n) out.push({ baseKey, type, amountPaise, serviceDate, mealTypeId });
  };
  const inScope = (key: string) => !only || only.has(key);
  const covered = coveredSlots(facts);
  const collected = new Set(facts.collections.map((c) => slotKey(c.date, c.mealTypeId)));
  const inMonth = facts.adjustments.filter((a) => a.date >= facts.monthStart && a.date <= facts.monthEnd);
  const live = inMonth.filter((a) => !a.cancelled);
  const closureOf = (key: string): ClosureKindFact | undefined => facts.closures?.get(key);
  /** Planned closures make the meal unserved; an emergency one never does (it must not create closure credit). */
  const servedEffective = (key: string): boolean => {
    const closure = closureOf(key);
    if (closure === "EMERGENCY") return true;
    if (closure === "HOLIDAY" || closure === "WEEKLY_OFF") return false;
    return facts.served.has(key);
  };

  for (const [key, slot] of covered) {
    if (!inScope(key)) continue;
    if (!servedEffective(key)) {
      push(`closure:${slot.subscriptionId}:${slot.date}:${slot.mealTypeId}`, "CLOSURE_CREDIT", -applyBps(slot.ratePaise, policy.closureCreditBps), slot.date, slot.mealTypeId);
      continue;
    }
    if (collected.has(key)) {
      for (const c of standingChanges(facts, slot.subscriptionId, slot.mealTypeId, slot.date)) {
        const sourceKey = `standing:${c.id}:${slot.date}:${slot.mealTypeId}`;
        if (c.quantityDelta > 0) push(sourceKey, "ADDON_CHARGE", c.unitPricePaise * BigInt(c.quantityDelta), slot.date, slot.mealTypeId);
        else if (c.reductionCreditPaise !== null) push(sourceKey, "REDUCTION_CREDIT", -c.reductionCreditPaise * BigInt(-c.quantityDelta), slot.date, slot.mealTypeId);
      }
      continue;
    }
    const skip = live.find((a) => a.kind === "SKIP" && slotKey(a.date, a.mealTypeId) === key);
    if (skip) push(`skip:${skip.id}`, "SKIP_CREDIT", -applyBps(slot.ratePaise, policy.skipCreditBps), slot.date, slot.mealTypeId);
  }

  for (const a of inMonth) {
    const key = slotKey(a.date, a.mealTypeId);
    if (!inScope(key) || a.kind === "SKIP" || a.unitPricePaise === null) continue;
    const amount = a.unitPricePaise * BigInt(a.quantity);
    if (a.kind === "GUEST_MEAL" || a.kind === "EXTRA_ITEM" || a.kind === "EXTRA_MEAL") {
      // R3: served or not, collected or not; only an on-time cancellation removes the charge.
      // Closure exception (decision B): on a closed meal an undelivered extra is waived.
      const waived = a.kind !== "GUEST_MEAL" && closureOf(key) !== undefined && !collected.has(key);
      if (orderCharged(a) && !waived) push(`order:${a.id}`, "ADDON_CHARGE", amount, a.date, a.mealTypeId);
    } else if (a.kind === "ITEM_REDUCTION") {
      if (!a.cancelled && covered.has(key) && servedEffective(key) && collected.has(key)) push(`order:${a.id}`, "REDUCTION_CREDIT", -amount, a.date, a.mealTypeId);
    }
  }
  return out;
}

/** Counted collections on slots no subscription covers and no charged EXTRA_MEAL order pays for: never charged. */
export function uncoveredCollections(facts: MonthFacts): MonthFacts["collections"] {
  const covered = coveredSlots(facts);
  const ordered = new Set(facts.adjustments.filter((a) => a.kind === "EXTRA_MEAL" && orderCharged(a)).map((a) => slotKey(a.date, a.mealTypeId)));
  return facts.collections.filter((c) => {
    const key = slotKey(c.date, c.mealTypeId);
    return !covered.has(key) && !ordered.has(key);
  });
}

export interface SettlementPlan {
  inserts: Array<ExpectedEntry & { sourceKey: string }>;
  reversals: ExistingMealEntry[];
}

/**
 * Compares what should exist with what does (in scope): a missing entry is posted (re-posts get the next #g{n}),
 * a live entry no longer expected is reversed, and a live entry with a different amount is SETTLEMENT_MISMATCH
 * (impossible with pinned inputs: it means a bug, so nothing is written).
 */
export function planSettlement(expected: readonly ExpectedEntry[], existing: readonly ExistingMealEntry[], only?: ReadonlySet<string>): SettlementPlan {
  const scoped = existing.filter((e) => !only || only.has(slotKey(e.serviceDate, e.mealTypeId)));
  const byBase = new Map<string, ExistingMealEntry[]>();
  for (const e of scoped) {
    const base = baseKeyOf(e.sourceKey);
    byBase.set(base, [...(byBase.get(base) ?? []), e]);
  }
  const plan: SettlementPlan = { inserts: [], reversals: [] };
  const expectedBases = new Set<string>();
  for (const x of expected) {
    expectedBases.add(x.baseKey);
    const all = byBase.get(x.baseKey) ?? [];
    const live = all.filter((e) => !e.reversed);
    if (live.length > 1) throw settlementMismatch(x.baseKey);
    if (live.length === 1) {
      if (live[0]!.amountPaise !== x.amountPaise || live[0]!.type !== x.type) throw settlementMismatch(x.baseKey);
      continue;
    }
    plan.inserts.push({ ...x, sourceKey: all.length === 0 ? x.baseKey : `${x.baseKey}#g${all.length + 1}` });
  }
  for (const [base, all] of byBase) {
    if (expectedBases.has(base)) continue;
    for (const e of all) if (!e.reversed) plan.reversals.push(e);
  }
  return plan;
}

const settlementMismatch = (key: string) =>
  new AppError(409, "SETTLEMENT_MISMATCH", "A posted meal entry no longer matches its inputs. Nothing was changed; please report this", { sourceKey: key });

// ── Database side ──────────────────────────────────────────────────────────────

type Tx = Prisma.TransactionClient;

interface RawFacts {
  subs: Array<{ id: string; startsOn: string; endsOn: string | null; meals: Array<{ mealTypeId: string; rate: string; weekdays: number }> | null }> | null;
  changes: Array<{ id: string; subscriptionId: string; itemId: string; mealTypeId: string; quantityDelta: number; effectiveFrom: string; createdAt: string; unitPrice: string; reductionCredit: string | null }> | null;
  adjustments: Array<{ id: string; kind: MonthFacts["adjustments"][number]["kind"]; date: string; mealTypeId: string; quantity: number; unitPrice: string | null; cancelled: boolean; cancellation: "ON_TIME" | "LATE_OVERRIDE" | null }> | null;
  collections: Array<{ id: string; date: string; mealTypeId: string; createdAt: string }> | null;
  served: Array<{ date: string; mealTypeId: string }> | null;
  closures: Array<{ date: string; mealTypeId: string; kind: ClosureKindFact }> | null;
  entries: Array<{ id: string; sourceKey: string; type: MealEntryType; amount: string; serviceDate: string; mealTypeId: string; reversed: boolean }> | null;
}

/**
 * Every input of one account's month — and its existing meal entries — read in ONE statement, so settlement works
 * from a single consistent snapshot (v4 C2). Dates come back as YYYY-MM-DD, money as text (exact).
 */
export async function loadMonthFacts(
  tx: Pick<Tx, "$queryRaw">,
  messId: string,
  memberId: string,
  monthStart: string,
  monthEnd: string,
): Promise<{ facts: MonthFacts; existing: ExistingMealEntry[] }> {
  const [row] = await tx.$queryRaw<{ f: RawFacts }[]>`
    WITH subs AS (
      SELECT s.id, s.mess_id, s.plan_version_id, s.starts_on, s.ends_on FROM subscriptions s
       WHERE s.mess_id = ${messId}::uuid AND s.member_id = ${memberId}::uuid
         AND subscription_dates(s.starts_on, s.ends_on) && daterange(${monthStart}::date, ${monthEnd}::date, '[]')
    )
    SELECT json_build_object(
      'subs', (SELECT json_agg(json_build_object(
                 'id', s.id, 'startsOn', to_char(s.starts_on, 'YYYY-MM-DD'), 'endsOn', to_char(s.ends_on, 'YYYY-MM-DD'),
                 'meals', (SELECT json_agg(json_build_object('mealTypeId', m.meal_type_id, 'rate', m.rate_paise::text, 'weekdays', m.weekdays))
                             FROM billing_plan_version_meals m WHERE m.mess_id = s.mess_id AND m.plan_version_id = s.plan_version_id)))
                 FROM subs s),
      'changes', (SELECT json_agg(json_build_object(
                    'id', c.id, 'subscriptionId', c.subscription_id, 'itemId', v.item_id, 'mealTypeId', c.meal_type_id,
                    'quantityDelta', c.quantity_delta, 'effectiveFrom', to_char(c.effective_from, 'YYYY-MM-DD'),
                    'createdAt', to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
                    'unitPrice', v.unit_price_paise::text, 'reductionCredit', v.reduction_credit_paise::text))
                    FROM subscription_item_changes c
                    JOIN billing_item_versions v ON v.mess_id = c.mess_id AND v.id = c.item_version_id
                   WHERE c.mess_id = ${messId}::uuid AND c.subscription_id IN (SELECT id FROM subs) AND c.effective_from <= ${monthEnd}::date),
      'adjustments', (SELECT json_agg(json_build_object(
                        'id', a.id, 'kind', a.kind, 'date', to_char(a.date, 'YYYY-MM-DD'), 'mealTypeId', a.meal_type_id,
                        'quantity', a.quantity, 'unitPrice', a.unit_price_paise::text, 'cancelled', a.cancelled_at IS NOT NULL,
                        'cancellation', x.timeliness))
                        FROM meal_adjustments a
                        LEFT JOIN meal_adjustment_cancellations x ON x.mess_id = a.mess_id AND x.adjustment_id = a.id
                       WHERE a.mess_id = ${messId}::uuid AND a.member_id = ${memberId}::uuid AND a.date BETWEEN ${monthStart}::date AND ${monthEnd}::date),
      'collections', (SELECT json_agg(json_build_object(
                        'id', c.id, 'date', to_char(c.date, 'YYYY-MM-DD'), 'mealTypeId', c.meal_type_id,
                        'createdAt', to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
                        FROM meal_collections c
                       WHERE c.mess_id = ${messId}::uuid AND c.member_id = ${memberId}::uuid AND c.date BETWEEN ${monthStart}::date AND ${monthEnd}::date
                         AND NOT EXISTS (SELECT 1 FROM meal_collection_voids v WHERE v.mess_id = c.mess_id AND v.collection_id = c.id)),
      'served', (SELECT json_agg(json_build_object('date', to_char(p.date, 'YYYY-MM-DD'), 'mealTypeId', p.meal_type_id))
                   FROM (SELECT DISTINCT ON (date, meal_type_id) date, meal_type_id, state FROM published_meals
                          WHERE mess_id = ${messId}::uuid AND date BETWEEN ${monthStart}::date AND ${monthEnd}::date
                          ORDER BY date, meal_type_id, version DESC) p
                  WHERE p.state = 'PUBLISHED'),
      'closures', (SELECT json_agg(json_build_object('date', to_char(c.date, 'YYYY-MM-DD'), 'mealTypeId', c.meal_type_id, 'kind', c.kind))
                     FROM mess_closed_meals(${messId}::uuid, ${monthStart}::date, ${monthEnd}::date) c),
      'entries', (SELECT json_agg(json_build_object(
                    'id', e.id, 'sourceKey', e.source_key, 'type', e.entry_type, 'amount', e.amount_paise::text,
                    'serviceDate', to_char(e.service_date, 'YYYY-MM-DD'), 'mealTypeId', e.meal_type_id,
                    'reversed', EXISTS (SELECT 1 FROM ledger_entries r WHERE r.mess_id = e.mess_id AND r.reverses_entry_id = e.id)))
                    FROM ledger_entries e
                   WHERE e.mess_id = ${messId}::uuid AND e.member_id = ${memberId}::uuid
                     AND e.service_date BETWEEN ${monthStart}::date AND ${monthEnd}::date
                     AND e.entry_type IN ('SKIP_CREDIT', 'CLOSURE_CREDIT', 'ADDON_CHARGE', 'REDUCTION_CREDIT'))
    ) AS f`;
  const f = row!.f;
  const facts: MonthFacts = {
    monthStart,
    monthEnd,
    subscriptions: (f.subs ?? []).map((s) => ({
      id: s.id,
      startsOn: s.startsOn,
      endsOn: s.endsOn,
      meals: (s.meals ?? []).map((m) => ({ mealTypeId: m.mealTypeId, ratePaise: BigInt(m.rate), weekdays: m.weekdays })),
    })),
    itemChanges: (f.changes ?? []).map((c) => ({
      id: c.id,
      subscriptionId: c.subscriptionId,
      itemId: c.itemId,
      mealTypeId: c.mealTypeId,
      quantityDelta: c.quantityDelta,
      effectiveFrom: c.effectiveFrom,
      createdAt: c.createdAt,
      unitPricePaise: BigInt(c.unitPrice),
      reductionCreditPaise: c.reductionCredit === null ? null : BigInt(c.reductionCredit),
    })),
    adjustments: (f.adjustments ?? []).map((a) => ({
      id: a.id,
      kind: a.kind,
      date: a.date,
      mealTypeId: a.mealTypeId,
      quantity: a.quantity,
      unitPricePaise: a.unitPrice === null ? null : BigInt(a.unitPrice),
      cancelled: a.cancelled,
      cancellation: a.cancellation,
    })),
    collections: f.collections ?? [],
    served: new Set((f.served ?? []).map((s) => slotKey(s.date, s.mealTypeId))),
    closures: new Map((f.closures ?? []).map((c) => [slotKey(c.date, c.mealTypeId), c.kind])),
  };
  const existing = (f.entries ?? []).map((e) => ({
    id: e.id,
    sourceKey: e.sourceKey,
    type: e.type,
    amountPaise: BigInt(e.amount),
    serviceDate: e.serviceDate,
    mealTypeId: e.mealTypeId,
    reversed: e.reversed,
  }));
  return { facts, existing };
}

export interface SettleResult {
  posted: number;
  reversed: number;
  chargesPaise: Paise;
  creditsPaise: Paise;
}

/**
 * settle(student, month[, slots]) into the OPEN cycle `postedCycleId`. The caller holds L1 of that cycle's month
 * (shared, or exclusive at close), L1 of the facts' month or a lock that fixes them, and the account lock (L3).
 * Idempotent: running it again posts nothing (inserts are ON CONFLICT (mess_id, source_key) DO NOTHING).
 */
export async function settleAccountMonth(
  tx: Tx,
  input: {
    messId: string;
    memberId: string;
    monthStart: string;
    monthEnd: string;
    policy: SettlementPolicy;
    postedCycleId: string;
    actorUserId: string | null;
    only?: ReadonlySet<string>;
    dryRun?: boolean;
  },
): Promise<SettleResult> {
  const { facts, existing } = await loadMonthFacts(tx, input.messId, input.memberId, input.monthStart, input.monthEnd);
  const plan = planSettlement(expectedEntries(facts, input.policy, input.only), existing, input.only);
  const result: SettleResult = { posted: plan.inserts.length, reversed: plan.reversals.length, chargesPaise: 0n, creditsPaise: 0n };
  for (const amount of [...plan.inserts.map((i) => i.amountPaise), ...plan.reversals.map((r) => -r.amountPaise)]) {
    if (amount > 0n) result.chargesPaise += amount;
    else result.creditsPaise += amount;
  }
  if (input.dryRun) return result;
  if (plan.inserts.length > 0) {
    await tx.ledgerEntry.createMany({
      data: plan.inserts.map((i) => ({
        messId: input.messId,
        memberId: input.memberId,
        entryType: i.type,
        amountPaise: i.amountPaise,
        postedOn: new Date(`${input.monthStart}T00:00:00Z`), // the trigger sets the business date
        serviceDate: new Date(`${i.serviceDate}T00:00:00Z`),
        mealTypeId: i.mealTypeId,
        sourceKey: i.sourceKey,
        postedCycleId: input.postedCycleId,
        createdBy: input.actorUserId,
      })),
      skipDuplicates: true,
    });
  }
  if (plan.reversals.length > 0) {
    await tx.ledgerEntry.createMany({
      data: plan.reversals.map((r) => ({
        messId: input.messId,
        memberId: input.memberId,
        entryType: "REVERSAL" as const,
        amountPaise: -r.amountPaise,
        postedOn: new Date(`${input.monthStart}T00:00:00Z`),
        serviceDate: new Date(`${r.serviceDate}T00:00:00Z`),
        mealTypeId: r.mealTypeId,
        sourceKey: `reversal:${r.id}`,
        reversesEntryId: r.id,
        reason: SETTLEMENT_REVERSAL_REASON,
        postedCycleId: input.postedCycleId,
        createdBy: input.actorUserId,
      })),
      skipDuplicates: true,
    });
  }
  return result;
}
