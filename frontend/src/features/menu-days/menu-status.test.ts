import type { PublishedDayView } from "@aaharvatika/shared";
import { describe, expect, it } from "vitest";
import { dayState, shareText, whatsAppShareUrl } from "./menu-status";

const meal = (o: Partial<Parameters<typeof dayState>[0][number]> = {}) => ({ served: true, current: null, pendingChanges: true, ...o });
const out = { state: "PUBLISHED" as const };

describe("a day's menu state", () => {
  it("is Nothing planned, Draft, Published or Updated", () => {
    expect(dayState([])).toBe("EMPTY");
    expect(dayState([meal({ served: false })])).toBe("EMPTY");
    expect(dayState([meal(), meal()])).toBe("DRAFT");
    expect(dayState([meal({ current: out, pendingChanges: false }), meal({ current: out, pendingChanges: false })])).toBe("PUBLISHED");
    expect(dayState([meal({ current: out, pendingChanges: true }), meal({ current: out, pendingChanges: false })])).toBe("UPDATED");
  });
  it("a withdrawn menu counts as not published", () => {
    expect(dayState([meal({ current: { state: "WITHDRAWN" } })])).toBe("DRAFT");
  });
});

const day = (o: Partial<PublishedDayView> = {}): PublishedDayView => ({
  date: "2026-12-07",
  closure: null,
  meals: [
    { mealTypeId: "b", name: "Breakfast", key: "BREAKFAST", version: 1, publishedAt: "", note: null, items: [{ id: "1", name: "Poha", description: null, note: null }, { id: "2", name: "Tea", description: null, note: null }], service: { phase: "OPEN", startsAt: "2026-12-07T02:00:00.000Z", endsAt: "2026-12-07T04:00:00.000Z", locksAt: "" } },
  ],
  ...o,
});

describe("the text shared on WhatsApp", () => {
  it("lists the published dishes with the mess's local times", () => {
    expect(shareText("Annapurna Mess", day(), "2026-12-07", "Asia/Kolkata")).toBe("*Annapurna Mess*\nMenu for Today, Mon, 7 Dec, 2026\n\n*Breakfast* (07:30–09:30)\nPoha, Tea");
  });
  it("says closed for a closed day or meal, and never invents a menu", () => {
    expect(shareText("M", day({ closure: { kind: "HOLIDAY", wholeDay: true, reason: "Diwali", mealTypeIds: [] } }), "2026-12-07", "Asia/Kolkata")).toContain("The mess is closed (Diwali).");
    expect(shareText("M", day({ closure: { kind: "EMERGENCY", wholeDay: false, reason: null, mealTypeIds: ["b"] } }), "2026-12-07", "Asia/Kolkata")).toContain("— closed");
    expect(shareText("M", day({ meals: [] }), "2026-12-07", "Asia/Kolkata")).toContain("has not been published yet");
  });
  it("encodes the whole message into the wa.me link", () => {
    expect(whatsAppShareUrl("A & B\nC")).toBe("https://wa.me/?text=A%20%26%20B%0AC");
  });
});
