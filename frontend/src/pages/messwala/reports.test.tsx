import type { MonthlyReportResponse, StatementTotals } from "@aaharvatika/shared";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { membership, MESS_A, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const URL = `/messes/${MESS_A}/reports/monthly`;
const totals = (o: Partial<StatementTotals> = {}): StatementTotals => ({
  openingBalancePaise: 0,
  feesPaise: 600_000,
  mealCreditsPaise: -10_000,
  addonChargesPaise: 0,
  paymentsPaise: -250_000,
  refundsPaise: 0,
  correctionsPaise: 0,
  closingBalancePaise: 340_000,
  entryCount: 4,
  ...o,
});
const report = (o: Partial<MonthlyReportResponse> = {}): MonthlyReportResponse => ({
  mess: { name: "Annapurna" },
  month: "2026-12",
  timeZone: "Asia/Kolkata",
  businessDate: "2026-12-02",
  period: { from: "2026-12-01", to: "2026-12-31", state: "IN_PROGRESS", throughDate: "2026-12-02" },
  meals: {
    mealTypes: [{ id: "L", name: "Lunch" }, { id: "D", name: "Dinner" }],
    days: [
      { date: "2026-12-01", counts: { L: 40, D: 35 }, total: 75 },
      { date: "2026-12-02", counts: { L: 38, D: 0 }, total: 38 },
    ],
    totals: { L: 78, D: 35 },
    total: 113,
    voided: 2,
  },
  billing: {
    cycleState: "OPEN",
    basis: "LIVE",
    totals: totals(),
    duePaise: 350_000,
    creditPaise: 10_000,
    studentsOwing: 1,
    accounts: [
      { memberId: "m1", studentName: "Priya", statementId: null, ...totals({ feesPaise: 300_000, paymentsPaise: -310_000, mealCreditsPaise: 0, closingBalancePaise: -10_000 }) },
      { memberId: "m2", studentName: "Ravi", statementId: null, ...totals({ feesPaise: 300_000, paymentsPaise: 60_000, mealCreditsPaise: -10_000, closingBalancePaise: 350_000 }) },
    ],
  },
  ...o,
});

describe("monthly report", () => {
  it("opens on the mess's month, shows meals and provisional money, links the CSV, and switches months", async () => {
    const api = signedIn();
    api.on("GET", URL, (call) =>
      ok(
        call.query["month"] === "2026-11"
          ? report({ month: "2026-11", period: { from: "2026-11-01", to: "2026-11-30", state: "PAST", throughDate: "2026-11-30" }, meals: { mealTypes: [], days: [], totals: {}, total: 0, voided: 0 }, billing: null })
          : report(),
      ),
    );
    renderApp(`/m/${MESS_A}/reports`);
    const table = await screen.findByRole("table", { name: "Meals served by day" });
    expect(api.callsTo("GET", URL)[0]?.query).toEqual({}); // the server picks the mess's current month
    expect((screen.getByLabelText("Month") as HTMLInputElement).value).toBe("2026-12");
    expect(within(table).getByText("113")).toBeTruthy();
    expect(document.body.textContent).toContain("in progress: figures up to");
    expect(screen.getByText(/Provisional: the billing month is still open/)).toBeTruthy();
    expect(document.body.textContent).toMatch(/Payments received₹\s?2,500\.00/);
    expect(document.body.textContent).toMatch(/Outstanding dues₹\s?3,500\.00/);
    const accounts = screen.getByRole("table", { name: "Student accounts" });
    expect(within(accounts).getByRole("link", { name: "Ravi" }).getAttribute("href")).toBe(`/m/${MESS_A}/billing/accounts/m2`);
    expect(screen.getByRole("link", { name: "Download CSV" }).getAttribute("href")).toBe(`/api/v1${URL}.csv?month=2026-12`);

    fireEvent.change(screen.getByLabelText("Month"), { target: { value: "2026-11" } });
    expect(await screen.findByText(/This month has no billing month/)).toBeTruthy();
    expect(screen.getByText("No days to show yet.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Download CSV" }).getAttribute("href")).toBe(`/api/v1${URL}.csv?month=2026-11`);
  });

  it("is not available to kitchen staff", async () => {
    const api = signedIn([membership({ role: "KITCHEN_STAFF" })]);
    renderApp(`/m/${MESS_A}/reports`);
    await waitFor(() => expect(document.body.textContent).toMatch(/cannot see reports|Kitchen/));
    expect(api.callsTo("GET", URL)).toHaveLength(0);
  });
});
