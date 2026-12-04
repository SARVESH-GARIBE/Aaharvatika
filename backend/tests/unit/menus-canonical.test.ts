import { describe, expect, it } from "vitest";
import { canonicalizeContent, contentHash } from "../../src/modules/menus/domain/canonical.js";
import type { MealContent } from "../../src/modules/menus/domain/types.js";

const meal = (over: Partial<MealContent> = {}): MealContent => ({
  note: null,
  items: [{ name: "Dal", description: null, note: null }, { name: "Rice", description: "Basmati", note: null }],
  ...over,
});

describe("contentHash", () => {
  it("is a stable 64-character SHA-256", () => {
    expect(contentHash(meal())).toMatch(/^[0-9a-f]{64}$/);
    expect(contentHash(meal())).toBe(contentHash(meal()));
  });
  it("changes when an item, its description, its note, the order or the meal note changes", () => {
    const base = contentHash(meal());
    expect(contentHash(meal({ items: [{ name: "Dal", description: null, note: null }] }))).not.toBe(base);
    expect(contentHash(meal({ items: [{ name: "Dal", description: "Yellow", note: null }, { name: "Rice", description: "Basmati", note: null }] }))).not.toBe(base);
    expect(contentHash(meal({ items: [{ name: "Dal", description: null, note: "Spicy" }, { name: "Rice", description: "Basmati", note: null }] }))).not.toBe(base);
    expect(contentHash(meal({ items: [...meal().items].reverse() }))).not.toBe(base);
    expect(contentHash(meal({ note: "Festival" }))).not.toBe(base);
  });
  it("ignores whitespace, empty optionals and Unicode form", () => {
    const messy: MealContent = {
      note: "  ",
      items: [{ name: "  Dal ", description: "", note: "   " }, { name: "Rice", description: " Basmati ", note: null }],
    };
    expect(contentHash(messy)).toBe(contentHash(meal()));
    const composed = meal({ items: [{ name: "Café", description: null, note: null }] });
    const combining = meal({ items: [{ name: "Café", description: null, note: null }] });
    expect(contentHash(composed)).toBe(contentHash(combining));
  });
  it("does not confuse a field boundary: ('ab','') differs from ('a','b')", () => {
    const a = meal({ items: [{ name: "a", description: "b", note: null }] });
    const b = meal({ items: [{ name: "ab", description: null, note: null }] });
    expect(contentHash(a)).not.toBe(contentHash(b));
  });
  it("is independent of provenance and meal type names (they are not part of the content)", () => {
    // The function accepts only content; extra properties on a wider object cannot influence it.
    const wider = { ...meal(), source: "OVERRIDE", name: "Lunch" } as MealContent;
    expect(contentHash(wider)).toBe(contentHash(meal()));
  });
});

describe("canonicalizeContent", () => {
  it("is idempotent", () => {
    const once = canonicalizeContent({ note: " x  y ", items: [{ name: " A  B ", description: " ", note: null }] });
    expect(canonicalizeContent(once)).toEqual(once);
    expect(once).toEqual({ note: "x y", items: [{ name: "A B", description: null, note: null }] });
  });
});
