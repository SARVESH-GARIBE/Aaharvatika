import type { FeeReminderItem, FeeReminderListResponse } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { fail, membership, MESS_A, ok, signedIn } from "../../test/fake-api";
import { currentUrl, renderApp } from "../../test/render";

const API = `/messes/${MESS_A}/fee-reminders`;
const PAGE = `/m/${MESS_A}/fees`;
const M1 = "0190f001-0000-7000-8000-000000000001";
const M2 = "0190f001-0000-7000-8000-000000000002";
const MSG1 = "0190f002-0000-7000-8000-000000000001";

const item = (o: Partial<FeeReminderItem> = {}): FeeReminderItem => ({
  memberId: M1,
  studentName: "Ravi Kumar",
  phone: "+919876500001",
  month: "2026-12",
  totalFeePaise: 300000,
  paidPaise: 100000,
  outstandingPaise: 200000,
  carriedOverPaise: 0,
  status: "PARTIALLY_PAID",
  dueDate: null,
  lastPaymentDate: "2026-12-05",
  canSend: true,
  blockedBy: null,
  message: "Hello Ravi Kumar, you owe Rs 2,000 for December 2026.",
  lastReminder: null,
  ...o,
});
const list = (items: FeeReminderItem[], o: Partial<FeeReminderListResponse> = {}): FeeReminderListResponse => ({
  messName: "Annapurna Mess",
  month: "2026-12",
  items,
  totals: { students: items.length, outstandingPaise: items.reduce((s, i) => s + i.outstandingPaise, 0), overdueStudents: items.filter((i) => i.status === "OVERDUE").length, sendable: items.filter((i) => i.canSend).length },
  whatsapp: { connected: true, templateConfigured: true },
  ...o,
});
const two = [item(), item({ memberId: M2, studentName: "Sita Rao", outstandingPaise: 50000, status: "OVERDUE", carriedOverPaise: 50000, message: "Hello Sita Rao." })];

function page(data: FeeReminderListResponse = list(two), role: "MESSWALA" | "KITCHEN_STAFF" = "MESSWALA") {
  const api = signedIn([membership({ role })]);
  api.on("GET", API, () => ok(data));
  return api;
}

describe("the pending fees page", () => {
  it("shows a loading state, then each student's fee facts and totals", async () => {
    const api = signedIn();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    api.on("GET", API, async () => {
      await gate;
      return ok(list(two));
    });
    renderApp(PAGE);
    expect(await screen.findByText(/loading pending fees/i)).toBeTruthy();
    release();
    const rows = within(await screen.findByRole("list", { name: /students with pending fees/i })).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText("Ravi Kumar")).toBeTruthy();
    expect(within(rows[0]!).getByText("Partly paid")).toBeTruthy();
    expect(within(rows[0]!).getByText(/₹2,000/)).toBeTruthy();
    expect(within(rows[0]!).getByText("Not set")).toBeTruthy();
    expect(within(rows[1]!).getByText("Overdue")).toBeTruthy();
    expect(within(screen.getByLabelText("Totals")).getByText("2")).toBeTruthy();
  });

  it("says so when nobody owes anything", async () => {
    page(list([]));
    renderApp(PAGE);
    expect(await screen.findByText("No pending fees")).toBeTruthy();
  });

  it("offers a retry when the list cannot be loaded", async () => {
    const api = page();
    api.on("GET", API, () => fail(500, "INTERNAL_ERROR"));
    renderApp(PAGE);
    expect(await screen.findByText(/could not be loaded/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
  });

  it("sends the chosen filters to the server and keeps them in the address", async () => {
    const api = page();
    renderApp(PAGE);
    await screen.findByRole("list", { name: /students with pending fees/i });
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText("Payment status"), "OVERDUE");
    await waitFor(() => expect(api.callsTo("GET", API).some((c) => c.query.status === "OVERDUE")).toBe(true));
    expect(currentUrl()).toContain("status=OVERDUE");
    await user.selectOptions(screen.getByLabelText("Student"), M2);
    await waitFor(() => expect(api.callsTo("GET", API).some((c) => c.query.memberId === M2)).toBe(true));
    await user.type(screen.getByLabelText(/owing at least/i), "500");
    await waitFor(() => expect(api.callsTo("GET", API).some((c) => c.query.minOutstandingPaise === "50000")).toBe(true));
  });

  it("warns when WhatsApp is not connected, and with no template", async () => {
    page(list(two, { whatsapp: { connected: false, templateConfigured: false } }));
    renderApp(PAGE);
    expect((await screen.findAllByText(/WhatsApp is not connected for this mess/i)).length).toBeGreaterThan(0);
  });

  it("warns about the missing template when connected", async () => {
    page(list(two, { whatsapp: { connected: true, templateConfigured: false } }));
    renderApp(PAGE);
    expect(await screen.findByText(/no approved fee-reminder template/i)).toBeTruthy();
  });

  it("disables Notify for a student who cannot be reached and says why", async () => {
    page(list([item({ canSend: false, blockedBy: "NO_CONSENT" })]));
    renderApp(PAGE);
    expect(await screen.findByText("The student has not messaged the mess on WhatsApp yet")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Notify student" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /notify all students/i }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("notifying one student", () => {
  it("shows the exact message, sends only after confirming, and then shows the real status", async () => {
    const api = page();
    api.on("POST", `${API}/send`, () => ok({ results: [{ memberId: M1, studentName: "Ravi Kumar", outcome: "QUEUED", reason: null, messageId: MSG1 }], totals: { queued: 1, alreadySent: 0, unsupported: 0, notDue: 0 } }));
    api.on("GET", `${API}/status`, () => ok({ items: [{ messageId: MSG1, memberId: M1, status: "DELIVERED", error: null, at: "2026-12-24T05:00:00.000Z" }] }));
    renderApp(PAGE);
    const user = userEvent.setup();
    await screen.findByRole("list", { name: /students with pending fees/i });
    await user.click(screen.getAllByRole("button", { name: "Notify student" })[0]!);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Message").textContent).toContain("Hello Ravi Kumar, you owe Rs 2,000 for December 2026.");
    expect(api.callsTo("POST", `${API}/send`)).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Send reminder" }));
    expect(await within(dialog).findByText("Delivered")).toBeTruthy();
    expect(api.callsTo("POST", `${API}/send`)[0]!.body).toEqual({ month: "2026-12", memberIds: [M1] });
  });

  it("cancelling sends nothing", async () => {
    const api = page();
    renderApp(PAGE);
    const user = userEvent.setup();
    await screen.findByRole("list", { name: /students with pending fees/i });
    await user.click(screen.getAllByRole("button", { name: "Notify student" })[0]!);
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }));
    expect(api.callsTo("POST", `${API}/send`)).toHaveLength(0);
  });

  it("a double click queues one request", async () => {
    const api = page();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    api.on("POST", `${API}/send`, async () => {
      await gate;
      return ok({ results: [{ memberId: M1, studentName: "Ravi Kumar", outcome: "QUEUED", reason: null, messageId: MSG1 }], totals: { queued: 1, alreadySent: 0, unsupported: 0, notDue: 0 } });
    });
    api.on("GET", `${API}/status`, () => ok({ items: [{ messageId: MSG1, memberId: M1, status: "SENT", error: null, at: null }] }));
    renderApp(PAGE);
    const user = userEvent.setup();
    await screen.findByRole("list", { name: /students with pending fees/i });
    await user.click(screen.getAllByRole("button", { name: "Notify student" })[0]!);
    const dialog = await screen.findByRole("dialog");
    const send = within(dialog).getByRole("button", { name: "Send reminder" });
    await user.dblClick(send);
    await user.click(send);
    release();
    expect(await within(dialog).findByText("Sent (not yet delivered)")).toBeTruthy();
    expect(api.callsTo("POST", `${API}/send`)).toHaveLength(1);
  });

  it("shows a failed delivery with its reason", async () => {
    const api = page();
    api.on("POST", `${API}/send`, () => ok({ results: [{ memberId: M1, studentName: "Ravi Kumar", outcome: "QUEUED", reason: null, messageId: MSG1 }], totals: { queued: 1, alreadySent: 0, unsupported: 0, notDue: 0 } }));
    api.on("GET", `${API}/status`, () => ok({ items: [{ messageId: MSG1, memberId: M1, status: "FAILED", error: "OUTSIDE_SESSION_WINDOW", at: null }] }));
    renderApp(PAGE);
    const user = userEvent.setup();
    await screen.findByRole("list", { name: /students with pending fees/i });
    await user.click(screen.getAllByRole("button", { name: "Notify student" })[0]!);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Send reminder" }));
    expect(await within(dialog).findByText("Failed")).toBeTruthy();
    expect(within(dialog).getByText(/24-hour window/i)).toBeTruthy();
  });

  it("a server error says nothing was sent and allows another try", async () => {
    const api = page();
    api.on("POST", `${API}/send`, () => fail(500, "INTERNAL_ERROR"));
    renderApp(PAGE);
    const user = userEvent.setup();
    await screen.findByRole("list", { name: /students with pending fees/i });
    await user.click(screen.getAllByRole("button", { name: "Notify student" })[0]!);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Send reminder" }));
    expect(await within(dialog).findByText(/Nothing was sent/i)).toBeTruthy();
    expect((within(dialog).getByRole("button", { name: "Send reminder" }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("notifying everyone", () => {
  it("reviews the list and total first, then sends one request for all and shows each outcome", async () => {
    const api = page();
    api.on("POST", `${API}/send`, () =>
      ok({
        results: [
          { memberId: M1, studentName: "Ravi Kumar", outcome: "QUEUED", reason: null, messageId: MSG1 },
          { memberId: M2, studentName: "Sita Rao", outcome: "ALREADY_SENT_TODAY", reason: null, messageId: null },
        ],
        totals: { queued: 1, alreadySent: 1, unsupported: 0, notDue: 0 },
      }),
    );
    api.on("GET", `${API}/status`, () => ok({ items: [{ messageId: MSG1, memberId: M1, status: "DELIVERED", error: null, at: null }] }));
    renderApp(PAGE);
    const user = userEvent.setup();
    await screen.findByRole("list", { name: /students with pending fees/i });
    await user.click(screen.getByRole("button", { name: /notify all students/i }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/will each get their own WhatsApp message/i)).toBeTruthy();
    expect(within(dialog).getByText(/2,500/)).toBeTruthy();
    expect(within(within(dialog).getByRole("list", { name: /students to notify/i })).getAllByRole("listitem")).toHaveLength(2);
    expect(api.callsTo("POST", `${API}/send`)).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Send 2 reminders" }));
    expect(await within(dialog).findByText("Already sent today")).toBeTruthy();
    expect(await within(dialog).findByText("Delivered")).toBeTruthy();
    expect(api.callsTo("POST", `${API}/send`)).toHaveLength(1);
    expect(api.callsTo("POST", `${API}/send`)[0]!.body).toEqual({ month: "2026-12", memberIds: [M1, M2] });
  });

  it("leaves out students who cannot be reached", async () => {
    page(list([item(), item({ memberId: M2, studentName: "Sita Rao", canSend: false, blockedBy: "OPTED_OUT" })]));
    renderApp(PAGE);
    const user = userEvent.setup();
    await screen.findByRole("list", { name: /students with pending fees/i });
    await user.click(screen.getByRole("button", { name: /notify all students/i }));
    const dialog = await screen.findByRole("dialog");
    expect(within(within(dialog).getByRole("list", { name: /students to notify/i })).getAllByRole("listitem")).toHaveLength(1);
  });
});

describe("who may use it", () => {
  it("kitchen staff do not see the fee list or any send button", async () => {
    const api = page(list(two), "KITCHEN_STAFF");
    renderApp(PAGE);
    await waitFor(() => expect(screen.queryByText("Loading pending fees")).toBeNull());
    expect(screen.queryByRole("button", { name: /notify/i })).toBeNull();
    expect(screen.queryByText("Ravi Kumar")).toBeNull();
    expect(api.callsTo("GET", API)).toHaveLength(0);
  });

  it("a mess still marked pending works like an active one", async () => {
    const api = signedIn([membership({ messStatus: "PENDING" })]);
    api.on("GET", API, () => ok(list(two)));
    renderApp(PAGE);
    expect(await screen.findByRole("list", { name: /students with pending fees/i })).toBeTruthy();
  });

  it("a suspended mess cannot view fees", async () => {
    const api = signedIn([membership({ messStatus: "SUSPENDED" })]);
    api.on("GET", API, () => ok(list(two)));
    renderApp(PAGE);
    expect((await screen.findAllByText(/suspended/i)).length).toBeGreaterThan(0);
    expect(api.callsTo("GET", API)).toHaveLength(0);
  });
});
