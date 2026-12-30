import type { PublishedMenuView } from "@aaharvatika/shared";
import { describe, expect, it } from "vitest";
import { parseCommand } from "../../src/modules/whatsapp/domain.js";
import { duesText, helpText, menuText, planText, rupees, timingsText } from "../../src/modules/whatsapp/info-text.js";

const LUNCH = "11111111-1111-4111-8111-111111111111";
const DINNER = "22222222-2222-4222-8222-222222222222";

const meal = (id: string, name: string, items: string[], startsAt: string, endsAt: string, note: string | null = null) => ({
  mealTypeId: id,
  name,
  key: null,
  version: 1,
  publishedAt: "2026-12-01T00:00:00.000Z",
  note,
  items: items.map((n, i) => ({ id: `i${i}`, name: n, description: null, note: null })),
  service: { phase: "OPEN" as const, startsAt, endsAt, locksAt: startsAt },
});

const view = (over: Partial<PublishedMenuView> = {}): PublishedMenuView => ({
  mess: { id: "m", name: "Annapurna Mess" },
  now: "2026-12-18T04:00:00.000Z",
  businessDate: "2026-12-18",
  timeZone: "Asia/Kolkata",
  date: "2026-12-18",
  closure: null,
  meals: [meal(LUNCH, "Lunch", ["Dal", "Rice"], "2026-12-18T06:30:00.000Z", "2026-12-18T08:30:00.000Z"), meal(DINNER, "Dinner", ["Roti", "Sabzi"], "2026-12-18T13:30:00.000Z", "2026-12-18T16:00:00.000Z")],
  ...over,
});

describe("rupees", () => {
  it("formats whole rupees and paise with Indian grouping", () => {
    expect(rupees(0)).toBe("₹0");
    expect(rupees(250_000)).toBe("₹2,500");
    expect(rupees(12_345_600)).toBe("₹1,23,456");
    expect(rupees(150_050)).toBe("₹1,500.50");
  });
});

describe("menuText", () => {
  it("lists each meal with its times in the mess's zone and its dishes", () => {
    const text = menuText("Annapurna Mess", view(), "today");
    expect(text).toContain("Annapurna Mess: today, Fri, 18 Dec");
    expect(text).toContain("Lunch 12:00–14:00\nDal, Rice");
    expect(text).toContain("Dinner 19:00–21:30\nRoti, Sabzi");
  });

  it("says so when nothing is published, and when the mess is closed", () => {
    expect(menuText("Annapurna Mess", view({ meals: [] }), "tomorrow")).toContain("The menu has not been published yet.");
    const closed = view({ closure: { kind: "HOLIDAY", wholeDay: true, reason: "Diwali", mealTypeIds: [] } });
    expect(menuText("Annapurna Mess", closed, "today")).toContain("The mess is closed: Diwali.");
  });

  it("marks only the closed meals on a partial closure", () => {
    const partial = view({ closure: { kind: "HOLIDAY", wholeDay: false, reason: null, mealTypeIds: [DINNER] } });
    const text = menuText("Annapurna Mess", partial, "today");
    expect(text).toContain("Lunch 12:00–14:00\n");
    expect(text).not.toContain("Lunch 12:00–14:00 (closed)");
    expect(text).toContain("Dinner 19:00–21:30 (closed)");
  });

  it("stays below WhatsApp's length limit however long the menu is", () => {
    const many = view({ meals: [meal(LUNCH, "Lunch", Array.from({ length: 400 }, (_, i) => `Dish number ${i}`), "2026-12-18T06:30:00.000Z", "2026-12-18T08:30:00.000Z")] });
    expect(menuText("Annapurna Mess", many, "today").length).toBeLessThanOrEqual(3500);
  });
});

describe("timingsText", () => {
  it("lists the meal times only", () => {
    const text = timingsText("Annapurna Mess", view(), "today");
    expect(text).toContain("Lunch: 12:00–14:00");
    expect(text).toContain("Dinner: 19:00–21:30");
    expect(text).not.toContain("Dal");
  });
  it("explains an unpublished day", () => {
    expect(timingsText("Annapurna Mess", view({ meals: [] }), "tomorrow")).toContain("once the day's menu is published");
  });
});

describe("duesText", () => {
  const base = { billingOn: true, duePaise: 0, creditPaise: 0, lastPayment: null };
  it("shows what is owed, a credit, or nothing, and the last payment", () => {
    expect(duesText("A", { ...base, duePaise: 200_000, lastPayment: { amountPaise: 100_000, receivedOn: "2026-12-05" } })).toBe(
      "A: you owe ₹2,000.\nLast payment: ₹1,000 on Sat, 5 Dec.\nTo pay or to ask about an amount, please contact the mess.",
    );
    expect(duesText("A", { ...base, creditPaise: 30_000 })).toContain("you have ₹300 credit. Nothing is due.");
    expect(duesText("A", base)).toContain("nothing is due.");
    expect(duesText("A", base)).toContain("No payment has been recorded yet.");
  });
  it("says payments are not set up when billing is off", () => {
    expect(duesText("A", { ...base, billingOn: false })).toBe("A: payments are not set up here yet. Please ask at the mess.");
  });
});

describe("planText", () => {
  it("shows plan names and dates only", () => {
    const text = planText("A", [
      { planName: "Full tiffin", status: "ACTIVE", startsOn: "2026-12-01", endsOn: null },
      { planName: "Lunch only", status: "UPCOMING", startsOn: "2027-01-01", endsOn: "2027-03-31" },
    ]);
    expect(text).toContain("Full tiffin: active since Tue, 1 Dec");
    expect(text).toContain("Lunch only: starts Fri, 1 Jan, until Wed, 31 Mar");
    expect(text).not.toMatch(/₹/);
  });
  it("says so when there is no plan", () => {
    expect(planText("A", [])).toBe("A: you have no meal plan right now. Please ask at the mess.");
  });
});

describe("helpText", () => {
  it("names the mess and every command", () => {
    const text = helpText("Annapurna Mess");
    for (const word of ["MENU", "TIMINGS", "DUES", "PLAN", "STOP", "Annapurna Mess"]) expect(text).toContain(word);
    // Meal passes are retired: the help no longer offers one.
    expect(text).not.toMatch(/\bPASS\b/);
  });

  it("teaches SKIP and CUSTOMIZE with one example each, in every language, and the examples really are commands", () => {
    for (const lang of ["en", "hi", "mr"] as const) {
      const text = helpText("Annapurna Mess", lang);
      expect(text, lang).toContain("SKIP LUNCH");
      expect(text, lang).toContain("CUSTOMIZE LUNCH no onion");
      expect(text, lang).toContain("STOP");
    }
    expect(parseCommand("SKIP LUNCH")).toMatchObject({ command: "SKIP", args: "LUNCH" });
    expect(parseCommand("SKIP DINNER TOMORROW")).toMatchObject({ command: "SKIP" });
    expect(parseCommand("CUSTOMIZE LUNCH no onion")).toMatchObject({ command: "CUSTOMIZE", args: "LUNCH no onion" });
  });
});
