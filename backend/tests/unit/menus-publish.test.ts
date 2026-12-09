import { describe, expect, it } from "vitest";
import { contentHash } from "../../src/modules/menus/domain/canonical.js";
import { dayMealKey, type StoredOverride, type StoredVersion } from "../../src/modules/menus/domain/days.js";
import { planRange, type PlanInput } from "../../src/modules/menus/domain/publish.js";
import type { MealContent, MealTypeRef, ServiceWindow, TemplateMealRow } from "../../src/modules/menus/domain/types.js";
import type { ClosureInput } from "../../src/modules/menus/domain/view.js";

/**
 * planRange is preview AND publish: one pure function from stored state and one clock reading to every
 * (date, meal)'s status and a digest. These tests pin each status, the version arithmetic, the warnings
 * and that the digest moves whenever anything publishing depends on moves (and only then).
 */

const c = (...names: string[]): MealContent => ({ note: null, items: names.map((name) => ({ name, description: null, note: null })) });
const at = (iso: string) => new Date(iso);
const ms = (d: Date, delta: number) => new Date(d.getTime() + delta);

const BREAKFAST: MealTypeRef = { id: "00000000-0000-7000-8000-00000000000b", name: "Breakfast", key: "BREAKFAST", sortOrder: 0 };
const LUNCH: MealTypeRef = { id: "00000000-0000-7000-8000-00000000000a", name: "Lunch", key: "LUNCH", sortOrder: 1 };
const ARCHIVED = "00000000-0000-7000-8000-0000000000ff";

// 2026-12-10 is a Thursday (ISO weekday 4); 2026-12-11 a Friday (5).
const D1 = "2026-12-10";
const D2 = "2026-12-11";
const window = (date: string, start: string, end: string): ServiceWindow => ({ startsAt: at(`${date}T${start}:00.000Z`), endsAt: at(`${date}T${end}:00.000Z`) });
const LUNCH_D1 = window(D1, "12:00", "14:30");
const LOCK_D1 = at(`${D1}T11:30:00.000Z`);
const NOW = at("2026-12-09T08:00:00.000Z");

const windowsFor = (dates: string[], types: MealTypeRef[] = [BREAKFAST, LUNCH]) =>
  new Map(
    dates.flatMap((d) =>
      types.map((t) => [dayMealKey(d, t.id), t === BREAKFAST ? window(d, "07:00", "09:00") : window(d, "12:00", "14:30")] as const),
    ),
  );

const TEMPLATE: TemplateMealRow[] = [
  { weekday: 4, mealTypeId: LUNCH.id, content: c("Dal", "Rice") },
  { weekday: 4, mealTypeId: BREAKFAST.id, content: c("Poha") },
  { weekday: 5, mealTypeId: LUNCH.id, content: c("Rajma", "Rice") },
];

const published = (version: number, content: MealContent): StoredVersion => ({
  version,
  state: "PUBLISHED",
  contentHash: contentHash(content),
  publishedAt: at("2026-12-01T00:00:00.000Z"),
});
const withdrawnVersion = (version: number): StoredVersion => ({ version, state: "WITHDRAWN", contentHash: contentHash(c()), publishedAt: at("2026-12-02T00:00:00.000Z") });

function input(over: Partial<PlanInput> = {}): PlanInput {
  return {
    dates: [D1],
    now: NOW,
    mealTypes: [LUNCH, BREAKFAST],
    template: TEMPLATE,
    overrides: [],
    windows: windowsFor([D1, D2]),
    versions: new Map(),
    currentContent: new Map(),
    closures: new Map(),
    closedDays: "skip",
    ...over,
  };
}

const meal = (plan: ReturnType<typeof planRange>, date: string, id: string) => {
  const found = plan.days.find((d) => d.date === date)?.meals.find((m) => m.type.id === id);
  if (!found) throw new Error(`no ${date} ${id}`);
  return found;
};
const override = (date: string, mealTypeId: string, value: StoredOverride["value"]): StoredOverride => ({ date, mealTypeId, value, updatedAt: NOW });

describe("planRange: statuses", () => {
  it("NEW for a never-published meal, version 1, ordered by sort order, with its source and content", () => {
    const plan = planRange(input());
    expect(plan.days[0]?.meals.map((m) => m.type.name)).toEqual(["Breakfast", "Lunch"]);
    expect(meal(plan, D1, LUNCH.id)).toMatchObject({
      status: "NEW",
      source: "TEMPLATE",
      nextVersion: 1,
      current: null,
      phase: "OPEN",
      content: c("Dal", "Rice"),
      contentHash: contentHash(c("Dal", "Rice")),
      changes: ["ITEMS_CHANGED"],
      warnings: [],
    });
    expect(plan.totals).toEqual({ new: 2, changed: 0, unchanged: 0, empty: 0, closed: 0, locked: 0, noWindow: 0 });
  });

  it("UNCHANGED when the resolved content hashes like the published version; nothing to create", () => {
    const key = dayMealKey(D1, LUNCH.id);
    const plan = planRange(input({ versions: new Map([[key, published(2, c("Dal", "Rice"))]]), currentContent: new Map([[key, c("Dal", "Rice")]]) }));
    expect(meal(plan, D1, LUNCH.id)).toMatchObject({ status: "UNCHANGED", nextVersion: null, changes: [] });
  });

  it("CHANGED creates current + 1 and says what changed", () => {
    const key = dayMealKey(D1, LUNCH.id);
    const before: MealContent = { note: "old note", items: c("Dal", "Rice").items };
    const plan = planRange(
      input({
        versions: new Map([[key, published(3, before)]]),
        currentContent: new Map([[key, before]]),
      }),
    );
    expect(meal(plan, D1, LUNCH.id)).toMatchObject({ status: "CHANGED", nextVersion: 4, changes: ["NOTE_CHANGED"] });
  });

  it("a WITHDRAWN current version counts as nothing published: NEW again, at the next version number", () => {
    const key = dayMealKey(D1, LUNCH.id);
    const plan = planRange(input({ versions: new Map([[key, withdrawnVersion(2)]]) }));
    expect(meal(plan, D1, LUNCH.id)).toMatchObject({ status: "NEW", nextVersion: 3, changes: ["ITEMS_CHANGED"] });
  });

  it("an override wins over the template; NOT_SERVED and a template with no cell are EMPTY", () => {
    const plan = planRange(
      input({
        dates: [D1, D2],
        overrides: [override(D1, LUNCH.id, { kind: "CONTENT", content: c("Khichdi") }), override(D1, BREAKFAST.id, { kind: "NOT_SERVED" })],
      }),
    );
    expect(meal(plan, D1, LUNCH.id)).toMatchObject({ status: "NEW", source: "OVERRIDE", content: c("Khichdi") });
    expect(meal(plan, D1, BREAKFAST.id)).toMatchObject({ status: "EMPTY", source: null, content: null, nextVersion: null });
    expect(meal(plan, D2, BREAKFAST.id)).toMatchObject({ status: "EMPTY" });
  });

  it("template null publishes overrides only", () => {
    const plan = planRange(input({ template: null, overrides: [override(D1, LUNCH.id, { kind: "CONTENT", content: c("Khichdi") })] }));
    expect(meal(plan, D1, LUNCH.id).status).toBe("NEW");
    expect(meal(plan, D1, BREAKFAST.id).status).toBe("EMPTY");
  });

  it("NO_WINDOW for a meal type with no window on that date; nothing else in the range is blocked", () => {
    const windows = windowsFor([D1]);
    windows.delete(dayMealKey(D1, BREAKFAST.id));
    const plan = planRange(input({ windows }));
    expect(meal(plan, D1, BREAKFAST.id)).toMatchObject({ status: "NO_WINDOW", phase: null, window: null, nextVersion: null });
    expect(meal(plan, D1, LUNCH.id).status).toBe("NEW");
    expect(plan.totals.noWindow).toBe(1);
  });
});

describe("planRange: the 30-minute lock", () => {
  const plan = (now: Date, versions = new Map<string, StoredVersion>()) => planRange(input({ now, versions }));

  it("is OPEN (publishable) until 1 ms before the lock instant", () => {
    expect(meal(plan(ms(LOCK_D1, -1)), D1, LUNCH.id)).toMatchObject({ status: "NEW", phase: "OPEN" });
  });
  it("is LOCKED exactly at the lock instant and after, through service and after it ends", () => {
    for (const t of [LOCK_D1, ms(LOCK_D1, 1), LUNCH_D1.startsAt, ms(LUNCH_D1.endsAt, -1), LUNCH_D1.endsAt, ms(LUNCH_D1.endsAt, 86_400_000)]) {
      expect(meal(plan(t), D1, LUNCH.id), t.toISOString()).toMatchObject({ status: "LOCKED", nextVersion: null });
    }
  });
  it("LOCKED reports whether something is published and whether the plan would differ", () => {
    const key = dayMealKey(D1, LUNCH.id);
    expect(meal(plan(LOCK_D1), D1, LUNCH.id)).toMatchObject({ published: false, wouldDiffer: true });
    expect(meal(plan(LOCK_D1, new Map([[key, published(1, c("Dal", "Rice"))]])), D1, LUNCH.id)).toMatchObject({ published: true, wouldDiffer: false });
    expect(meal(plan(LOCK_D1, new Map([[key, published(1, c("Old"))]])), D1, LUNCH.id)).toMatchObject({ published: true, wouldDiffer: true });
  });
  it("LOCKED takes precedence over a closure", () => {
    const p = planRange(input({ now: LOCK_D1, closures: new Map([[D1, { kind: "HOLIDAY", wholeDay: true }]]) }));
    expect(meal(p, D1, LUNCH.id).status).toBe("LOCKED");
  });
});

describe("planRange: closures", () => {
  const wholeDay: ClosureInput = { kind: "HOLIDAY", wholeDay: true, reason: "Festival" };

  it("a whole-day closure skips its meals as CLOSED by default", () => {
    const p = planRange(input({ dates: [D1, D2], closures: new Map([[D1, wholeDay]]) }));
    expect(p.days[0]?.closure).toEqual(wholeDay);
    expect(p.days[0]?.meals.map((m) => m.status)).toEqual(["CLOSED", "CLOSED"]);
    expect(meal(p, D2, LUNCH.id).status).toBe("NEW");
    expect(p.totals).toMatchObject({ closed: 2, new: 1, empty: 1 });
  });
  it("since Batch B, include no longer publishes closed meals: a closed meal is never published", () => {
    const p = planRange(input({ closures: new Map([[D1, wholeDay]]), closedDays: "include" }));
    expect(meal(p, D1, LUNCH.id)).toMatchObject({ status: "CLOSED", nextVersion: null });
  });
  it("a meal-level closure skips (CLOSED, with MEAL_CLOSED) exactly the meals it names; the others publish", () => {
    const p = planRange(input({ closures: new Map([[D1, { kind: "EMERGENCY", wholeDay: false, mealTypeIds: [LUNCH.id] }]]) }));
    expect(meal(p, D1, LUNCH.id)).toMatchObject({ status: "CLOSED", warnings: ["MEAL_CLOSED"] });
    expect(meal(p, D1, BREAKFAST.id)).toMatchObject({ status: "NEW", warnings: [] });
  });
  it("a meal-level closure naming no meal types covers every meal of the day", () => {
    const p = planRange(input({ closures: new Map([[D1, { kind: "EMERGENCY", wholeDay: false }]]) }));
    expect(p.days[0]?.meals.every((m) => m.warnings.includes("MEAL_CLOSED"))).toBe(true);
  });
});

describe("planRange: archived meal types", () => {
  it("their template cells and overrides are ignored and reported per day, never planned", () => {
    const p = planRange(
      input({
        template: [...TEMPLATE, { weekday: 4, mealTypeId: ARCHIVED, content: c("Snack") }],
        overrides: [override(D1, ARCHIVED, { kind: "CONTENT", content: c("Samosa") })],
      }),
    );
    expect(p.days[0]?.meals.map((m) => m.type.id)).not.toContain(ARCHIVED);
    expect(p.days[0]?.ignored).toEqual(
      expect.arrayContaining([
        { mealTypeId: ARCHIVED, source: "TEMPLATE" },
        { mealTypeId: ARCHIVED, source: "OVERRIDE" },
      ]),
    );
  });
});

describe("planRange: the digest", () => {
  const digest = (over: Partial<PlanInput> = {}) => planRange(input(over)).digest;

  it("is a 64-hex SHA-256 and deterministic", () => {
    expect(digest()).toMatch(/^[0-9a-f]{64}$/);
    expect(digest()).toBe(digest());
  });
  it("does not depend on the clock while every phase stays the same", () => {
    expect(digest({ now: ms(NOW, 3_600_000) })).toBe(digest());
  });
  it("changes when a meal reaches its lock instant", () => {
    expect(digest({ now: LOCK_D1 })).not.toBe(digest({ now: ms(LOCK_D1, -1) }));
  });
  it("changes with content, with an override, with the current version, with the window and with a closure", () => {
    const base = digest();
    expect(digest({ template: [{ weekday: 4, mealTypeId: LUNCH.id, content: c("Dal", "Jeera Rice") }, ...TEMPLATE.slice(1)] })).not.toBe(base);
    expect(digest({ overrides: [override(D1, LUNCH.id, { kind: "NOT_SERVED" })] })).not.toBe(base);
    expect(digest({ versions: new Map([[dayMealKey(D1, LUNCH.id), withdrawnVersion(1)]]) })).not.toBe(base);
    const moved = windowsFor([D1]);
    moved.set(dayMealKey(D1, LUNCH.id), window(D1, "12:30", "14:30"));
    expect(digest({ windows: moved })).not.toBe(base);
    const closures = new Map([[D1, { kind: "HOLIDAY" as const, wholeDay: true }]]);
    expect(digest({ closures })).not.toBe(base); // a closure changes what is published
    expect(digest({ closures, closedDays: "include" })).toBe(digest({ closures, closedDays: "skip" })); // the policy no longer does
  });
  it("ignores text differences that canonicalize away (whitespace)", () => {
    const spaced: TemplateMealRow[] = [{ weekday: 4, mealTypeId: LUNCH.id, content: c("  Dal ", "Rice") }, ...TEMPLATE.slice(1)];
    expect(digest({ template: spaced })).toBe(digest());
  });
});
