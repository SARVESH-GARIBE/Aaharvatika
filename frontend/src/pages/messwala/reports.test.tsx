import type { MonthlyReportResponse, StatementTotals } from "@aaharvatika/shared";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { formatPaise } from "../../features/billing/money";
import { describe, expect, it } from "vitest";
import { membership, MESS_A, ok, signedIn } from "../../test/fake-api";
import { currentUrl, renderApp } from "../../test/render";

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
  it("opens on the mess's month with only the total bill and total collection, links the CSV, and switches months", async () => {
    const api = signedIn();
    api.on("GET", URL, (call) =>
      ok(
        call.query["month"] === "2026-11"
          ? report({ month: "2026-11", period: { from: "2026-11-01", to: "2026-11-30", state: "PAST", throughDate: "2026-11-30" }, meals: { mealTypes: [], days: [], totals: {}, total: 0, voided: 0 }, billing: null })
          : report(),
      ),
    );
    renderApp(`/m/${MESS_A}/reports`);
    const bill = (await screen.findByText("Total bill", { selector: "p" })).parentElement!;
    expect(api.callsTo("GET", URL)[0]?.query).toEqual({}); // the server picks the mess's current month
    expect((screen.getByLabelText("Month") as HTMLInputElement).value).toBe("2026-12");
    const t = report().billing!.totals;
    expect(bill.textContent).toContain(formatPaise(t.feesPaise + t.addonChargesPaise + t.mealCreditsPaise + t.correctionsPaise));
    expect(screen.getByText("Total collection", { selector: "p" }).parentElement!.textContent).toMatch(/₹\s?2,500\.00/);
    expect(screen.getByText(/Provisional/)).toBeTruthy();
    // Each student's month, largest closing balance first.
    const rows = within(screen.getByRole("table", { name: "Student accounts this month" })).getAllByRole("row").slice(1);
    expect(rows.map((row) => row.textContent)).toEqual(["Ravi₹0.00₹2,900.00−₹600.00₹3,500.00Owes", "Priya₹0.00₹3,000.00₹3,100.00−₹100.00In credit"]);
    expect(screen.getByLabelText("1 Dec: 75 meals (Lunch 40, Dinner 35)")).toBeTruthy();
    expect(screen.getByLabelText("3 Dec: not counted yet")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "113 meals served" })).getByText("78")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Download CSV" }).getAttribute("href")).toBe(`/api/v1${URL}.csv?month=2026-12`);

    fireEvent.change(screen.getByLabelText("Month"), { target: { value: "2026-11" } });
    expect(await screen.findByText("No billing for November 2026")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Download CSV" }).getAttribute("href")).toBe(`/api/v1${URL}.csv?month=2026-11`);
    expect(currentUrl()).toBe(`/m/${MESS_A}/reports?month=2026-11`); // kept in the address: refresh and back show the same month

    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/reports?month=2026-12`));
    expect(await screen.findByText("Total bill", { selector: "p" })).toBeTruthy();
  });

  it("is not available to kitchen staff", async () => {
    const api = signedIn([membership({ role: "KITCHEN_STAFF" })]);
    renderApp(`/m/${MESS_A}/reports`);
    await waitFor(() => expect(document.body.textContent).toMatch(/cannot see reports|Collect meals/));
    expect(api.callsTo("GET", URL)).toHaveLength(0);
  });
});
