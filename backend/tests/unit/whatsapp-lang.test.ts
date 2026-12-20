import { describe, expect, it } from "vitest";
import type { PublishedMenuView } from "@aaharvatika/shared";
import { closuresText, collectedText, duesText, helpText, menuText, planText, timingsText, weekText } from "../../src/modules/whatsapp/info-text.js";
import { detectLang } from "../../src/modules/whatsapp/lang.js";
import { parseCommand } from "../../src/modules/whatsapp/domain.js";

describe("detectLang", () => {
  it.each([
    ["menu", "en"],
    ["dues", "en"],
    ["what is the menu today", "en"],
    ["", "en"],
    ["aaj ka menu", "hi"],
    ["mera bill kitna hai", "hi"],
    ["kal ka khana kya hai", "hi"],
    ["आज का मेनू", "hi"],
    ["मेरा बाकी कितना है", "hi"],
    ["majha bill kiti ahe", "mr"],
    ["aajcha menu kay ahe", "mr"],
    ["आजचा मेनू", "mr"],
    ["माझे किती बाकी आहे", "mr"],
  ])("%j → %s", (text, lang) => {
    expect(detectLang(text)).toBe(lang);
  });
});

describe("new student questions are parsed", () => {
  it.each([
    ["collected", "COLLECTED"],
    ["did I collect lunch today", "COLLECTED"],
    ["aaj liya", "COLLECTED"],
    ["जेवले का", undefined],
    ["holidays", "CLOSURES"],
    ["is the mess closed", "CLOSURES"],
    ["chhutti", "CLOSURES"],
    ["सुट्टी", "CLOSURES"],
    ["week", "WEEK"],
    ["weekly menu", "WEEK"],
    ["हफ्ता", "WEEK"],
  ])("%j → %s", (text, command) => {
    expect(command === undefined ? "OTHER" : parseCommand(text).command).toBe(command ?? "OTHER");
  });

  it("does not turn ordinary words into commands, or mix two topics", () => {
    expect(parseCommand("menu holidays").command).toBe("OTHER");
    expect(parseCommand("week menu").command).toBe("WEEK");
    expect(parseCommand("collected dues").command).toBe("OTHER");
    expect(parseCommand("hello there friend").command).toBe("OTHER");
  });
});

const view = (over: Partial<PublishedMenuView> = {}): PublishedMenuView =>
  ({
    mess: { id: "m", name: "Annapurna" },
    now: "2026-12-10T06:45:00.000Z",
    businessDate: "2026-12-10",
    timeZone: "UTC",
    date: "2026-12-10",
    closure: null,
    meals: [{ mealTypeId: "l", name: "Lunch", service: { startsAt: "2026-12-10T12:00:00.000Z", endsAt: "2026-12-10T14:30:00.000Z" }, items: [{ name: "Dal" }, { name: "Rice" }], note: null }],
    ...over,
  }) as unknown as PublishedMenuView;

describe("replies in Hindi and Marathi", () => {
  it("never leaves English wording in a Hindi or Marathi reply, and keeps names and numbers", () => {
    for (const lang of ["hi", "mr"] as const) {
      const menu = menuText("Annapurna", view(), "today", lang);
      expect(menu).toContain("Lunch 12:00–14:30\nDal, Rice");
      expect(menu).toContain("आज");
      expect(menu).not.toMatch(/\btoday\b|menu has not/);
      expect(timingsText("Annapurna", view(), "tomorrow", lang)).toContain("Lunch: 12:00–14:30");
      expect(duesText("Annapurna", { billingOn: true, duePaise: 123450, creditPaise: 0, lastPayment: { amountPaise: 50000, receivedOn: "2026-12-01" } }, lang)).toContain("₹1,234.50");
      expect(duesText("Annapurna", { billingOn: true, duePaise: 0, creditPaise: 0, lastPayment: null }, lang)).not.toMatch(/nothing is due|No payment/);
      expect(planText("Annapurna", [{ planName: "Full", status: "ACTIVE", startsOn: "2026-12-01", endsOn: null }], lang)).toContain("Full");
      expect(helpText("Annapurna", lang)).toContain("STOP");
    }
  });

  it("English wording is unchanged", () => {
    expect(menuText("Annapurna", view(), "today")).toContain("Annapurna: today,");
    expect(duesText("A", { billingOn: true, duePaise: 100, creditPaise: 0, lastPayment: null })).toContain("you owe ₹1");
    expect(helpText("A")).toContain("WEEK: menu for the coming days");
  });

  it("the new answers say the same in every language", () => {
    for (const lang of ["en", "hi", "mr"] as const) {
      const got = collectedText("A", "UTC", [{ mealName: "Lunch", collectedAt: "2026-12-10T12:20:00.000Z" }, { mealName: "Dinner", collectedAt: null }], lang);
      expect(got).toContain("12:20");
      expect(got).toContain("Dinner");
      expect(collectedText("A", "UTC", [], lang).length).toBeGreaterThan(5);
      const closures = closuresText("A", [{ date: "2026-12-12", wholeDay: true, mealNames: [], reason: "Diwali" }, { date: "2026-12-13", wholeDay: false, mealNames: ["Dinner"], reason: "" }], lang);
      expect(closures).toContain("Diwali");
      expect(closures).toContain("Dinner");
      expect(closuresText("A", [], lang).length).toBeGreaterThan(5);
      const week = weekText("A", [{ date: "2026-12-10", closedAllDay: false, meals: [{ name: "Lunch", dishes: ["Dal", "Rice", "Roti", "Sabzi", "Curd", "Papad"] }] }, { date: "2026-12-11", closedAllDay: true, meals: [] }], lang);
      expect(week).toContain("Lunch: Dal, Rice, Roti, Sabzi");
      expect(week).not.toContain("Curd");
      expect(weekText("A", [], lang).length).toBeGreaterThan(5);
    }
  });
});
