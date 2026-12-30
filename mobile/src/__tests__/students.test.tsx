import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});


const ID = "11111111-1111-4111-8111-111111111111";
const student = (over: Record<string, unknown> = {}) => ({ id: ID, name: "Ravi Kumar", phone: "+919876543210", status: "ACTIVE", whatsappConfirmed: true, whatsappConfirmedAt: "2026-12-02T10:00:00Z", enrolledAt: "2026-12-01T10:00:00Z", deactivatedAt: null, wrongNumberAt: null, replacesStudentId: null, replacedByStudentId: null, ...over });
const list = (items: unknown[], total = items.length) => ({ body: { items, total, limit: 25, offset: 0 } });
const me = { "GET /auth/me": { body: messwalaMe } };

const account = (balancePaise: number) => ({
  body: {
    account: { memberId: ID, studentName: "Ravi Kumar", memberStatus: "ACTIVE", balancePaise },
    duePaise: Math.max(0, balancePaise),
    creditPaise: Math.max(0, -balancePaise),
    entries: [],
    payments: [{ id: "p1", memberId: ID, amountPaise: 150000, method: "UPI", reference: null, receivedOn: "2026-12-05", possibleDuplicateOf: null, entryId: "e1", reversed: false, reversalEntryId: null, refundedPaise: 0, recordedBy: "u1", createdAt: "2026-12-05T10:00:00Z", refundablePaise: 0 }],
    refunds: [],
  },
});

const other = student({ id: "22222222-2222-4222-8222-222222222222", name: "Asha Rao", phone: "+919811122233", whatsappConfirmed: false });

describe("students list", () => {
  it("lists students and sends the search text and status to the server", async () => {
    const { calls } = installFakeApi({
      ...me,
      "GET /messes/m1/students": ({ url }) => (url.includes("q=asha") ? list([other]) : list([student(), other])),
    });
    await renderRouter(tree, { initialUrl: "/students" });
    await screen.findByText("Ravi Kumar");
    expect(screen.getByText("Asha Rao")).toBeTruthy();
    expect(screen.getByText("2 students")).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText("Search students"), "asha");
    await waitFor(() => expect(screen.queryByText("Ravi Kumar")).toBeNull());
    await fireEvent.press(screen.getByLabelText("Show Deactivated"));
    await waitFor(() => expect(calls.some((c) => c.key === "GET /messes/m1/students")).toBe(true));
  });

  it("shows the empty state", async () => {
    installFakeApi({ ...me, "GET /messes/m1/students": list([]) });
    await renderRouter(tree, { initialUrl: "/students" });
    await screen.findByText("No active students.");
  });

  it("shows an error and retries", async () => {
    let fail = true;
    installFakeApi({
      ...me,
      "GET /messes/m1/students": () => (fail ? { status: 500, body: { error: { code: "INTERNAL_ERROR", message: "x", requestId: "req-3" } } } : list([student()])),
    });
    await renderRouter(tree, { initialUrl: "/students" });
    await screen.findByText("Could not load students");
    expect(screen.getByText("Reference: req-3")).toBeTruthy();
    fail = false;
    await fireEvent.press(screen.getByLabelText("Try again"));
    await screen.findByText("Ravi Kumar");
  });

  it("opens a student's profile", async () => {
    installFakeApi({ ...me, "GET /messes/m1/students": list([student()]), [`GET /messes/m1/students/${ID}`]: { body: { ...student(), history: [] } }, [`GET /messes/m1/billing/accounts/${ID}`]: account(0) });
    await renderRouter(tree, { initialUrl: "/students" });
    await fireEvent.press(await screen.findByLabelText("Open Ravi Kumar"));
    await waitFor(() => expect(screen).toHavePathname(`/students/${ID}`));
  });
});

describe("student detail", () => {
  const routes = (acct: ReturnType<typeof account> | { status: number; body: unknown }, s = student()) => ({
    ...me,
    [`GET /messes/m1/students/${ID}`]: { body: { ...s, history: [{ action: "enrolled", at: "2026-12-01T10:00:00Z", by: "Owner" }, { action: "renamed", at: "2026-12-03T10:00:00Z", by: "Owner", previousName: "Ravi K", newName: "Ravi Kumar" }] } },
    [`GET /messes/m1/billing/accounts/${ID}`]: acct,
  });

  it("shows membership, WhatsApp, due balance, payments and history", async () => {
    installFakeApi(routes(account(250000)));
    await renderRouter(tree, { initialUrl: `/students/${ID}` });
    await screen.findByText("Ravi Kumar");
    expect(screen.getByText("+91 98765 43210")).toBeTruthy();
    expect(screen.getByText("Mess membership")).toBeTruthy();
    expect(screen.getByText("Confirmed")).toBeTruthy();
    await screen.findByText("₹2,500");
    expect(screen.getByText("Due")).toBeTruthy();
    expect(screen.getByText("₹1,500")).toBeTruthy();
    expect(screen.getByText("UPI · 5 Dec 2026")).toBeTruthy();
    expect(screen.getByText("“Ravi K” → “Ravi Kumar”")).toBeTruthy();
  });

  it("shows a deactivated student as such, without WhatsApp confirmation", async () => {
    installFakeApi(routes(account(-5000), student({ status: "INACTIVE", deactivatedAt: "2026-12-10T10:00:00Z", whatsappConfirmed: false, whatsappConfirmedAt: null })));
    await renderRouter(tree, { initialUrl: `/students/${ID}` });
    await screen.findByText("Not confirmed");
    expect(screen.getAllByText("Deactivated").length).toBeGreaterThan(0);
    expect(screen.getByText("Not confirmed")).toBeTruthy();
    await screen.findByText("Credit");
    expect(screen.getByText("₹50")).toBeTruthy();
  });

  it("keeps the profile when only billing fails", async () => {
    installFakeApi(routes({ status: 500, body: { error: { code: "INTERNAL_ERROR", message: "x" } } }));
    await renderRouter(tree, { initialUrl: `/students/${ID}` });
    await screen.findByText("Ravi Kumar");
    await screen.findByText("Something went wrong on the server. Please try again.");
    expect(screen.getByText("Mess membership")).toBeTruthy();
  });

  it("says so when the student is not in this mess", async () => {
    installFakeApi({ ...me, [`GET /messes/m1/students/${ID}`]: { status: 404, body: { error: { code: "NOT_FOUND", message: "Student not found" } } } });
    await renderRouter(tree, { initialUrl: `/students/${ID}` });
    await screen.findByText("Student not found");
  });
});

describe("meal service (dine-in or tiffin)", () => {
  it("offers the unclassified students as a filter and sends it to the server", async () => {
    const { calls } = installFakeApi({
      ...me,
      "GET /messes/m1/students": ({ url }) => ({ body: { items: url.includes("serviceMode=unclassified") ? [student({ serviceMode: null })] : [student(), other], total: 2, unclassified: 1, limit: 25, offset: 0 } }),
    });
    await renderRouter(tree, { initialUrl: "/students" });
    await fireEvent.press(await screen.findByLabelText("Show students with no meal service chosen"));
    await waitFor(() => expect(calls.some((c) => c.url.includes("serviceMode=unclassified"))).toBe(true));
  });

  it("shows 'not chosen yet' for a legacy student and changes nothing until the messwala chooses", async () => {
    const { calls } = installFakeApi({ ...me, [`GET /messes/m1/students/${ID}`]: { body: { ...student({ whatsappConfirmed: false, whatsappConfirmedAt: null, serviceMode: null }), history: [] } } });
    await renderRouter(tree, { initialUrl: `/students/${ID}` });
    await screen.findByText("Not chosen yet");
    expect(screen.getByText(/cannot use the Kitchen QR until you choose/)).toBeTruthy();
    expect(calls.some((c) => c.key.startsWith("PUT"))).toBe(false);
  });

  it("sets tiffin when the messwala presses it, and a WhatsApp-confirmed student cannot be set to dine-in", async () => {
    let mode: string | null = null;
    const { calls } = installFakeApi({
      ...me,
      [`GET /messes/m1/students/${ID}`]: () => ({ body: { ...student({ serviceMode: mode }), history: [] } }),
      [`PUT /messes/m1/students/${ID}/service-mode`]: ({ init }) => ((mode = JSON.parse(String(init.body)).serviceMode), { body: { ...student({ serviceMode: mode }), history: [] } }),
    });
    await renderRouter(tree, { initialUrl: `/students/${ID}` });
    await screen.findByText("Not chosen yet");
    expect(screen.getByText("Already confirmed on WhatsApp, so this student can only be tiffin.")).toBeTruthy();
    await fireEvent.press(screen.getByText("Set as dine-in"));
    expect(calls.some((c) => c.key.startsWith("PUT"))).toBe(false);
    await fireEvent.press(screen.getByText("Set as tiffin"));
    await screen.findByText("Tiffin (WhatsApp)");
    expect(JSON.parse(String(calls.find((c) => c.key.startsWith("PUT"))!.init.body))).toEqual({ serviceMode: "TIFFIN" });
  });
});
