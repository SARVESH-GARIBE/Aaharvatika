import type { PublishedMenusResponse } from "@aaharvatika/shared";
import { describe, expect, it } from "vitest";
import { buildDayView, buildPublishedMenusResponse, type DayInput } from "../../src/modules/menus/domain/view.js";

const window = { startsAt: new Date("2026-12-07T06:30:00Z"), endsAt: new Date("2026-12-07T09:00:00Z") };
const now = new Date("2026-12-07T05:30:12.431Z");

/** Rows as a database layer might return them: carrying far more than may leave the server. */
const leakyMeal = {
  mealTypeId: "l", mealTypeName: "Lunch", mealTypeKey: "LUNCH" as string | null, version: 3,
  createdAt: new Date("2026-12-06T14:02:51Z"), note: null as string | null,
  items: [{ id: "i1", name: "Dal", description: null as string | null, note: null as string | null, messId: "SECRET-MESS", position: 0, publishedMealId: "pm" }],
  // none of these may ever appear in a response:
  publishedBy: "user-1", contentHash: "abc", publicationId: "pub-1", source: "TEMPLATE", templateId: "t1",
  previousVersion: 2, state: "PUBLISHED", messId: "SECRET-MESS", sortOrder: 2, itemCount: 1,
};

const day = (over: Partial<DayInput> = {}): DayInput => ({
  date: "2026-12-07", closure: null, meals: [leakyMeal], windows: new Map([["l", window]]), ...over,
});

/** Every key path in an object, so the allow-list is checked by walking, not by sampling. */
function keyPaths(value: unknown, prefix = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((v) => keyPaths(v, `${prefix}[]`));
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => [`${prefix}.${k}`, ...keyPaths(v, `${prefix}.${k}`)]);
  }
  return [];
}

describe("published-menu view (allow-list)", () => {
  const response: PublishedMenusResponse = buildPublishedMenusResponse({
    mess: { id: "m1", name: "Annapurna Mess" }, now, businessDate: "2026-12-07", timeZone: "Asia/Kolkata", days: [day()],
  });

  it("contains exactly the allow-listed keys and nothing else", () => {
    const paths = new Set(keyPaths(response).map((p) => p.replace(/\[\]/g, "")));
    const expected = new Set([
      ".mess", ".mess.id", ".mess.name", ".now", ".businessDate", ".timeZone", ".days",
      ".days.date", ".days.closure", ".days.meals",
      ".days.meals.mealTypeId", ".days.meals.name", ".days.meals.key", ".days.meals.version", ".days.meals.publishedAt",
      ".days.meals.note", ".days.meals.items", ".days.meals.items.id", ".days.meals.items.name",
      ".days.meals.items.description", ".days.meals.items.note", ".days.meals.service",
      ".days.meals.service.phase", ".days.meals.service.startsAt", ".days.meals.service.endsAt", ".days.meals.service.locksAt",
    ]);
    expect([...paths].sort()).toEqual([...expected].sort());
  });

  it("never leaks publisher, hash, publication, source, template, version history or internal ids", () => {
    const json = JSON.stringify(response);
    for (const secret of ["SECRET-MESS", "user-1", "abc", "pub-1", "TEMPLATE", "t1", "previousVersion", "contentHash", "publishedBy", "position", "itemCount", "messId"]) {
      expect(json).not.toContain(secret);
    }
  });

  it("reports the service status: phase, instants and the 30-minute lock", () => {
    const meal = response.days[0]?.meals[0];
    expect(meal?.service).toEqual({
      phase: "OPEN",
      startsAt: "2026-12-07T06:30:00.000Z",
      endsAt: "2026-12-07T09:00:00.000Z",
      locksAt: "2026-12-07T06:00:00.000Z",
    });
    expect(meal?.publishedAt).toBe("2026-12-06T14:02:51.000Z");
  });

  it("derives the phase from the supplied clock reading", () => {
    const phase = (iso: string) => buildDayView(day(), new Date(iso)).meals[0]?.service.phase;
    expect(phase("2026-12-07T05:59:59.999Z")).toBe("OPEN");
    expect(phase("2026-12-07T06:00:00.000Z")).toBe("LOCKED");
    expect(phase("2026-12-07T06:30:00.000Z")).toBe("IN_SERVICE");
    expect(phase("2026-12-07T09:00:00.000Z")).toBe("ENDED");
  });

  it("serializes the server's now and business date", () => {
    expect(response.now).toBe("2026-12-07T05:30:12.431Z");
    expect(response.businessDate).toBe("2026-12-07");
    expect(response.mess).toEqual({ id: "m1", name: "Annapurna Mess" });
  });

  it("closure view keeps only kind, wholeDay, reason and meal type ids", () => {
    const closed = buildDayView(
      day({ closure: { kind: "HOLIDAY", wholeDay: true, reason: "Festival", mealTypeIds: undefined, ...({ internalNote: "x" } as object) } as never }),
      now,
    );
    expect(closed.closure).toEqual({ kind: "HOLIDAY", wholeDay: true, reason: "Festival", mealTypeIds: [] });
    expect(buildDayView(day({ closure: { kind: "EMERGENCY", wholeDay: false } }), now).closure).toEqual({ kind: "EMERGENCY", wholeDay: false, reason: null, mealTypeIds: [] });
  });

  it("a date with no published meals has an empty list, not an error", () => {
    expect(buildDayView(day({ meals: [] }), now)).toEqual({ date: "2026-12-07", closure: null, meals: [] });
  });

  it("refuses to describe a published meal that has no service window (data-integrity bug)", () => {
    expect(() => buildDayView(day({ windows: new Map() }), now)).toThrow(/no service window/);
  });
});
