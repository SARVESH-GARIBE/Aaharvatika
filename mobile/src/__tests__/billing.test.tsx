import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const ID = "11111111-1111-4111-8111-111111111111";
const ACC = `/messes/m1/billing/accounts/${ID}`;
const me = { "GET /auth/me": { body: messwalaMe } };
const todayPay = { "GET /messes/m1/billing/payments/today": { body: { businessDate: "2026-12-17", timeZone: "Asia/Kolkata", payments: { count: 3, amountPaise: 450000 }, refunds: { count: 0, amountPaise: 0 } } } };

const payment = (over: Record<string, unknown> = {}) => ({ id: "p1", memberId: ID, amountPaise: 150000, method: "UPI", reference: "UTR1", receivedOn: "2026-12-05", possibleDuplicateOf: null, entryId: "e-pay", reversed: false, reversalEntryId: null, refundedPaise: 0, recordedBy: "u1", createdAt: "2026-12-05T10:00:00Z", refundablePaise: 0, ...over });
const entry = (over: Record<string, unknown>) => ({ id: "e1", memberId: ID, type: "PLAN_FEE", amountPaise: 400000, postedOn: "2026-12-01", sourceKey: "k", reversesEntryId: null, reversedByEntryId: null, paymentId: null, refundId: null, reason: null, recordedBy: null, postedCycleId: null, serviceDate: null, mealTypeId: null, createdAt: "2026-12-01T00:00:00Z", ...over });
const account = (balancePaise: number, payments = [payment()]) => ({
  body: {
    account: { memberId: ID, studentName: "Ravi Kumar", memberStatus: "ACTIVE", balancePaise },
    duePaise: Math.max(0, balancePaise),
    creditPaise: Math.max(0, -balancePaise),
    entries: [entry({}), entry({ id: "e-pay", type: "PAYMENT", amountPaise: -150000, paymentId: "p1" })],
    payments,
    refunds: [],
  },
});
const accountRoutes = (balance = 250000, payments = [payment()]) => ({ ...me, ...todayPay, [`GET ${ACC}`]: account(balance, payments) });

const keyOf = (init: RequestInit) => (init.headers as Record<string, string>)["Idempotency-Key"];

describe("billing overview", () => {
  const accounts = { body: { accounts: [{ memberId: ID, studentName: "Ravi Kumar", memberStatus: "ACTIVE", balancePaise: 250000 }, { memberId: "2", studentName: "Asha Rao", memberStatus: "ACTIVE", balancePaise: -5000 }, { memberId: "3", studentName: "Mohan", memberStatus: "ACTIVE", balancePaise: 0 }], totals: { duePaise: 250000, creditPaise: 5000 } } };

  it("shows totals, today's collections and filters accounts without changing totals", async () => {
    installFakeApi({ ...me, ...todayPay, "GET /messes/m1/billing/accounts": accounts });
    await renderRouter(tree, { initialUrl: "/billing" });
    await screen.findByText("Ravi Kumar");
    expect(screen.getByLabelText("Outstanding ₹2,500")).toBeTruthy();
    expect(screen.getByLabelText("In credit ₹50")).toBeTruthy();
    expect(screen.getByLabelText("Collected today ₹4,500")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Show Credit"));
    await waitFor(() => expect(screen.queryByText("Ravi Kumar")).toBeNull());
    expect(screen.getByText("Asha Rao")).toBeTruthy();
    expect(screen.getByLabelText("Outstanding ₹2,500")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Show All"));
    await fireEvent.changeText(screen.getByLabelText("Search accounts"), "moh");
    await waitFor(() => expect(screen.queryByText("Asha Rao")).toBeNull());
    expect(screen.getByText("Mohan")).toBeTruthy();
  });

  it("shows an error with a reference and retries", async () => {
    let fail = true;
    installFakeApi({ ...me, ...todayPay, "GET /messes/m1/billing/accounts": () => (fail ? { status: 500, body: { error: { code: "INTERNAL_ERROR", message: "x", requestId: "req-5" } } } : accounts) });
    await renderRouter(tree, { initialUrl: "/billing" });
    await screen.findByText("Could not load student accounts");
    expect(screen.getByText("Reference: req-5")).toBeTruthy();
    fail = false;
    await fireEvent.press(screen.getByLabelText("Try again"));
    await screen.findByText("Ravi Kumar");
  });

  it("shows the empty state", async () => {
    installFakeApi({ ...me, ...todayPay, "GET /messes/m1/billing/accounts": { body: { accounts: [], totals: { duePaise: 0, creditPaise: 0 } } } });
    await renderRouter(tree, { initialUrl: "/billing" });
    await screen.findByText("No student accounts yet.");
  });
});

describe("student billing account", () => {
  it("shows due balance, payments with reversal status, and charge history", async () => {
    installFakeApi(accountRoutes(250000, [payment(), payment({ id: "p2", entryId: "e2", amountPaise: 50000, method: "CASH", reference: null, reversed: true })]));
    await renderRouter(tree, { initialUrl: `/billing/account/${ID}` });
    await screen.findByText("Ravi Kumar");
    expect(screen.getByText("Due")).toBeTruthy();
    expect(screen.getByText("Reversed")).toBeTruthy();
    expect(screen.getByText("UPI · 5 Dec 2026 · UTR1")).toBeTruthy();
    expect(screen.getByText("Plan fee")).toBeTruthy();
    expect(screen.getByText("+₹4,000")).toBeTruthy();
    expect(screen.getAllByLabelText(/^Reverse /).length).toBe(1); // the reversed one cannot be reversed again
  });
});

describe("record payment", () => {
  async function openForm(routes: Record<string, unknown>) {
    const api = installFakeApi({ ...accountRoutes(), ...(routes as object) } as never);
    await renderRouter(tree, { initialUrl: `/billing/account/${ID}` });
    await fireEvent.press(await screen.findByLabelText("Record payment"));
    await screen.findByLabelText("Amount (₹)");
    return api;
  }
  const fill = async (amount: string) => {
    await fireEvent.changeText(screen.getByLabelText("Amount (₹)"), amount);
  };

  it("refuses a bad amount without calling the server", async () => {
    const { calls } = await openForm({});
    await fill("abc");
    await fireEvent.press(screen.getAllByLabelText("Record payment").pop()!);
    await screen.findByText("Enter an amount in rupees, e.g. 2500 or 2500.50");
    expect(calls.some((c) => c.key.startsWith("POST"))).toBe(false);
  });

  it("checks for duplicates, records once with an Idempotency-Key, and confirms", async () => {
    const { calls } = await openForm({ [`POST ${ACC}/payments/check`]: { body: { matches: [] } }, [`POST ${ACC}/payments`]: { status: 201, body: { payment: payment({ amountPaise: 250000 }), entry: entry({}) } } });
    await fill("2500");
    await fireEvent.press(screen.getAllByLabelText("Record payment").pop()!);
    await screen.findByText("Payment of ₹2,500 recorded.");
    const posts = calls.filter((c) => c.key === `POST ${ACC}/payments`);
    expect(posts.length).toBe(1);
    expect(keyOf(posts[0]!.init)).toMatch(/^mob-/);
    expect(JSON.parse(String(posts[0]!.init.body))).toEqual({ amountPaise: 250000, method: "CASH", reference: null, receivedOn: "2026-12-17" });
    expect(calls.findIndex((c) => c.key.endsWith("/payments/check"))).toBeLessThan(calls.findIndex((c) => c.key === `POST ${ACC}/payments`));
  });

  it("a double tap records only once", async () => {
    const { calls } = await openForm({ [`POST ${ACC}/payments/check`]: { body: { matches: [] } }, [`POST ${ACC}/payments`]: { status: 201, body: { payment: payment({ amountPaise: 250000 }), entry: entry({}) } } });
    await fill("2500");
    const button = screen.getAllByLabelText("Record payment").pop()!;
    await fireEvent.press(button);
    await fireEvent.press(button);
    await screen.findByText("Payment of ₹2,500 recorded.");
    expect(calls.filter((c) => c.key === `POST ${ACC}/payments`).length).toBe(1);
    expect(calls.filter((c) => c.key.endsWith("/payments/check")).length).toBe(1);
  });

  it("warns about a possible duplicate and records only after 'Record anyway'", async () => {
    const { calls } = await openForm({ [`POST ${ACC}/payments/check`]: { body: { matches: [payment({ amountPaise: 250000 })] } }, [`POST ${ACC}/payments`]: { status: 201, body: { payment: payment({ amountPaise: 250000, possibleDuplicateOf: "p1" }), entry: entry({}) } } });
    await fill("2500");
    await fireEvent.press(screen.getAllByLabelText("Record payment").pop()!);
    await screen.findByText("This may be a duplicate");
    expect(calls.some((c) => c.key === `POST ${ACC}/payments`)).toBe(false);
    await fireEvent.press(screen.getByLabelText("Record anyway"));
    await screen.findByText("Payment of ₹2,500 recorded and flagged as a possible duplicate.");
  });

  it("reuses the same Idempotency-Key when retrying after a lost connection", async () => {
    let attempt = 0;
    const { calls } = await openForm({
      [`POST ${ACC}/payments/check`]: { body: { matches: [] } },
      [`POST ${ACC}/payments`]: () => (++attempt === 1 ? { status: 503, body: { error: { code: "INTERNAL_ERROR", message: "x" } } } : { status: 201, body: { payment: payment({ amountPaise: 250000 }), entry: entry({}) } }),
    });
    await fill("2500");
    await fireEvent.press(screen.getAllByLabelText("Record payment").pop()!);
    await screen.findByText("Something went wrong on the server. Please try again.");
    await fireEvent.press(screen.getAllByLabelText("Record payment").pop()!);
    await screen.findByText("Payment of ₹2,500 recorded.");
    const keys = calls.filter((c) => c.key === `POST ${ACC}/payments`).map((c) => keyOf(c.init));
    expect(keys.length).toBe(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it("changing the amount starts a new request (new key)", async () => {
    let attempt = 0;
    const { calls } = await openForm({
      [`POST ${ACC}/payments/check`]: { body: { matches: [] } },
      [`POST ${ACC}/payments`]: () => (++attempt === 1 ? { status: 500, body: { error: { code: "INTERNAL_ERROR", message: "x" } } } : { status: 201, body: { payment: payment({ amountPaise: 300000 }), entry: entry({}) } }),
    });
    await fill("2500");
    await fireEvent.press(screen.getAllByLabelText("Record payment").pop()!);
    await screen.findByText("Something went wrong on the server. Please try again.");
    await fill("3000");
    await fireEvent.press(screen.getAllByLabelText("Record payment").pop()!);
    await screen.findByText("Payment of ₹3,000 recorded.");
    const keys = calls.filter((c) => c.key === `POST ${ACC}/payments`).map((c) => keyOf(c.init));
    expect(keys[0]).not.toBe(keys[1]);
  });
});

describe("reverse payment", () => {
  it("needs a reason, then posts it with an Idempotency-Key", async () => {
    const { calls } = installFakeApi({ ...accountRoutes(), "POST /messes/m1/billing/ledger/e-pay/reverse": { status: 201, body: { entry: entry({ type: "REVERSAL" }) } } });
    await renderRouter(tree, { initialUrl: `/billing/account/${ID}` });
    await fireEvent.press(await screen.findByLabelText("Reverse ₹1,500 payment"));
    await fireEvent.changeText(await screen.findByLabelText("Reason"), "ab");
    await fireEvent.press(screen.getByLabelText("Reverse payment"));
    await screen.findByText("At least 3 characters");
    expect(calls.some((c) => c.key.endsWith("/reverse"))).toBe(false);
    await fireEvent.changeText(screen.getByLabelText("Reason"), "Entered twice");
    await fireEvent.press(screen.getByLabelText("Reverse payment"));
    await screen.findByText("Payment of ₹1,500 reversed.");
    const post = calls.find((c) => c.key.endsWith("/reverse"))!;
    expect(JSON.parse(String(post.init.body))).toEqual({ reason: "Entered twice" });
    expect(keyOf(post.init)).toMatch(/^mob-/);
  });
});

describe("UPI QR", () => {
  const rows33 = Array.from({ length: 33 }, (_, y) => Array.from({ length: 33 }, (_, x) => ((x * 7 + y * 3) % 5 < 2 ? "1" : "0")).join(""));
  const bill = (over: Record<string, unknown>) => ({ body: { messName: "Annapurna", studentName: "Ravi Kumar", duePaise: 250000, payment: { upiId: "ra•••@okbank", uri: "upi://pay?x", qr: { size: 33, rows: rows33 } }, ...over } });
  const open = async (r: unknown, balance = 250000) => {
    const api = installFakeApi({ ...accountRoutes(balance), [`GET ${ACC}/upi`]: r as never });
    await renderRouter(tree, { initialUrl: `/billing/account/${ID}` });
    await fireEvent.press(await screen.findByLabelText("Show UPI QR"));
    return api;
  };
  const qrCalls = (calls: { key: string }[]) => calls.filter((c) => c.key === `GET ${ACC}/upi`).length;

  it("shows the amount-prefilled QR (full 33x33 grid), the masked UPI id and says it is not payment confirmation", async () => {
    const { calls } = await open(bill({}));
    await screen.findByText("Paid to ra•••@okbank");
    expect(screen.getByLabelText("UPI QR code to pay ₹2,500")).toBeTruthy();
    expect(screen.getByText(/not marked paid by itself/)).toBeTruthy();
    expect(calls.some((c) => c.key.startsWith("POST") && c.key.includes("/payments"))).toBe(false);
  });

  it("zero balance: explains nothing is due, requests no QR and shows none", async () => {
    const { calls } = await open(bill({ duePaise: 0, payment: null }), 0);
    await screen.findByText("Ravi Kumar has nothing due.");
    expect(screen.queryByLabelText(/UPI QR code/)).toBeNull();
    expect(screen.queryByText(/not marked paid by itself/)).toBeNull();
    expect(qrCalls(calls)).toBe(0);
  });

  it("credit balance: explains the credit, requests no QR and shows none", async () => {
    const { calls } = await open(bill({ duePaise: 0, payment: null }), -12000);
    await screen.findByText("Ravi Kumar has nothing to pay: the account is ₹120 in credit.");
    expect(screen.queryByLabelText(/UPI QR code/)).toBeNull();
    expect(qrCalls(calls)).toBe(0);
  });

  it("if the balance was paid elsewhere meanwhile, the server's fresh answer wins", async () => {
    await open(bill({ duePaise: 0, payment: null }));
    await screen.findByText("Ravi Kumar has nothing due.");
    expect(screen.queryByLabelText(/UPI QR code/)).toBeNull();
  });

  it("due but no usable primary UPI id: says what to do instead of showing a blank screen", async () => {
    await open(bill({ payment: null }));
    await screen.findByText(/No usable primary UPI ID is set/);
    expect(screen.queryByLabelText(/UPI QR code/)).toBeNull();
  });

  it("server not set up for UPI (503): shows the server's reason with a retry", async () => {
    await open({ status: 503, body: { error: { code: "UPI_NOT_CONFIGURED", message: "UPI payments are not set up on this server yet", requestId: "req-u" } } });
    await screen.findByText("UPI payments are not set up on this server yet");
    expect(screen.getByText("Reference: req-u")).toBeTruthy();
    expect(screen.getByLabelText("Try again")).toBeTruthy();
  });

  it("generic failure shows an error and retries", async () => {
    let fail = true;
    await open(() => (fail ? { status: 500, body: { error: { code: "INTERNAL_ERROR", message: "x" } } } : bill({})));
    await screen.findByText("Something went wrong on the server. Please try again.");
    fail = false;
    await fireEvent.press(screen.getByLabelText("Try again"));
    await screen.findByText("Paid to ra•••@okbank");
  });
});

describe("cycles and statements", () => {
  const totals = { openingBalancePaise: 0, feesPaise: 400000, mealCreditsPaise: -10000, addonChargesPaise: 0, paymentsPaise: -150000, refundsPaise: 0, correctionsPaise: 0, closingBalancePaise: 240000, entryCount: 2 };
  const cycle = { id: "c1", month: "2026-11", periodStart: "2026-11-01", periodEnd: "2026-11-30", state: "CLOSED", policyId: "pol", openedAt: "", openedByName: "", closedAt: "", closedByName: "" };
  it("walks from the months list to a statement", async () => {
    installFakeApi({
      ...me,
      "GET /messes/m1/billing/cycles": { body: { timeZone: "Asia/Kolkata", businessDate: "2026-12-17", cycles: [cycle], nextMonthToOpen: null } },
      "GET /messes/m1/billing/summary": { body: { cycle, basis: "FROZEN", totals, accounts: [{ ...totals, memberId: ID, studentName: "Ravi Kumar", statementId: "st1" }] } },
      "GET /messes/m1/billing/statements/st1": { body: { ...totals, id: "st1", cycleId: "c1", month: "2026-11", memberId: ID, studentName: "Ravi Kumar", createdAt: "", lines: [entry({})] } },
    });
    await renderRouter(tree, { initialUrl: "/billing/cycles" });
    await fireEvent.press(await screen.findByLabelText("Open November 2026"));
    await screen.findByText("Final: taken from the closed statements.");
    await fireEvent.press(screen.getByLabelText("Open statement for Ravi Kumar"));
    await screen.findByText("Statement · November 2026");
    expect(screen.getByText("Plan fee")).toBeTruthy();
    expect(screen.getByText("Closing balance")).toBeTruthy();
  });
  it("shows the empty state for no months", async () => {
    installFakeApi({ ...me, "GET /messes/m1/billing/cycles": { body: { timeZone: "Asia/Kolkata", businessDate: "2026-12-17", cycles: [], nextMonthToOpen: null } } });
    await renderRouter(tree, { initialUrl: "/billing/cycles" });
    await screen.findByText("No billing months yet");
  });
});
