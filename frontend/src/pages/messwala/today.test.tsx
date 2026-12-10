import type { AccountListResponse, ClosureListResponse, RenewalsResponse, RenewalView, TodayMealView, TodayPaymentsResponse, TodayResponse } from "@aaharvatika/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fail, membership, MESS_A, MESS_K, ok, signedIn } from "../../test/fake-api";
import { currentUrl, renderApp } from "../../test/render";

const TODAY = "2026-12-07";
const meal = (o: Partial<TodayMealView> & { name: string }): TodayMealView => ({
  mealTypeId: o.name,
  closed: false,
  closure: null,
  menu: { version: 1, note: null, items: [{ id: "i1", name: "Dal", description: null, note: null }, { id: "i2", name: "Rice", description: null, note: null }] },
  service: { phase: "OPEN", startsAt: `${TODAY}T06:30:00.000Z`, endsAt: `${TODAY}T09:00:00.000Z`, locksAt: `${TODAY}T06:00:00.000Z` },
  counts: { basis: "PROVISIONAL", cutoffAt: `${TODAY}T04:30:00.000Z`, scheduled: 40, skipped: 5, extraMeals: 2, guests: 3, expectedStudents: 37, expectedTotal: 40, collected: 10, remaining: 27 },
  items: [{ itemId: "roti", name: "Roti", extra: 6, fewer: 2 }],
  cooking: { status: "NOT_STARTED", updatedAt: null, updatedByName: null },
  ...o,
});
const today = (o: Partial<TodayResponse> = {}): TodayResponse => ({
  mess: { id: MESS_A, name: "Annapurna Mess" },
  now: `${TODAY}T05:00:00.000Z`,
  businessDate: TODAY,
  timeZone: "Asia/Kolkata",
  date: TODAY,
  plansInUse: true,
  meals: [
    meal({ name: "Lunch" }),
    meal({
      name: "Dinner",
      closed: true,
      closure: { kind: "EMERGENCY", reason: "Gas leak" },
      counts: { basis: "CUTOFF_PASSED", cutoffAt: null, scheduled: 40, skipped: 0, extraMeals: 0, guests: 0, expectedStudents: 0, expectedTotal: 0, collected: 0, remaining: 0 },
      items: [],
    }),
  ],
  attention: [
    { code: "MENU_NOT_PUBLISHED_TOMORROW", severity: "warning", count: 2, title: "Tomorrow's menu is not published", detail: "2 meals have a service time tomorrow but no published menu.", path: "menus/publish" },
    { code: "CYCLE_READY_TO_CLOSE", severity: "warning", count: 1, title: "Close the 2026-11 billing cycle", detail: "The month is over.", path: "billing/cycles/c1" },
  ],
  ...o,
});

const payments = (o: Partial<TodayPaymentsResponse> = {}): TodayPaymentsResponse => ({
  businessDate: TODAY,
  timeZone: "Asia/Kolkata",
  payments: { count: 0, amountPaise: 0 },
  refunds: { count: 0, amountPaise: 0 },
  ...o,
});
const dues = (accounts: AccountListResponse["accounts"] = []): AccountListResponse => ({
  accounts,
  totals: { duePaise: accounts.reduce((a, x) => a + x.balancePaise, 0), creditPaise: 0 },
});
const closures = (o: Partial<ClosureListResponse> = {}): ClosureListResponse => ({ timeZone: "Asia/Kolkata", businessDate: TODAY, from: "2026-11-06", to: "2027-04-06", closures: [], weeklyOffs: [], ...o });
type Api = ReturnType<typeof signedIn>;

/** A stand-in for the browser's EventSource, so a test can push a server event (the notification stream). */
class FakeEventSource {
  static last: FakeEventSource | null = null;
  readonly listeners = new Map<string, ((e: MessageEvent<string>) => void)[]>();
  constructor(readonly url: string) {
    FakeEventSource.last = this;
  }
  addEventListener(type: string, fn: (e: MessageEvent<string>) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  close() {}
  emit(type: string, data = "") {
    for (const fn of this.listeners.get(type) ?? []) fn(new MessageEvent(type, { data }));
  }
}
afterEach(() => {
  FakeEventSource.last = null;
  vi.unstubAllGlobals();
});
const cookingOf = (status: "NOT_STARTED" | "COOKING" | "READY", updatedAt: string | null = null) => ({ status, updatedAt, updatedByName: updatedAt ? "Kitchen Kumar" : null });
/** The dashboard's money and closure reads, empty unless given. */
function money(api: Api, o: { pay?: TodayPaymentsResponse; owing?: AccountListResponse; closed?: ClosureListResponse } = {}) {
  api.on("GET", `/messes/${MESS_A}/billing/payments/today`, ok(o.pay ?? payments()));
  api.on("GET", `/messes/${MESS_A}/billing/accounts`, ok(o.owing ?? dues()));
  api.on("GET", `/messes/${MESS_A}/closures`, ok(o.closed ?? closures()));
  api.on("GET", `/messes/${MESS_A}/inventory/items`, ok({ businessDate: TODAY, timeZone: "Asia/Kolkata", items: [], lowCount: 0 }));
  api.on("GET", `/messes/${MESS_A}/billing/renewals`, ok(renewals()));
}
const noSummary = { activeStudents: 0, activeSubscriptions: 0, withoutSubscription: 0, withoutSubscriptionSample: [] };
const renewals = (o: Partial<RenewalsResponse> = {}): RenewalsResponse => ({ businessDate: TODAY, windowDays: 7, summary: noSummary, endingSoon: [], endedRecently: [], ...o });
const sub = (n: number, name: string, endsOn: string, days: number): RenewalView => ({ subscriptionId: `s${n}`, memberId: `m${n}`, studentName: name, planName: "Monthly", startsOn: "2026-11-08", endsOn, days });
const owes = (n: number, name: string, balancePaise: number, memberStatus: "ACTIVE" | "INACTIVE" = "ACTIVE") => ({ memberId: `m${n}`, studentName: name, memberStatus, balancePaise });
const by = { id: "", createdByName: "Owner", createdAt: `${TODAY}T05:00:00.000Z` };

describe("the messwala Today dashboard", () => {
  it("shows each meal's figures, status, portion changes and menu; closed meals are marked; attention items link to their screens", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/today`, ok(today()));
    money(api);
    const { user } = renderApp(`/m/${MESS_A}/today`);
    const lunch = await screen.findByRole("listitem", { name: "Lunch" });
    expect(lunch.textContent).toMatch(/To prepare40Collected10Still to come27/);
    expect(lunch.textContent).toContain("Provisional");
    expect(lunch.textContent).toContain("40 on plan − 5 skipped + 2 extra meals + 3 guests");
    expect(lunch.textContent).toContain("cutoff at 10:00"); // 04:30 UTC in Kolkata
    expect(within(lunch).getByRole("list", { name: "Lunch portion changes" }).textContent).toBe("Roti: +6 / −2");
    expect(lunch.textContent).toContain("Menu: Dal, Rice");
    const dinner = screen.getByRole("listitem", { name: "Dinner" });
    expect(dinner.textContent).toContain("Closed — nothing to prepare or collect (Gas leak).");
    expect(dinner.textContent).not.toContain("To prepare");

    const attention = screen.getByRole("list", { name: "Needs attention" });
    expect(attention.textContent).toContain("Tomorrow's menu is not published");
    await user.click(within(attention).getAllByRole("link", { name: "Open" })[1]!);
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/billing/cycles/c1`));
  });

  it("is in the navigation; nothing to attend to is said plainly; errors are explained", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/today`, ok(today({ attention: [], plansInUse: false })));
    money(api);
    api.on("GET", `/messes/${MESS_A}/students`, ok({ items: [], total: 0, limit: 20, offset: 0 }));
    const { user } = renderApp(`/m/${MESS_A}/students`);
    const nav = await screen.findByRole("navigation", { name: "Main" });
    await user.click(within(nav).getByRole("link", { name: "Today" }));
    expect(await screen.findByText("Nothing needs attention right now.")).toBeTruthy();
    expect(screen.getByText(/Meal plans are not in use yet/)).toBeTruthy();
  });

  it("a server error shows a message and a retry", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/today`, fail(500, "INTERNAL_ERROR"));
    money(api);
    renderApp(`/m/${MESS_A}/today`);
    expect(await screen.findByText("Something went wrong on the server. Please try again.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("shows today's payments, outstanding dues with the largest balances linked to their accounts, and the next 30 days' closures", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/today`, ok(today({ attention: [] })));
    const owing = dues([owes(1, "Asha", 50_000), owes(2, "Bharat", 300_000), owes(3, "Chetan", 10_000), owes(4, "Divya", 120_000, "INACTIVE"), owes(5, "Esha", 80_000), owes(6, "Farhan", 20_000)]);
    money(api, {
      pay: payments({ payments: { count: 3, amountPaise: 450_000 }, refunds: { count: 1, amountPaise: 20_000 } }),
      owing,
      closed: closures({
        closures: [
          { ...by, id: "past", date: "2026-12-01", mealTypeId: null, mealName: null, kind: "HOLIDAY", reason: "Old holiday", backdated: false, lifted: null },
          { ...by, id: "today", date: TODAY, mealTypeId: "d", mealName: "Dinner", kind: "EMERGENCY", reason: "Gas leak", backdated: false, lifted: null },
          { ...by, id: "xmas", date: "2026-12-25", mealTypeId: null, mealName: null, kind: "HOLIDAY", reason: "Christmas", backdated: false, lifted: null },
          { ...by, id: "lifted", date: "2026-12-20", mealTypeId: null, mealName: null, kind: "HOLIDAY", reason: "Cancelled plan", backdated: false, lifted: { at: `${TODAY}T05:00:00.000Z`, byName: "Owner", reason: "Changed mind" } },
          { ...by, id: "far", date: "2027-02-01", mealTypeId: null, mealName: null, kind: "HOLIDAY", reason: "Too far ahead", backdated: false, lifted: null },
        ],
        weeklyOffs: [
          { ...by, id: "sun", weekday: 7, mealTypeId: "d", mealName: "Dinner", effectiveFrom: "2026-01-01", effectiveUntil: null, reason: "Sunday dinner off" },
          { ...by, id: "ended", weekday: 3, mealTypeId: null, mealName: null, effectiveFrom: "2026-01-01", effectiveUntil: "2026-11-30", reason: "Old weekly off" },
        ],
      }),
    });
    renderApp(`/m/${MESS_A}/today`);
    const received = (await screen.findByText("Received today")).parentElement!;
    expect(received.textContent).toMatch(/4,500.*3 payments/);
    expect(screen.getByText("Refunded today").parentElement!.textContent).toMatch(/200.*1 refund/);
    expect(screen.getByText("Outstanding dues").parentElement!.textContent).toMatch(/5,800.*6 students owe/);

    const list = screen.getByRole("list", { name: "Students owing" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent?.split("₹")[0])).toEqual(["Bharat", "DivyaInactive", "Esha", "Asha", "Farhan"]);
    expect(within(list).getByRole("link", { name: "Bharat" }).getAttribute("href")).toBe(`/m/${MESS_A}/billing/accounts/m2`);
    expect(screen.getByRole("link", { name: "See all 6 students owing" }).getAttribute("href")).toBe(`/m/${MESS_A}/billing/accounts`);
    expect(api.callsTo("GET", `/messes/${MESS_A}/billing/accounts`)[0]!.query).toEqual({ status: "due" });

    const upcoming = screen.getByRole("list", { name: "Upcoming closures" }).textContent!;
    expect(upcoming).toContain("TodayDinnerEmergency— Gas leak");
    expect(upcoming).toContain("Christmas");
    expect(upcoming).toContain("Every SundayDinnerWeekly off");
    for (const gone of ["Old holiday", "Cancelled plan", "Too far ahead", "Old weekly off"]) expect(upcoming).not.toContain(gone);
  });

  it("says plainly when nothing is owed and no closure is coming", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/today`, ok(today({ attention: [] })));
    money(api);
    renderApp(`/m/${MESS_A}/today`);
    expect(await screen.findByText("No dues")).toBeTruthy();
    expect(await screen.findByText("No closures in the next 30 days")).toBeTruthy();
    expect(screen.getByText("Received today").parentElement!.textContent).toContain("0 payments");
    expect(await screen.findByText("Nothing is low on stock")).toBeTruthy();
    expect(await screen.findByText("No renewals due")).toBeTruthy();
    expect(await screen.findByText("No active students yet")).toBeTruthy();
  });

  it("summarises students and subscriptions from the renewals read (one request), naming students without a subscription", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/today`, ok(today({ attention: [] })));
    money(api);
    const without = Array.from({ length: 10 }, (_, i) => ({ memberId: `w${i}`, studentName: `Student ${String(i).padStart(2, "0")}` }));
    api.on("GET", `/messes/${MESS_A}/billing/renewals`, ok(renewals({
      summary: { activeStudents: 42, activeSubscriptions: 30, withoutSubscription: 12, withoutSubscriptionSample: without },
      endingSoon: [sub(1, "Priya", TODAY, 0), sub(2, "Hari", "2026-12-08", 1)],
    })));
    const { user } = renderApp(`/m/${MESS_A}/today`);
    const stat = async (label: string) => (await screen.findByText(label)).parentElement!.textContent;
    expect(await stat("Active students")).toMatch(/^Active students42View students$/);
    expect(await stat("Active subscriptions")).toMatch(/^Active subscriptions30/);
    expect(await stat("Without a subscription")).toMatch(/^Without a subscription12/);
    expect(await stat("Ending in 7 days")).toMatch(/^Ending in 7 days2/);
    expect(screen.getByRole("link", { name: "View students" }).getAttribute("href")).toBe(`/m/${MESS_A}/students`);
    expect(screen.getByRole("link", { name: "View subscriptions" }).getAttribute("href")).toBe(`/m/${MESS_A}/billing/subscriptions`);
    const list = screen.getByRole("list", { name: "Students without a subscription" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(10);
    expect(screen.getByRole("link", { name: "and 2 more" }).getAttribute("href")).toBe(`/m/${MESS_A}/students?subscription=none`);
    expect(screen.getByRole("link", { name: "View all" }).getAttribute("href")).toBe(`/m/${MESS_A}/students?subscription=none`);
    expect(api.callsTo("GET", `/messes/${MESS_A}/billing/renewals`)).toHaveLength(1); // shared with the Renewals section
    await user.click(within(list).getByRole("link", { name: "Student 03" }));
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/students/w3`));
  });

  it("lists subscriptions ending in the next 7 days and those ended in the last 7 days unrenewed, each linked to the student's account", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/today`, ok(today({ attention: [] })));
    money(api);
    api.on("GET", `/messes/${MESS_A}/billing/renewals`, ok(renewals({
      endingSoon: [sub(1, "Priya", TODAY, 0), sub(2, "Hari", "2026-12-08", 1), sub(3, "Ravi", "2026-12-14", 7)],
      endedRecently: [sub(4, "Deepa", "2026-12-06", 1), sub(5, "Esha", "2026-11-30", 7)],
    })));
    const { user } = renderApp(`/m/${MESS_A}/today`);
    const soon = await screen.findByRole("list", { name: "Ending in the next 7 days" });
    expect(within(soon).getAllByRole("listitem").map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^Priya.*Last day today$/),
      expect.stringMatching(/^Hari.*1 day left$/),
      expect.stringMatching(/^Ravi.*7 days left$/),
    ]);
    const ended = screen.getByRole("list", { name: "Ended in the last 7 days, not renewed" });
    expect(within(ended).getAllByRole("listitem").map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^Deepa.*Ended yesterday$/),
      expect.stringMatching(/^Esha.*Ended 7 days ago$/),
    ]);
    expect(within(soon).getByRole("link", { name: "Ravi" }).getAttribute("href")).toBe(`/m/${MESS_A}/billing/accounts/m3`);
    await user.click(within(ended).getByRole("link", { name: "Esha" }));
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/billing/accounts/m5`));
  });

  it("says when one renewal list is empty but the other is not", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/today`, ok(today({ attention: [] })));
    money(api);
    api.on("GET", `/messes/${MESS_A}/billing/renewals`, ok(renewals({ endedRecently: [sub(4, "Deepa", "2026-12-06", 1)] })));
    renderApp(`/m/${MESS_A}/today`);
    expect(await screen.findByText("No subscription ends in this window.")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Ended in the last 7 days, not renewed" })).toBeTruthy();
    expect(screen.queryByText("No renewals due")).toBeNull();
  });

  it("lists active ingredients at or below their low-stock level, each linked to its inventory page", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/today`, ok(today({ attention: [] })));
    money(api);
    const ing = (id: string, name: string, balance: string, lowStockLevel: string | null, low: boolean) => ({ id, name, unit: "KG", balance, lowStockLevel, low, archived: false, lastMovementAt: null });
    const RICE = "0190beef-0000-7000-8000-000000000001";
    api.on("GET", `/messes/${MESS_A}/inventory/items`, ok({
      businessDate: "2026-12-07",
      timeZone: "Asia/Kolkata",
      items: [ing(RICE, "Basmati rice", "8.5", "10", true), ing("0190beef-0000-7000-8000-000000000002", "Toor dal", "20", "5", false), ing("0190beef-0000-7000-8000-000000000003", "Salt", "1", null, false)],
      lowCount: 1,
    }));
    const { user } = renderApp(`/m/${MESS_A}/today`);
    const list = await screen.findByRole("list", { name: "Low stock" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(list.textContent).toContain("8.5 kg left · low at 10 kg");
    expect(api.callsTo("GET", `/messes/${MESS_A}/inventory/items`)[0]?.query).toEqual({ archived: "exclude" });
    await user.click(within(list).getByRole("link", { name: "Basmati rice" }));
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/inventory/${RICE}`));
  });
});

describe("the kitchen Today screen", () => {
  it("uses only the kitchen route (no mess id), shows the same figures, and no attention or administrative links", async () => {
    const api = signedIn([membership({ messId: MESS_K, messName: "Kitchen Mess", role: "KITCHEN_STAFF" })]);
    api.on("GET", "/kitchen/today", ok(today({ mess: { id: MESS_K, name: "Kitchen Mess" }, attention: [] })));
    api.on("GET", "/kitchen/shortages", ok({ date: TODAY, timeZone: "Asia/Kolkata", items: [] }));
    renderApp("/kitchen/today");
    const lunch = await screen.findByRole("listitem", { name: "Lunch" });
    expect(lunch.textContent).toMatch(/To prepare40Collected10Still to come27/);
    expect(screen.queryByRole("list", { name: "Needs attention" })).toBeNull();
    await waitFor(() => expect(api.callsTo("GET", "/kitchen/shortages")).toHaveLength(1));
    expect(api.calls.map((c) => c.path).filter((p) => p !== "/auth/me" && p !== "/kitchen/notifications") /* the bell: also a kitchen route */).toEqual(["/kitchen/today", "/kitchen/shortages"]);
    expect(document.body.innerHTML).not.toContain("/m/");
    expect(document.body.textContent).not.toMatch(/\+91|billing|dues|owing|received today|renewal|subscription|active students/i);
  });
});

describe("cooking status (S1)", () => {
  it("the messwala sees each meal's status with when and by whom, cannot change it, and it updates live without a reload", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const api = signedIn();
    let data = today({ attention: [] });
    api.on("GET", `/messes/${MESS_A}/today`, () => ok(data));
    money(api);
    api.on("GET", `/messes/${MESS_A}/notifications`, ok({ items: [], unread: 0, nextCursor: null }));
    renderApp(`/m/${MESS_A}/today`);
    const lunch = await screen.findByRole("listitem", { name: "Lunch" });
    expect(within(lunch).getByLabelText("Lunch cooking").textContent).toBe("Cooking:Not started");
    expect(screen.queryByRole("group", { name: /cooking status/ })).toBeNull(); // view only
    await waitFor(() => expect(FakeEventSource.last?.url).toBe(`/api/v1/messes/${MESS_A}/notifications/stream`));

    // The kitchen marks lunch as cooking: the stream says so, and the card follows without a reload.
    data = today({ attention: [], meals: [meal({ name: "Lunch", cooking: cookingOf("COOKING", `${TODAY}T03:45:00.000Z`) }), ...today().meals.slice(1)] });
    const reads = api.callsTo("GET", `/messes/${MESS_A}/today`).length;
    act(() => FakeEventSource.last!.emit("cooking", JSON.stringify({ mealTypeId: "Lunch" })));
    await waitFor(() => expect(within(screen.getByRole("listitem", { name: "Lunch" })).getByLabelText("Lunch cooking").textContent).toBe("Cooking:Cookingupdated 09:15 by Kitchen Kumar")); // 03:45 UTC in Kolkata
    expect(api.callsTo("GET", `/messes/${MESS_A}/today`).length).toBe(reads + 1);
  });

  it("kitchen staff move a meal one step at a time; closed meals and other days cannot be changed", async () => {
    const api = signedIn([membership({ messId: MESS_K, messName: "Kitchen Mess", role: "KITCHEN_STAFF" })]);
    let data = today({ mess: { id: MESS_K, name: "Kitchen Mess" }, attention: [] });
    api.on("GET", "/kitchen/today", () => ok(data));
    api.on("GET", "/kitchen/shortages", ok({ date: TODAY, timeZone: "Asia/Kolkata", items: [] }));
    api.on("POST", "/kitchen/cooking", (call) => {
      const b = call.body as { mealTypeId: string; status: "COOKING" };
      data = { ...data, meals: data.meals.map((m) => (m.mealTypeId === b.mealTypeId ? { ...m, cooking: cookingOf(b.status, `${TODAY}T04:00:00.000Z`) } : m)) };
      return ok({ mealTypeId: b.mealTypeId, date: TODAY, changed: true, ...cookingOf(b.status, `${TODAY}T04:00:00.000Z`) });
    });
    const { user } = renderApp("/kitchen/today");
    const controls = await screen.findByRole("group", { name: "Set Lunch cooking status" });
    const button = (name: string) => within(controls).getByRole("button", { name }) as HTMLButtonElement;
    expect(button("Not started").getAttribute("aria-pressed")).toBe("true");
    expect(button("Ready").disabled).toBe(true); // a step cannot be skipped
    await user.click(button("Cooking"));
    expect(api.callsTo("POST", "/kitchen/cooking")[0]?.body).toEqual({ date: TODAY, mealTypeId: "Lunch", status: "COOKING" });
    await waitFor(() => expect(button("Cooking").getAttribute("aria-pressed")).toBe("true"));
    expect(button("Ready").disabled).toBe(false);
    expect(screen.getByLabelText("Lunch cooking").textContent).toContain("updated 09:30 by Kitchen Kumar");
    // Dinner is closed today: no buttons.
    expect(screen.getByLabelText("Dinner cooking").textContent).toContain("Closed today");
    expect(screen.queryByRole("group", { name: "Set Dinner cooking status" })).toBeNull();
  });

  it("explains a refusal from the server, and shows no buttons for a day other than today", async () => {
    const api = signedIn([membership({ messId: MESS_K, messName: "Kitchen Mess", role: "KITCHEN_STAFF" })]);
    api.on("GET", "/kitchen/today", ok(today({ mess: { id: MESS_K, name: "Kitchen Mess" }, attention: [] })));
    api.on("GET", "/kitchen/shortages", ok({ date: TODAY, timeZone: "Asia/Kolkata", items: [] }));
    api.on("POST", "/kitchen/cooking", fail(409, "NOT_TODAY"));
    const { user } = renderApp("/kitchen/today");
    const controls = await screen.findByRole("group", { name: "Set Lunch cooking status" });
    await user.click(within(controls).getByRole("button", { name: "Cooking" }));
    expect(await screen.findByText("This screen shows another day. Reload to see today's meals.")).toBeTruthy();
  });

  it("the kitchen screen refreshes when another device changes a status", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const api = signedIn([membership({ messId: MESS_K, messName: "Kitchen Mess", role: "KITCHEN_STAFF" })]);
    api.on("GET", "/kitchen/today", ok(today({ mess: { id: MESS_K, name: "Kitchen Mess" }, attention: [] })));
    api.on("GET", "/kitchen/shortages", ok({ date: TODAY, timeZone: "Asia/Kolkata", items: [] }));
    api.on("GET", "/kitchen/notifications", ok({ items: [], unread: 0, nextCursor: null }));
    renderApp("/kitchen/today");
    await screen.findByRole("group", { name: "Set Lunch cooking status" });
    await waitFor(() => expect(FakeEventSource.last?.url).toBe("/api/v1/kitchen/notifications/stream"));
    const reads = api.callsTo("GET", "/kitchen/today").length;
    act(() => FakeEventSource.last!.emit("cooking", JSON.stringify({ mealTypeId: "Lunch" })));
    await waitFor(() => expect(api.callsTo("GET", "/kitchen/today").length).toBe(reads + 1));
  });
});
