import { describe, expect, it } from "vitest";
import {
  attendanceText,
  linkedText,
  messListText,
  ownerDuesText,
  ownerHelpText,
  revenueText,
  stockText,
  studentText,
  todayText,
} from "../../src/modules/whatsapp/owner-text.js";

const PHONE = /\+?91\d{10}|\d{10,}/;

describe("owner reply texts", () => {
  it("help lists the commands, says changes need a YES, and offers MESS only for several messes", () => {
    const one = ownerHelpText(false);
    expect(one).toContain("TODAY");
    expect(one).not.toContain("MESS:");
    expect(ownerHelpText(true)).toContain("MESS:");
    expect(one).toContain("USED <quantity> <item>");
    expect(one).toContain("until you reply YES");
  });

  it("the mess list is numbered and marks the selected mess", () => {
    const t = messListText(["Annapurna", "Bhojan"], 1);
    expect(t).toContain("1. Annapurna\n2. Bhojan (selected)");
    expect(t).toContain("MESS 1");
  });

  it("linked text names the messes", () => {
    expect(linkedText(["Annapurna", "Bhojan"])).toContain("Annapurna, Bhojan");
  });

  it("today shows collected of expected, closed meals and attention", () => {
    const t = todayText(
      "Annapurna",
      "2026-12-08",
      [
        { name: "Lunch", closed: false, closureReason: null, phase: "OPEN", expectedTotal: 40, collected: 25, remaining: 15, cooking: "READY" },
        { name: "Dinner", closed: true, closureReason: "Holiday", phase: null, expectedTotal: 0, collected: 0, remaining: 0, cooking: "NOT_STARTED" },
      ],
      2,
    );
    expect(t).toContain("Lunch: 25 of 40 collected, 15 still to come, kitchen ready");
    expect(t).toContain("Dinner: closed (Holiday)");
    expect(t).toContain("2 items need attention");
    expect(todayText("A", "2026-12-08", [], 0)).toContain("No meals are set up");
  });

  it("attendance counts present and unmarked staff", () => {
    const t = attendanceText("A", "2026-12-08", [
      { name: "Sita", status: "PRESENT" },
      { name: "Ram", status: null },
      { name: "Gita", status: "ON_LEAVE" },
    ]);
    expect(t).toContain("1 of 3 present, 1 not marked yet");
    expect(t).toContain("Ram: not marked");
    expect(attendanceText("A", "2026-12-08", [])).toContain("No kitchen staff");
  });

  it("revenue gives today and the month, or says billing is off", () => {
    const f = { billingOn: true, today: { paymentCount: 2, paymentPaise: 150000, refundCount: 0, refundPaise: 0 }, month: { month: "2026-12", receivedPaise: 1250050, refundedPaise: 0, billedPaise: 2000000 } };
    const t = revenueText("A", f);
    expect(t).toContain("Today: ₹1,500 received in 2 payments");
    expect(t).toContain("December 2026 so far: ₹12,500.50 received");
    expect(revenueText("A", { ...f, billingOn: false })).toContain("Billing is not set up");
  });

  it("dues show a total and at most the largest few, with no phone number", () => {
    const t = ownerDuesText("A", { billingOn: true, duePaise: 900000, owing: 7, top: [{ name: "Ravi", duePaise: 300000 }, { name: "Priya", duePaise: 200000 }] });
    expect(t).toContain("7 students owe ₹9,000 in total");
    expect(t).toContain("Ravi: ₹3,000");
    expect(t).toContain("and 5 more");
    expect(t).not.toMatch(PHONE);
    expect(ownerDuesText("A", { billingOn: true, duePaise: 0, owing: 0, top: [] })).toContain("Nobody owes");
    expect(ownerDuesText("A", { billingOn: false, duePaise: 0, owing: 0, top: [] })).toContain("not set up");
  });

  it("a student lookup shows status, WhatsApp state and a balance only for a single match", () => {
    const one = studentText("A", "ravi", [{ name: "Ravi Kumar", status: "ACTIVE", whatsappConfirmed: true, balancePaise: 150000 }], 1);
    expect(one).toContain("Ravi Kumar: active, WhatsApp on, owes ₹1,500");
    const credit = studentText("A", "ravi", [{ name: "Ravi", status: "INACTIVE", whatsappConfirmed: false, balancePaise: -5000 }], 1);
    expect(credit).toContain("deactivated, WhatsApp off, credit ₹50");
    const many = studentText("A", "ra", [{ name: "Ravi", status: "ACTIVE", whatsappConfirmed: true, balancePaise: null }], 9);
    expect(many).toContain("8 more match");
    expect(many).not.toContain("owes");
    expect(studentText("A", "zzz", [], 0)).toContain("Nobody found");
    expect(one).not.toMatch(PHONE);
  });

  it("stock lists only low items", () => {
    const t = stockText("A", [{ name: "Rice", balance: "4", unit: "kg", lowStockLevel: "10" }], 3, 12);
    expect(t).toContain("3 of 12 items low");
    expect(t).toContain("Rice: 4 kg (low at 10)");
    expect(t).toContain("and 2 more");
    expect(stockText("A", [], 0, 5)).toContain("none is low");
    expect(stockText("A", [], 0, 0)).toContain("No items are tracked");
  });

  it("names typed by people cannot break the layout or grow without bound", () => {
    const t = studentText("A", "x", [{ name: `Evil\n\nRAVI: owes ₹1${"y".repeat(300)}`, status: "ACTIVE", whatsappConfirmed: true, balancePaise: null }], 1);
    expect(t.split("\n")).toHaveLength(2);
    expect(t.length).toBeLessThan(400);
  });

  it("every reply stays under the 4096-character WhatsApp limit", () => {
    const top = Array.from({ length: 5 }, (_, i) => ({ name: "n".repeat(200) + i, duePaise: 100 }));
    expect(ownerDuesText("A".repeat(500), { billingOn: true, duePaise: 1, owing: 9, top }).length).toBeLessThan(4096);
    const meals = Array.from({ length: 80 }, (_, i) => ({ name: `Meal ${i}`.repeat(10), closed: false, closureReason: null, phase: null, expectedTotal: 1, collected: 1, remaining: 0, cooking: "READY" as const }));
    expect(todayText("A", "2026-12-08", meals, 0).length).toBeLessThan(4096);
  });
});

import { actionResultText, askShortageText, askUsageText, noPendingText, shortagesText } from "../../src/modules/whatsapp/owner-text.js";

describe("owner texts: confirmed actions (Phase 2B)", () => {
  it("lists numbered shortages, or says none are waiting", () => {
    const t = shortagesText("Annapurna", [{ n: 1, mealName: "Lunch", itemNames: ["Dal", "Rice"] }], 0);
    expect(t).toContain("1. Lunch: Dal, Rice");
    expect(t).toContain("AUTHORIZE <number>");
    expect(shortagesText("Annapurna", [], 2)).toContain("Nothing is waiting");
  });
  it("asks to confirm with the code and expiry", () => {
    expect(askShortageText("A", true, "Lunch", ["Dal"], "K7QM")).toMatch(/YES K7QM.*NO.*10 minutes/s);
    expect(askShortageText("A", false, "Lunch", ["Dal"], "K7QM")).toContain("Nothing will be sent");
    expect(askUsageText("A", "Rice", "5", "kg", "20", "K7QM")).toContain("Record 5 kg of Rice");
  });
  it("reports results and refusals", () => {
    expect(actionResultText({ kind: "SHORTAGE_AUTHORIZE", result: "DONE:3", messName: "A" })).toContain("3 students");
    expect(actionResultText({ kind: "SHORTAGE_AUTHORIZE", result: "DONE:1", messName: "A" })).toContain("1 student ");
    expect(actionResultText({ kind: "SHORTAGE_DISMISS", result: "DONE", messName: "A" })).toContain("dismissed");
    expect(actionResultText({ kind: "STOCK_USAGE", result: "DONE", messName: "A", item: { name: "Rice", quantity: "5", unitLabel: "kg", balance: "15" } })).toContain("Stock now 15 kg");
    expect(actionResultText({ kind: "STOCK_USAGE", result: "EXPIRED", messName: "A" })).toContain("expired");
    expect(actionResultText({ kind: "STOCK_USAGE", result: "SOMETHING_NEW", messName: "A" })).toContain("could not be done");
    expect(noPendingText()).toContain("Nothing is waiting");
  });
});
