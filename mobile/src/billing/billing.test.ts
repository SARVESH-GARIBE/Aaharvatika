import { parseRupees } from "../lib/money";
import { newIdempotencyKey } from "./idempotency";
import { runsOf } from "./QrMatrix";
import { matchesFilter } from "./BillingOverviewScreen";
import { balanceKind, currentCycle, formatMonth } from "./view";
import type { AccountSummary, BillingCycleView } from "@aaharvatika/shared";

describe("parseRupees", () => {
  it.each([
    ["2500", 250000],
    ["1,500", 150000],
    ["₹45.5", 4550],
    ["0.05", 5],
  ])("%s → %i", (i, out) => expect(parseRupees(i)).toBe(out));
  it.each(["", "0", "0.00", "-5", "abc", "1.234", "12345678901"])("rejects %j", (i) => expect(parseRupees(i)).toBeNull());
});

describe("idempotency key", () => {
  it("fits the server's rule and is unique", () => {
    const a = newIdempotencyKey();
    expect(a).toMatch(/^[A-Za-z0-9_.:-]{8,128}$/);
    expect(newIdempotencyKey()).not.toBe(a);
  });
});

describe("QR runs", () => {
  it("groups consecutive dark modules", () => {
    expect(runsOf("0110111")).toEqual([{ start: 1, length: 2 }, { start: 4, length: 3 }]);
    expect(runsOf("0000")).toEqual([]);
    expect(runsOf("1111")).toEqual([{ start: 0, length: 4 }]);
  });
});

describe("billing view helpers", () => {
  const acct = (name: string, balancePaise: number) => ({ memberId: name, studentName: name, memberStatus: "ACTIVE", balancePaise }) as AccountSummary;
  it("filters by balance kind and name", () => {
    expect(matchesFilter(acct("Ravi", 100), "due", "")).toBe(true);
    expect(matchesFilter(acct("Ravi", -100), "due", "")).toBe(false);
    expect(matchesFilter(acct("Ravi", 0), "settled", "rav")).toBe(true);
    expect(matchesFilter(acct("Ravi", 0), "all", "xyz")).toBe(false);
  });
  it("balance kind follows the ledger sign", () => expect([balanceKind(5), balanceKind(-5), balanceKind(0)]).toEqual(["due", "credit", "settled"]));
  it("month label", () => expect(formatMonth("2026-12")).toBe("December 2026"));
  it("current cycle is the open one covering the date, else the oldest open", () => {
    const c = (id: string, state: "OPEN" | "CLOSED", s: string, e: string) => ({ id, state, periodStart: s, periodEnd: e }) as BillingCycleView;
    const cycles = [c("a", "CLOSED", "2026-11-01", "2026-11-30"), c("b", "OPEN", "2026-12-01", "2026-12-31"), c("c", "OPEN", "2027-01-01", "2027-01-31")];
    expect(currentCycle(cycles, "2026-12-17")?.id).toBe("b");
    expect(currentCycle(cycles, "2026-10-01")?.id).toBe("b");
    expect(currentCycle([cycles[0]!], "2026-12-17")).toBeNull();
  });
});
