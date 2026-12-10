import type { MealVersionResponse } from "@aaharvatika/shared";
import { describe, expect, it } from "vitest";
import { versionDetail } from "../../test/publishing-fixtures";
import { diffSummary, diffVersions, parseCompare } from "./version-diff";

let n = 0;
const item = (name: string, description: string | null = null, note: string | null = null) => ({ id: `i${++n}`, name, description, note });
const v = (version: number, items: MealVersionResponse["items"], o: Partial<MealVersionResponse> = {}) => versionDetail({ version, items, itemCount: items.length, ...o });

describe("comparing two published versions", () => {
  it("orders older and newer by number whatever the order asked, and finds added, removed and changed items", () => {
    const older = v(1, [item("Dal", "Yellow"), item("Rice"), item("Papad")], { note: "With pickle" });
    const newer = v(3, [item("Dal", "Black"), item("Jeera Rice"), item("Rice"), item("Curd", null, "Cold")], { note: "With pickle" });
    const d = diffVersions(newer, older);
    expect([d.older.version, d.newer.version]).toEqual([1, 3]);
    expect(d.items.map((c) => [c.kind, c.kind === "added" || c.kind === "removed" ? c.item.name : c.newer.name])).toEqual([
      ["modified", "Dal"],
      ["added", "Jeera Rice"],
      ["same", "Rice"],
      ["added", "Curd"],
      ["removed", "Papad"], // a removed item stays before the next kept one; trailing ones come last
    ]);
    expect(d.items[0]).toMatchObject({ kind: "modified", fields: ["description"] });
    expect(d).toMatchObject({ added: 2, removed: 1, modified: 1, reordered: false, noteChanged: false, identical: false });
    expect(diffSummary(d)).toBe("2 added, 1 removed, 1 changed");
  });

  it("matches names ignoring case and spacing (reporting the spelling), pairs repeated names in order, and sees reordering", () => {
    const d = diffVersions(v(1, [item("Roti"), item("Dal"), item("Roti", null, "Extra")]), v(2, [item("dal "), item("Roti"), item("Roti")]));
    expect(d.items.map((c) => c.kind)).toEqual(["modified", "same", "modified"]);
    expect(d.items[0]).toMatchObject({ fields: ["name"] });
    expect(d.items[2]).toMatchObject({ fields: ["note"] });
    expect(d.reordered).toBe(true);
    expect(diffSummary(d)).toBe("2 changed, order changed");
  });

  it("identical menus are said to be identical, even when the source or the meal's name differs; a note change is not identical", () => {
    const same = diffVersions(v(1, [item("Dal"), item("Rice")]), v(2, [item("Dal"), item("Rice")], { source: "OVERRIDE", mealTypeName: "Afternoon meal" }));
    expect(same).toMatchObject({ identical: true, sourceChanged: true, nameChanged: true });
    expect(diffSummary(same)).toBe("No differences in the menu");
    const note = diffVersions(v(1, [item("Dal")], { note: null }), v(2, [item("Dal")], { note: "Spicy" }));
    expect(note).toMatchObject({ identical: false, noteChanged: true });
    expect(diffSummary(note)).toBe("note changed");
  });

  it("does not change the versions it compares", () => {
    const a = v(1, [item("Dal")]);
    const b = v(2, [item("Rice")]);
    const before = JSON.stringify([a, b]);
    diffVersions(a, b);
    expect(JSON.stringify([a, b])).toBe(before);
  });

  it("reads ?compare= as a positive version number only", () => {
    expect(parseCompare("2")).toBe(2);
    for (const bad of [null, "", "0", "-1", "1.5", "abc", "12345678"]) expect(parseCompare(bad)).toBeNull();
  });
});
