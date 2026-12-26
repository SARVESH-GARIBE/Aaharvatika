import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fail, MESS_A, membership, ok, signedIn } from "../../../test/fake-api";
import { renderApp } from "../../../test/render";

const URL = `/messes/${MESS_A}/platform-billing`;
const INVOICE = "0190iiii-0000-7000-8000-000000000001";
const invoice = (over: object = {}) => ({
  id: INVOICE, periodStart: "2026-11-01", periodEnd: "2026-11-30", billableStudents: 42, ratePaise: 5_000, amountPaise: 210_000,
  status: "DUE", dueOn: "2026-12-15", issuedAt: "2026-12-01T00:00:00.000Z", paidAt: null, overdue: false, ...over,
});
const summary = (over: object = {}) => ({
  ratePaise: 5_000, onlinePaymentsEnabled: true, subscriptionStatus: "PAYMENT_DUE", outstandingPaise: 210_000,
  currentMonth: { periodStart: "2026-12-01", periodEnd: "2026-12-31", billableStudents: 44, estimatedAmountPaise: 220_000 },
  invoices: [invoice()], ...over,
});
const page = (data: object, role: "MESSWALA" | "KITCHEN_STAFF" = "MESSWALA") => {
  const api = signedIn([membership({ role })]);
  api.on("GET", URL, ok(data));
  return { api, ...renderApp(`/m/${MESS_A}/billing/platform`) };
};
afterEach(() => {
  delete (window as { Razorpay?: unknown }).Razorpay;
});

describe("the Aaharvatika fee page", () => {
  it("shows what is owed, the month in progress and each invoice, as the messwala's own fee (never a student charge)", async () => {
    page(summary());
    expect(await screen.findByRole("heading", { name: "Aaharvatika fee" })).toBeTruthy();
    const status = within(await screen.findByRole("region", { name: "Fee status" }));
    expect(status.getByText("Payment due")).toBeTruthy();
    expect(status.getByText("₹2,100.00")).toBeTruthy();
    expect(status.getByText("₹2,200.00")).toBeTruthy();
    expect(status.getByText(/44 billable students × ₹50\.00/)).toBeTruthy();
    const list = within(screen.getByRole("region", { name: "Invoices" }));
    expect(list.getByText("November 2026")).toBeTruthy();
    expect(list.getByText(/42 students × ₹50\.00/)).toBeTruthy();
    expect(screen.getByText(/Your students never pay this/)).toBeTruthy();
  });

  it("pays through the payment window, sends no amount, verifies the signature, and says it is waiting for confirmation", async () => {
    const { api, user } = page(summary());
    api.on("POST", `${URL}/invoices/${INVOICE}/pay`, ok({ keyId: "rzp_test_Key", orderId: "order_1", invoiceId: INVOICE, amountPaise: 210_000, currency: "INR" }, 201));
    api.on("POST", `${URL}/verify`, ok({ status: "PROCESSING" }));
    const open = vi.fn();
    (window as unknown as { Razorpay: unknown }).Razorpay = class {
      constructor(private o: { handler: (r: object) => void }) {}
      open = () => {
        open();
        this.o.handler({ razorpay_order_id: "order_1", razorpay_payment_id: "pay_1", razorpay_signature: "a".repeat(64) });
      };
      on() {}
    };
    await user.click(await screen.findByRole("button", { name: "Pay November 2026" }));
    expect(await screen.findByText(/usually within a minute/)).toBeTruthy();
    expect(api.callsTo("POST", `${URL}/invoices/${INVOICE}/pay`)[0]?.body).toEqual({});
    expect(api.callsTo("POST", `${URL}/verify`)[0]?.body).toEqual({ razorpay_order_id: "order_1", razorpay_payment_id: "pay_1", razorpay_signature: "a".repeat(64) });
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("closing the payment window charges nothing and verifies nothing", async () => {
    const { api, user } = page(summary());
    api.on("POST", `${URL}/invoices/${INVOICE}/pay`, ok({ keyId: "rzp_test_Key", orderId: "order_1", invoiceId: INVOICE, amountPaise: 210_000, currency: "INR" }, 201));
    (window as unknown as { Razorpay: unknown }).Razorpay = class {
      constructor(private o: { modal: { ondismiss: () => void } }) {}
      open = () => this.o.modal.ondismiss();
      on() {}
    };
    await user.click(await screen.findByRole("button", { name: "Pay November 2026" }));
    expect(await screen.findByText(/was not completed/)).toBeTruthy();
    expect(api.callsTo("POST", `${URL}/verify`)).toHaveLength(0);
  });

  it("shows the server's refusal when an invoice cannot be paid", async () => {
    const { api, user } = page(summary());
    api.on("POST", `${URL}/invoices/${INVOICE}/pay`, fail(409, "PAYMENT_UNDER_REVIEW"));
    await user.click(await screen.findByRole("button", { name: "Pay November 2026" }));
    expect(await screen.findByText("Payment problem")).toBeTruthy();
  });

  it("offers no Pay button for a paid invoice, or when online payment is off, and says so", async () => {
    page(summary({ onlinePaymentsEnabled: false }));
    expect(await screen.findByText("Online payment is not available yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Pay / })).toBeNull();
  });

  it("a paid invoice has no Pay button; details show its payment attempts", async () => {
    const { api, user } = page(summary({ subscriptionStatus: "CURRENT", outstandingPaise: 0, invoices: [invoice({ status: "PAID", paidAt: "2026-12-03T10:00:00.000Z" })] }));
    api.on("GET", `${URL}/invoices/${INVOICE}`, ok({ ...invoice({ status: "PAID", paidAt: "2026-12-03T10:00:00.000Z" }), payments: [{ id: "p1", status: "SUCCEEDED", amountPaise: 210_000, method: "upi", paidAt: "2026-12-03T10:00:00.000Z", providerPaymentId: "pay_1", problem: null }] }));
    expect(await screen.findByText("Up to date")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Pay / })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Details for November 2026" }));
    const dialog = await screen.findByRole("dialog", { name: "Invoice details" });
    expect(await within(dialog).findByText("Paid")).toBeTruthy();
    expect(within(dialog).getByText(/upi/)).toBeTruthy();
  });

  it("is not for kitchen staff: they are sent to the kitchen, no request is made and no entry is offered", async () => {
    const { api } = page(summary(), "KITCHEN_STAFF");
    await waitFor(() => expect(screen.getByTestId("location").textContent).toMatch(/^\/kitchen/));
    expect(api.callsTo("GET", URL)).toHaveLength(0);
    expect(screen.queryByRole("link", { name: "Aaharvatika fee" })).toBeNull();
  });
});
