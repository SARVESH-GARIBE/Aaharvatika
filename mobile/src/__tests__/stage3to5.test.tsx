import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";
import { qrRows } from "../students/JoiningScreen";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const me = { "GET /auth/me": { body: messwalaMe } };
const sent = (calls: { key: string; init: RequestInit }[], key: string) => JSON.parse(String(calls.find((c) => c.key === key)!.init.body));
const called = (calls: { key: string }[], key: string) => calls.some((c) => c.key === key);
const emptyStudents = { body: { items: [], total: 0, limit: 25, offset: 0 } };

describe("students", () => {
  it("adds a student after checking the number", async () => {
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/students": emptyStudents, "POST /messes/m1/students": { status: 201, body: { id: "s9" } } });
    await renderRouter(tree, { initialUrl: "/students" });
    await fireEvent.press(await screen.findByText("Add student"));
    await fireEvent.changeText(screen.getByLabelText("Name"), "Ravi");
    await fireEvent.changeText(screen.getByLabelText("Mobile number"), "12");
    await fireEvent.press(screen.getAllByText("Add student").at(-1)!);
    expect(called(calls, "POST /messes/m1/students")).toBe(false);
    await fireEvent.changeText(screen.getByLabelText("Mobile number"), "9876543210");
    await fireEvent.press(screen.getAllByText("Add student").at(-1)!);
    await waitFor(() => expect(called(calls, "POST /messes/m1/students")).toBe(true));
    expect(sent(calls, "POST /messes/m1/students")).toMatchObject({ name: "Ravi" });
  });

  it("shows the joining link and approves a request", async () => {
    const request = { id: "r1", name: "Asha", phone: "+919876543210", verifiedAt: "2026-12-01T00:00:00Z", expiresAt: "2026-12-08T00:00:00Z" };
    const { calls } = installFakeApi({
      ...me,
      "GET /messes/m1/join-requests": { body: { items: [request], unverified: 0 } },
      "GET /messes/m1/join-link": { body: { enabled: true, token: "tok", expiresAt: null, whatsappNumber: "+911111111111" } },
      "POST /messes/m1/join-requests/r1/approve": { body: { studentId: "s1", welcome: "QUEUED" } },
    });
    await renderRouter(tree, { initialUrl: "/students/joining" });
    await screen.findByLabelText("QR code to join Annapurna");
    await fireEvent.press(await screen.findByText("Approve Asha"));
    await screen.findByText("Student added. The welcome message is on its way.");
    expect(called(calls, "POST /messes/m1/join-requests/r1/approve")).toBe(true);
  });

  it("builds a square QR matrix", () => {
    const rows = qrRows("http://t.local/join/abc");
    expect(rows.length).toBeGreaterThanOrEqual(21);
    expect(rows.every((r) => r.length === rows.length && /^[01]+$/.test(r))).toBe(true);
  });
});

describe("staff", () => {
  it("disables a staff member only after confirming", async () => {
    const member = { id: "k1", name: "Cook", email: "c@x.dev", phone: null, role: "KITCHEN_STAFF", createdAt: "2026-12-01T00:00:00Z", deactivatedAt: null };
    const { calls } = installFakeApi({ ...me, "GET /messes/m1/members": { body: [member] }, "GET /messes/m1/staff-invitations": { body: { items: [] } }, "POST /messes/m1/members/k1/deactivate": { body: member } });
    await renderRouter(tree, { initialUrl: "/staff" });
    await fireEvent.press(await screen.findByText("Disable Cook"));
    expect(called(calls, "POST /messes/m1/members/k1/deactivate")).toBe(false);
    await fireEvent.press(screen.getByText("Disable"));
    await waitFor(() => expect(called(calls, "POST /messes/m1/members/k1/deactivate")).toBe(true));
  });
});

describe("menu link and withdrawing", () => {
  it("turns the student menu link on", async () => {
    let token: string | null = null;
    const { calls } = installFakeApi({
      ...me,
      "GET /messes/m1/menu-share": () => ({ body: { enabled: token !== null, token } }),
      "POST /messes/m1/menu-share": () => ((token = "abc"), { body: { enabled: true, token } }),
    });
    await renderRouter(tree, { initialUrl: "/menu/share" });
    await fireEvent.press(await screen.findByText("Turn on the link"));
    await screen.findByText("http://t.local/menu/abc", {}, { timeout: 3000 }).catch(() => screen.findByText(/\/menu\/abc$/));
    expect(called(calls, "POST /messes/m1/menu-share")).toBe(true);
  });

  it("withdraws only after confirming", async () => {
    const { calls } = installFakeApi({ ...me, "POST /messes/m1/menu-publications/withdraw": { body: { withdrawn: [], skipped: [], publicationId: null } } });
    await renderRouter(tree, { initialUrl: "/menu/withdraw" });
    await fireEvent.press((await screen.findAllByText("Withdraw menus")).at(-1)!);
    expect(called(calls, "POST /messes/m1/menu-publications/withdraw")).toBe(false);
    await fireEvent.press(screen.getByText("Withdraw"));
    await screen.findByText("Nothing was withdrawn");
  });
});

describe("reports and activity", () => {
  it("shows the month's bill and collection", async () => {
    const totals = { feesPaise: 100000, addonChargesPaise: 0, mealCreditsPaise: -10000, correctionsPaise: 0, paymentsPaise: -50000 };
    installFakeApi({ ...me, "GET /messes/m1/reports/monthly": { body: { month: "2026-12", billing: { basis: "FROZEN", totals } } } });
    await renderRouter(tree, { initialUrl: "/reports" });
    await screen.findByText("Final");
    expect(screen.getByText("Total collection")).toBeTruthy();
  });

  it("lists what was done", async () => {
    installFakeApi({ ...me, "GET /messes/m1/activity": { body: { timeZone: "Asia/Kolkata", nextCursor: null, items: [{ id: "a1", action: "payment.recorded", at: "2026-12-01T05:00:00Z", actorName: "Owner", studentId: null, studentName: null, details: { amountPaise: 500 } }] } } });
    await renderRouter(tree, { initialUrl: "/activity" });
    await screen.findByText("Payment recorded");
  });
});

describe("accounts", () => {
  const signedOut = { "GET /auth/me": { status: 401, body: {} } };

  it("creates an account directly when no email code is needed", async () => {
    const { calls } = installFakeApi({ ...signedOut, "GET /auth/config": { body: { emailVerificationRequired: false } }, "POST /auth/register": { status: 201, body: { user: { id: "n", email: "n@x.dev", name: "New" }, memberships: [] } } });
    await renderRouter(tree, { initialUrl: "/sign-up" });
    await fireEvent.changeText(await screen.findByLabelText("Your name"), "New");
    await fireEvent.changeText(screen.getByLabelText("Email"), "n@x.dev");
    await fireEvent.changeText(screen.getByLabelText("Password"), "a-long-password");
    await fireEvent.press(screen.getAllByText("Create account").at(-1)!);
    await screen.findByText("Create your mess");
    expect(called(calls, "POST /auth/register")).toBe(true);
  });

  it("asks for a reset link", async () => {
    const { calls } = installFakeApi({ ...signedOut, "GET /auth/password/reset-availability": { body: { available: true } }, "POST /auth/password/forgot": { body: { delivered: true } } });
    await renderRouter(tree, { initialUrl: "/forgot-password" });
    await fireEvent.changeText(await screen.findByLabelText("Email"), "n@x.dev");
    await fireEvent.press(screen.getByText("Send reset link"));
    await screen.findByText(/a reset link is on its way/);
    expect(sent(calls, "POST /auth/password/forgot")).toEqual({ email: "n@x.dev" });
  });
});

describe("language and assistant", () => {
  it("shows the menu in the chosen language", async () => {
    installFakeApi({ "GET /auth/me": { body: { ...messwalaMe, language: "hi" } } });
    await renderRouter(tree, { initialUrl: "/more/account" });
    expect((await screen.findAllByText("भाषा")).length).toBeGreaterThan(0);
  });

  it("sends a question and shows the reply", async () => {
    installFakeApi({ ...me, "GET /messes/m1/assistant": { body: { enabled: true } }, "POST /messes/m1/assistant": { body: { reply: "Open Students." } } });
    await renderRouter(tree, { initialUrl: "/assistant" });
    await fireEvent.changeText(await screen.findByLabelText("Message"), "How do I add a student?");
    await fireEvent.press(screen.getByText("Send"));
    await screen.findByText("Open Students.");
  });
});
