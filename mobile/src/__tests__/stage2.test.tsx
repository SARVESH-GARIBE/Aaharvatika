import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const me = { "GET /auth/me": { body: messwalaMe } };
const sent = (calls: { key: string; init: RequestInit }[], key: string) => JSON.parse(String(calls.find((c) => c.key === key)!.init.body));
const ID = "33333333-3333-4333-8333-333333333333";

describe("expenses", () => {
  const base = {
    ...me,
    "GET /messes/m1/expenses": { body: { items: [], totalPaise: 0, foreign: [], truncated: false } },
    "GET /messes/m1/expenses/summary": { body: { month: "2026-12", totalPaise: 0, count: 0, byCategory: [], foreign: [] } },
  };

  it("checks the form, then saves the amount in paise", async () => {
    const { calls } = installFakeApi({ ...base, "POST /messes/m1/expenses": { status: 201, body: { id: ID } } });
    await renderRouter(tree, { initialUrl: "/expenses" });
    await fireEvent.press(await screen.findByText("Add expense"));
    await fireEvent.press(screen.getByText("Save expense"));
    await screen.findByText("Enter the total");
    expect(calls.some((c) => c.key === "POST /messes/m1/expenses")).toBe(false);
    await fireEvent.changeText(screen.getByLabelText("Vendor"), "Market");
    await fireEvent.changeText(screen.getByLabelText("Total"), "120.50");
    await fireEvent.press(screen.getByText("Save expense"));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /messes/m1/expenses")).toBe(true));
    expect(sent(calls, "POST /messes/m1/expenses")).toMatchObject({ vendor: "Market", totalPaise: 12050, currency: "INR", receiptId: null, lines: [] });
  });
});

describe("fee reminders", () => {
  const item = { memberId: "a", studentName: "Ravi", phone: "+919876543210", month: "2026-12", totalFeePaise: 200000, paidPaise: 0, outstandingPaise: 200000, carriedOverPaise: 0, status: "UNPAID", dueDate: null, lastPaymentDate: null, canSend: true, blockedBy: null, message: "Ravi, ₹2,000 is pending.", lastReminder: null };
  const list = { messName: "Annapurna", month: "2026-12", items: [item], totals: { students: 1, outstandingPaise: 200000, overdueStudents: 0, sendable: 1 }, whatsapp: { connected: true, templateConfigured: true } };

  it("shows the exact message before sending", async () => {
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/fee-reminders": { body: list }, "POST /messes/m1/fee-reminders/send": { body: { results: [{ memberId: "a", studentName: "Ravi", outcome: "ALREADY_SENT_TODAY", reason: null, messageId: null }], totals: { queued: 0, alreadySent: 1, unsupported: 0, notDue: 0 } } } });
    await renderRouter(tree, { initialUrl: "/fees" });
    await fireEvent.press(await screen.findByText("Remind Ravi"));
    await screen.findByText("Ravi, ₹2,000 is pending.");
    expect(calls.some((c) => c.key.endsWith("/send"))).toBe(false);
    await fireEvent.press(screen.getByText("Send reminder"));
    await screen.findByText("Ravi: Already reminded today");
    expect(sent(calls, "POST /messes/m1/fee-reminders/send")).toEqual({ month: "2026-12", memberIds: ["a"] });
  });
});

describe("UPI settings", () => {
  it("refuses a malformed ID and saves a good one", async () => {
    const empty = { accounts: [], payment: null };
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/billing/upi": { body: empty }, "POST /messes/m1/billing/upi/accounts": { status: 201, body: empty } });
    await renderRouter(tree, { initialUrl: "/more/account" });
    await fireEvent.press(await screen.findByText("Add UPI ID"));
    await fireEvent.changeText(screen.getByLabelText("UPI ID"), "nonsense");
    await fireEvent.press(screen.getByText("Save UPI ID"));
    expect(calls.some((c) => c.key === "POST /messes/m1/billing/upi/accounts")).toBe(false);
    await fireEvent.changeText(screen.getByLabelText("UPI ID"), "owner@okbank");
    await fireEvent.press(screen.getByText("Save UPI ID"));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /messes/m1/billing/upi/accounts")).toBe(true));
  });
});

describe("billing setup", () => {
  const types = { "GET /messes/m1/meal-types": { body: { businessDate: "2026-12-25", items: [{ id: ID, name: "Lunch", archived: false }] } } };

  it("creates a plan with its price and meal rate in paise", async () => {
    const { calls } = installFakeApi({ ...me, ...types, "GET /messes/m1/billing/plans": { body: { plans: [] } }, "POST /messes/m1/billing/plans": { status: 201, body: {} } });
    await renderRouter(tree, { initialUrl: "/billing/plans" });
    await fireEvent.press(await screen.findByText("New plan"));
    await fireEvent.changeText(screen.getByLabelText("Plan name"), "Full month");
    await fireEvent.changeText(screen.getByLabelText("Monthly price (₹)"), "3000");
    await fireEvent.press(await screen.findByText("Include Lunch"));
    await fireEvent.changeText(screen.getByLabelText("Lunch rate per meal (₹)"), "60");
    await fireEvent.press(screen.getByText("Create plan"));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /messes/m1/billing/plans")).toBe(true));
    expect(sent(calls, "POST /messes/m1/billing/plans")).toEqual({ name: "Full month", pricePaise: 300000, meals: [{ mealTypeId: ID, ratePaise: 6000, weekdays: [1, 2, 3, 4, 5, 6, 7] }] });
  });

  it("opens a month only from a preview", async () => {
    const { calls } = installFakeApi({
      ...me,
      "GET /messes/m1/billing/cycles": { body: { cycles: [], nextMonthToOpen: "2027-01" } },
      "POST /messes/m1/billing/cycles/preview-open": { body: { fees: [], totalFeesPaise: 0, previewHash: "h1" } },
      "POST /messes/m1/billing/cycles/open": { status: 201, body: { fees: [], totalFeesPaise: 0 } },
    });
    await renderRouter(tree, { initialUrl: "/billing/cycles" });
    await fireEvent.press(await screen.findByText(/^Open /));
    await screen.findByText(/no fee will be posted/);
    expect(calls.some((c) => c.key.endsWith("/cycles/open"))).toBe(false);
    await fireEvent.press(screen.getByText("Post fees and open"));
    await waitFor(() => expect(calls.some((c) => c.key.endsWith("/cycles/open"))).toBe(true));
    expect(sent(calls, "POST /messes/m1/billing/cycles/open")).toEqual({ month: "2027-01", previewHash: "h1" });
  });

  it("shows what the mess owes Aaharvatika and sends payment to the website", async () => {
    installFakeApi({ ...me, "GET /messes/m1/platform-billing": { body: { subscriptionStatus: "PAYMENT_DUE", outstandingPaise: 5000, ratePaise: 1000, currentMonth: { periodStart: "2026-12-01", estimatedAmountPaise: 5000, billableStudents: 5 }, invoices: [], onlinePaymentsEnabled: true } } });
    await renderRouter(tree, { initialUrl: "/billing/aaharvatika-fee" });
    await screen.findByText("Pay from the Aaharvatika website.");
  });
});
