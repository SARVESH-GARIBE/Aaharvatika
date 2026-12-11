import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { IMAGES, mealImage, templateCover } from "./images";

// Tests run from the frontend workspace (npm test / vitest), where /public lives.
const publicDir = resolve(process.cwd(), "public");
const all = Object.values(IMAGES).flatMap((group) => Object.values(group));

describe("image registry", () => {
  it("every image exists in /public, is WebP, and stays small enough for operational screens", () => {
    expect(all).toHaveLength(14);
    for (const src of all) {
      expect(src, src).toMatch(/^\/images\/(food|website|empty-states)\/[a-z-]+\.webp$/);
      const file = `${publicDir}${src}`;
      expect(existsSync(file), file).toBe(true);
      expect(statSync(file).size, file).toBeLessThan(200 * 1024);
    }
  });

  it("only the default meal types have a category photo; any other gets the placeholder", () => {
    expect(mealImage("BREAKFAST")).toBe(IMAGES.food.breakfast);
    expect(mealImage("LUNCH")).toBe(IMAGES.food.lunchThali);
    expect(mealImage("DINNER")).toBe(IMAGES.food.dinnerThali);
    expect(mealImage(null)).toBeNull();
    expect(mealImage("SNACKS")).toBeNull();
  });

  it("a template's cover is a food photo, stable for the same template", () => {
    const id = "0190ffff-0000-7000-8000-000000000001";
    expect(templateCover(id)).toBe(templateCover(id));
    expect(Object.values(IMAGES.food)).toContain(templateCover(id));
    const covers = new Set(Array.from({ length: 12 }, (_, i) => templateCover(`0190ffff-0000-7000-8000-${String(i).padStart(12, "0")}`)));
    expect(covers.size).toBeGreaterThan(3); // different templates get different photos
  });
});
