import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, membership, ok, signedIn } from "../../../test/fake-api";
import { account, B, billingApi, DEC, entry, page, payment, PLAN_V1, RAVI, subscription, TODAY } from "../../../test/billing-fixtures";
import { currentUrl, renderApp, openSection } from "../../../test/render";

describe("billing overview", () => {
  it("is in the navigation; shows posted totals apart from pending settlement, the current cycle, dues and recent transactions", async () => {
    const api = billingApi();
    const { user } = renderApp(`/m/0190aaaa-0000-7000-8000-00000000000a/students`);
    api.on("GET", "/messes/0190aaaa-0000-7000-8000-00000000000a/students", ok({ items: [], total: 0, limit: 20, offset: 0 }));
    const nav = await screen.findByRole("navigation", { name: "Main" });
    await openSection(user, "Finance");
    await user.click(within(nav).getByRole("link", { name: "Billing overview" }));
    await waitFor(() => expect(currentUrl()).toBe(page()));

    const totals = await screen.findByRole("region", { name: "Totals" });
    await waitFor(() => expect(totals.textContent).toContain("Outstanding (posted)₹500.00"));
    expect(totals.textContent).toContain("Credit held (posted)₹200.00");
    await waitFor(() => expect(totals.textContent).toContain("₹2,500.00")); // payments received this month, from the server's summary
    await waitFor(() => expect(totals.textContent).toMatch(/Pending settlementCharges ₹86\.00Credits −₹143\.25Not yet posted · December 2026 · 7 entries/));
    expect(api.callsTo("POST", `${B}/cycles/${DEC}/preview-close`)).toHaveLength(1);
    expect(screen.getByRole("link", { name: "December 2026" })).toBeTruthy();
    const dues = screen.getByRole("region", { name: "Students with dues" });
    expect(dues.textContent).toContain("Ravi Kumar₹500.00");
    expect(dues.textContent).not.toContain("Priya");
    expect(screen.getByRole("region", { name: "Recent transactions" }).textContent).toMatch(/Ravi Kumar.*Plan fee.*\+₹3,000\.00/);
    // Reads only: the dashboard never writes.
    expect(api.calls.filter((c) => c.method === "POST" && !c.path.endsWith("/preview-close"))).toHaveLength(0);
  });

  it("explains a mess that is not active, without calling billing", async () => {
    const api = signedIn([membership({ messStatus: "PENDING" })]);
    renderApp(page());
    expect(await screen.findByText("This mess is not active yet")).toBeTruthy();
    expect(api.calls.some((c) => c.path.includes("/billing"))).toBe(false);
  });

  it("is never shown to kitchen staff", async () => {
    const api = signedIn([membership({ role: "KITCHEN_STAFF" })]);
    api.on("GET", "/kitchen/published-menus", fail(500, "INTERNAL_ERROR"));
    renderApp(page());
    await waitFor(() => expect(currentUrl()).toBe("/kitchen/menu"));
    expect(api.calls.some((c) => c.path.includes("/billing"))).toBe(false);
  });

  it("shows a server failure with a reference and a retry", async () => {
    const api = billingApi();
    api.on("GET", `${B}/accounts`, fail(500, "INTERNAL_ERROR"));
    const { user } = renderApp(page());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load student balances");
    expect(alert.textContent).toContain("Reference: req-123");
    api.on("GET", `${B}/accounts`, ok({ accounts: [], totals: { duePaise: 0, creditPaise: 0 } }));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No student owes anything right now.")).toBeTruthy();
  });
});

describe("student accounts", () => {
  it("lists balances, searches by name and filters by status in the address", async () => {
    const api = billingApi();
    const { user } = renderApp(page("/accounts"));
    const list = await screen.findByRole("list", { name: "Student accounts" });
    expect(list.textContent).toMatch(/Ravi Kumar₹500\.00Due/);
    expect(list.textContent).toMatch(/Priya Sharma₹200\.00Credit/);
    await user.type(screen.getByLabelText("Search students"), "pri");
    expect(within(screen.getByRole("list", { name: "Student accounts" })).queryByText("Ravi Kumar")).toBeNull();
    await user.selectOptions(screen.getByLabelText("Show"), "due");
    await waitFor(() => expect(currentUrl()).toBe(`${page("/accounts")}?status=due`));
    await waitFor(() => expect(api.callsTo("GET", `${B}/accounts`).at(-1)?.query).toEqual({ status: "due" }));
  });
});

describe("one student's billing", () => {
  it("shows the posted balance, the ledger, payments and the subscription", async () => {
    billingApi();
    const { user } = renderApp(page(`/accounts/${RAVI}`));
    expect(await screen.findByRole("heading", { name: "Ravi Kumar", level: 1 })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Balance" }).textContent).toContain("₹500.00Due");
    // The details sit in tabs: the first is the subscription; each other panel appears when its tab is opened.
    expect(screen.getByRole("tab", { name: "Subscription" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("region", { name: "Subscription" }).textContent).toMatch(/Full tiffin.*v1.*Active/);
    expect(screen.queryByRole("region", { name: "Ledger" })).toBeNull();
    await user.click(screen.getByRole("tab", { name: "Ledger" }));
    const ledger = screen.getByRole("region", { name: "Ledger" });
    expect(ledger.textContent).toMatch(/Payment.*−₹2,500\.00/);
    expect(ledger.textContent).toMatch(/Plan fee.*\+₹3,000\.00/);
    // Only manual entries can be reversed by hand.
    expect(within(ledger).getAllByRole("button", { name: "Reverse" })).toHaveLength(1);
    await user.click(screen.getByRole("tab", { name: "Payments & refunds" }));
    expect(screen.getByRole("region", { name: "Payments" }).textContent).toMatch(/₹2,500\.00UPI.*Received/);
  });

  it("records a payment: a possible duplicate is a warning only, and a retried request reuses its Idempotency-Key", async () => {
    const api = billingApi();
    api.on("POST", `${B}/accounts/${RAVI}/payments/check`, ok({ matches: [payment()] }));
    let attempt = 0;
    api.on("POST", `${B}/accounts/${RAVI}/payments`, () => {
      attempt += 1;
      return attempt === 1 ? fail(503, "BILLING_BUSY") : ok({ payment: payment({ amountPaise: 250_000, possibleDuplicateOf: payment().id }), entry: entry({ type: "PAYMENT", amountPaise: -250_000 }) }, 201);
    });
    const { user } = renderApp(page(`/accounts/${RAVI}`));
    await user.click(await screen.findByRole("button", { name: "Record payment" }));
    const dialog = await screen.findByRole("dialog", { name: "Record a payment — Ravi Kumar" });
    await user.click(within(dialog).getByRole("button", { name: "Record payment" }));
    expect(within(dialog).getByText("Enter an amount in rupees, e.g. 2500 or 2500.50")).toBeTruthy();
    await user.type(within(dialog).getByLabelText("Amount (₹)"), "2500");
    await user.selectOptions(within(dialog).getByLabelText("Method"), "UPI");
    await user.click(within(dialog).getByRole("button", { name: "Record payment" }));
    // The warning, never a refusal.
    expect(await within(dialog).findByText("This may be a duplicate")).toBeTruthy();
    expect(api.callsTo("POST", `${B}/accounts/${RAVI}/payments/check`)[0]?.body).toEqual({ amountPaise: 250_000, method: "UPI", reference: null });
    expect(api.callsTo("POST", `${B}/accounts/${RAVI}/payments`)).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Record anyway" }));
    expect(await within(dialog).findByText(/Another billing change for this mess is in progress/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Record anyway" }));
    expect(await screen.findByText("Payment of ₹2,500.00 recorded and flagged as a possible duplicate.")).toBeTruthy();
    const posts = api.callsTo("POST", `${B}/accounts/${RAVI}/payments`);
    expect(posts).toHaveLength(2);
    expect(posts[0]?.body).toEqual({ amountPaise: 250_000, method: "UPI", reference: null, receivedOn: TODAY });
    expect(posts[0]?.headers["Idempotency-Key"]).toMatch(/^web-[0-9a-f-]{36}$/);
    expect(posts[1]?.headers["Idempotency-Key"]).toBe(posts[0]?.headers["Idempotency-Key"]);
  });

  it("reverses a payment only with a reason, and a manual ledger adjustment is signed by its direction", async () => {
    const api = billingApi();
    api.on("POST", /\/billing\/ledger\/.*\/reverse$/, ok({ entry: entry({ type: "REVERSAL", amountPaise: 250_000 }) }, 201));
    api.on("POST", `${B}/accounts/${RAVI}/adjustments`, ok({ entry: entry({ type: "ADJUSTMENT", amountPaise: -1_000 }) }, 201));
    const { user } = renderApp(page(`/accounts/${RAVI}`));
    await user.click(await screen.findByRole("tab", { name: "Ledger" }));
    await user.click(await screen.findByRole("button", { name: "Reverse" }));
    const dialog = await screen.findByRole("dialog", { name: "Reverse this payment?" });
    await user.click(within(dialog).getByRole("button", { name: "Reverse entry" }));
    expect(api.calls.filter((c) => c.path.endsWith("/reverse"))).toHaveLength(0);
    await user.type(within(dialog).getByLabelText("Reason (required)"), "Cheque bounced");
    await user.click(within(dialog).getByRole("button", { name: "Reverse entry" }));
    await screen.findByText("Entry reversed.");
    const reverse = api.calls.find((c) => c.path.endsWith("/reverse"));
    expect(reverse?.body).toEqual({ reason: "Cheque bounced" });
    expect(reverse?.headers["Idempotency-Key"]).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Ledger adjustment" }));
    const adj = await screen.findByRole("dialog", { name: "Ledger adjustment — Ravi Kumar" });
    await user.type(within(adj).getByLabelText("Amount (₹)"), "10");
    await user.type(within(adj).getByLabelText("Reason (required)"), "Goodwill for the 25th");
    await user.click(within(adj).getByRole("button", { name: "Record adjustment" }));
    await screen.findByText("Adjustment recorded.");
    expect(api.callsTo("POST", `${B}/accounts/${RAVI}/adjustments`)[0]?.body).toEqual({ amountPaise: -1_000, reason: "Goodwill for the 25th" });
  });

  it("refunds only against a refundable payment, showing the server's limit", async () => {
    const api = billingApi();
    api.on("GET", `${B}/accounts/${RAVI}`, ok(account({ creditPaise: 10_000, payments: [payment({ refundablePaise: 10_000 })] })));
    api.on("POST", `${B}/accounts/${RAVI}/refunds`, fail(409, "REFUND_EXCEEDS_REFUNDABLE"));
    const { user } = renderApp(page(`/accounts/${RAVI}`));
    await user.click(await screen.findByRole("button", { name: "Refund" }));
    const dialog = await screen.findByRole("dialog", { name: "Refund — Ravi Kumar" });
    expect(dialog.textContent).toContain("At most ₹100.00 can be refunded against this payment now");
    await user.type(within(dialog).getByLabelText("Amount (₹)"), "200");
    await user.type(within(dialog).getByLabelText("Reason (required)"), "Left the mess");
    await user.click(within(dialog).getByRole("button", { name: "Record refund" }));
    expect(await within(dialog).findByText("That is more than can be refunded against this payment right now.")).toBeTruthy();
    expect(api.callsTo("POST", `${B}/accounts/${RAVI}/refunds`)[0]?.body).toMatchObject({ paymentId: payment().id, amountPaise: 20_000, reason: "Left the mess", paidOn: TODAY });
  });

  it("assigns a plan to a student without one, and ends a subscription", async () => {
    const api = billingApi();
    let assigned = false;
    api.on("GET", `${B}/subscriptions`, () => ok({ businessDate: TODAY, subscriptions: assigned ? [subscription()] : [] }));
    api.on("POST", `${B}/subscriptions`, () => {
      assigned = true;
      return ok(subscription(), 201);
    });
    const { user } = renderApp(page(`/accounts/${RAVI}`));
    await user.click(await screen.findByRole("button", { name: "Assign plan" }));
    const dialog = await screen.findByRole("dialog", { name: "Assign a plan — Ravi Kumar" });
    expect(dialog.textContent).toContain("Lunch: ₹50.00 per meal · Every day");
    await user.click(within(dialog).getByRole("button", { name: "Assign plan" }));
    await screen.findByText("Plan assigned.");
    expect(api.callsTo("POST", `${B}/subscriptions`)[0]?.body).toEqual({ memberId: RAVI, planVersionId: PLAN_V1, startsOn: TODAY });

    api.on("POST", /\/subscriptions\/.*\/end$/, fail(409, "SUBSCRIPTION_END_BEFORE_COLLECTION"));
    await user.click(await screen.findByRole("button", { name: "End" }));
    const end = await screen.findByRole("dialog", { name: "End subscription — Ravi Kumar" });
    await user.click(within(end).getByRole("button", { name: "End subscription" }));
    expect(await within(end).findByText("The student collected a meal after that date, so the subscription cannot end earlier.")).toBeTruthy();
    expect(api.calls.find((c) => c.path.endsWith("/end"))?.body).toEqual({ endsOn: TODAY });
  });
});
