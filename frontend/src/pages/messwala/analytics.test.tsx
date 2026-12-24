import type { AnalyticsBucket, AnalyticsResponse, AnalyticsTotals } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { membership, MESS_A, ok, signedIn } from "../../test/fake-api";
import { currentUrl, renderApp } from "../../test/render";

const API = `/messes/${MESS_A}/analytics`;
const totals = (o: Partial<AnalyticsTotals> = {}): AnalyticsTotals => ({
  billedPaise: 0, chargesPaise: 0, creditsPaise: 0, adjustmentsPaise: 0, receivedPaise: 0, paymentCount: 0, refundedPaise: 0, netCashPaise: 0, mealsServed: 0, mealsVoided: 0, newStudents: 0, ...o,
});
const bucket = (date: string, o: Partial<AnalyticsBucket> = {}): AnalyticsBucket => ({ key: date, from: date, to: date, hasData: true, servedByMeal: {}, onPlanAtEnd: 0, cycleState: null, ...totals(), ...o });
const response = (o: Partial<AnalyticsResponse> = {}): AnalyticsResponse => ({
  mess: { name: "Annapurna Mess" },
  timeZone: "Asia/Kolkata",
  businessDate: "2026-12-10",
  range: { from: "2026-12-08", to: "2026-12-10", days: 3, granularity: "day" },
  previous: { from: "2026-12-05", to: "2026-12-07", available: true, partial: false },
  historySince: "2026-12-01",
  totals: totals({ billedPaise: 600_000, chargesPaise: 650_000, creditsPaise: -50_000, receivedPaise: 250_000, paymentCount: 2, refundedPaise: 10_000, netCashPaise: 240_000, mealsServed: 30, mealsVoided: 1, newStudents: 2 }),
  previousTotals: totals({ billedPaise: 0, receivedPaise: 200_000, mealsServed: 24, newStudents: 2 }),
  growth: { billed: null, received: 25, mealsServed: 25, newStudents: 0 },
  buckets: [
    bucket("2026-12-08", { mealsServed: 10, servedByMeal: { L: 6, D: 4 }, receivedPaise: 100_000, paymentCount: 1, netCashPaise: 100_000, onPlanAtEnd: 12 }),
    bucket("2026-12-09", { billedPaise: 600_000, chargesPaise: 650_000, creditsPaise: -50_000, mealsServed: 12 }),
    bucket("2026-12-10", { receivedPaise: 150_000, paymentCount: 1, mealsServed: 8, newStudents: 2 }),
  ],
  mealTypes: [
    { id: "L", name: "Lunch", archived: false, served: 18, previousServed: 12, growthPct: 50, creditsPaise: -50_000, addonPaise: 0 },
    { id: "D", name: "Dinner", archived: false, served: 12, previousServed: 0, growthPct: null, creditsPaise: 0, addonPaise: 2_000 },
  ],
  students: { active: 14, onPlanNow: 12 },
  accounts: { duePaise: 450_000, creditPaise: 5_000, owing: 2, inCredit: 1, settled: 11, total: 14, topOwing: [{ memberId: "m1", studentName: "Ravi Kumar", memberStatus: "ACTIVE", balancePaise: 300_000 }, { memberId: "m2", studentName: "Priya Sharma", memberStatus: "ACTIVE", balancePaise: 150_000 }] },
  ...o,
});

describe("business analytics", () => {
  it("shows billed and received apart, growth vs the previous period, meals, students and dues; CSV of the same period", async () => {
    const api = signedIn();
    api.on("GET", API, ok(response()));
    renderApp(`/m/${MESS_A}/analytics`);
    const billed = (await screen.findByText("Billed (net)", { selector: "p" })).parentElement!;
    expect(billed.textContent).toContain("₹6,000.00");
    expect(billed.textContent).toContain("No comparable figure before"); // previous billed was zero: no fake percentage
    const received = screen.getByText("Received (cash)", { selector: "p" }).parentElement!;
    expect(received.textContent).toMatch(/\+25%₹2,500\.00vs ₹2,000\.00 before/);
    expect(screen.getByText("Outstanding dues", { selector: "p" }).parentElement!.textContent).toMatch(/₹4,500\.00.*2 students owe/);
    expect(screen.getByText("Active students", { selector: "p" }).parentElement!.textContent).toMatch(/14.*12 on a meal plan today/);

    const csv = screen.getByRole("link", { name: "Download CSV" });
    expect(csv.getAttribute("href")).toBe(`/api/v1${API}.csv?from=2026-12-08&to=2026-12-10&granularity=day`);

    const meals = screen.getByRole("list", { name: "Meal performance" }).textContent;
    expect(meals).toContain("Lunch");
    expect(screen.getByLabelText("60% of meals served")).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "Largest dues" })).getByRole("link", { name: "Ravi Kumar" }).getAttribute("href")).toBe(`/m/${MESS_A}/billing/accounts/m1`);
  });

  it("drills into a column: the day's money and meals, with a link to that day's collections", async () => {
    const api = signedIn();
    api.on("GET", API, ok(response()));
    const { user } = renderApp(`/m/${MESS_A}/analytics`);
    const column = await screen.findByRole("button", { name: /^Tue, 8 Dec, 2026: Billed \(net\) ₹0\.00, Received \(cash\) ₹1,000\.00/ });
    await user.click(column);
    expect(column.getAttribute("aria-pressed")).toBe("true");
    const detail = screen.getByLabelText("Breakdown for Tue, 8 Dec, 2026");
    expect(detail.textContent).toContain("Received (1 payment)₹1,000.00");
    expect(detail.textContent).toContain("Lunch served6");
    expect(detail.textContent).toContain("On a meal plan at the end12");
    await user.click(within(detail).getByRole("link", { name: "Collections that day" }));
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/collections?date=2026-12-08`));
  });

  it("changes the period with the 7 Days / 1 Month / 12 Months presets; the address keeps it", async () => {
    const api = signedIn();
    api.on("GET", API, (call) => ok(response({ range: { from: call.query.from ?? "2026-12-08", to: call.query.to ?? "2026-12-10", days: 3, granularity: (call.query.granularity as "day") ?? "day" } })));
    const { user } = renderApp(`/m/${MESS_A}/analytics`);
    const period = await screen.findByRole("group", { name: "Period" });
    expect(within(period).getAllByRole("button").map((b) => b.textContent)).toEqual(["7 days", "1 month", "12 months", "Custom"]);
    await user.click(within(period).getByRole("button", { name: "1 month" }));
    await waitFor(() => expect(api.callsTo("GET", API).some((c) => c.query.from === "2026-11-11" && c.query.to === "2026-12-10")).toBe(true));
    expect(currentUrl()).toBe(`/m/${MESS_A}/analytics?from=2026-11-11&to=2026-12-10`);
    await user.click(within(screen.getByRole("group", { name: "Period" })).getByRole("button", { name: "12 months" }));
    await waitFor(() => expect(api.callsTo("GET", API).some((c) => c.query.from === "2025-12-11" && c.query.granularity === "month")).toBe(true));
  });

  it("is honest about missing history: no-data columns, no comparison", async () => {
    const api = signedIn();
    api.on(
      "GET",
      API,
      ok(response({ historySince: "2026-12-09", previous: { from: "2026-12-05", to: "2026-12-07", available: false, partial: false }, previousTotals: null, growth: { billed: null, received: null, mealsServed: null, newStudents: null }, buckets: [bucket("2026-12-08", { hasData: false }), bucket("2026-12-09"), bucket("2026-12-10")] })),
    );
    renderApp(`/m/${MESS_A}/analytics`);
    await screen.findByText("Billed (net)", { selector: "p" });
    const none = screen.getAllByRole("button", { name: /Tue, 8 Dec, 2026: no data/ });
    expect(none.every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.getAllByText("No earlier period").length).toBeGreaterThan(0);
  });

  it("kitchen staff cannot open analytics and nothing is requested", async () => {
    const api = signedIn([membership({ role: "KITCHEN_STAFF" })]);
    renderApp(`/m/${MESS_A}/analytics`);
    await waitFor(() => expect(api.callsTo("GET", "/auth/me").length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(api.callsTo("GET", API)).toHaveLength(0);
  });
  it("applies a custom date range: the address, the request and the CSV all follow it, with no granularity forced", async () => {
    const api = signedIn();
    api.on("GET", API, (call) => ok(response({ range: { from: call.query.from ?? "2026-12-08", to: call.query.to ?? "2026-12-10", days: 3, granularity: "day" } })));
    const { user } = renderApp(`/m/${MESS_A}/analytics`);
    await screen.findByText("Billed (net)", { selector: "p" });
    // A 3-day range is not one of the presets, so Custom is on and its form is open.
    expect(within(screen.getByRole("group", { name: "Period" })).getByRole("button", { name: "Custom" }).getAttribute("aria-pressed")).toBe("true");
    const form = screen.getByRole("form", { name: "Custom date range" });
    await user.clear(within(form).getByLabelText("From"));
    await user.type(within(form).getByLabelText("From"), "2026-12-01");
    await user.click(within(form).getByRole("button", { name: "Apply range" }));
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/analytics?from=2026-12-01&to=2026-12-10`));
    await waitFor(() => expect(api.callsTo("GET", API).at(-1)?.query).toMatchObject({ from: "2026-12-01", to: "2026-12-10" }));
    expect(api.callsTo("GET", API).at(-1)?.query).not.toHaveProperty("granularity");
    await waitFor(() => expect(screen.getByRole("link", { name: "Download CSV" }).getAttribute("href")).toContain("from=2026-12-01"));
  });
});
