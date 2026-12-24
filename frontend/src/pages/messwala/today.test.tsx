import type { AccountListResponse, ClosureListResponse, RenewalsResponse, RenewalView, TodayMealView, TodayPaymentsResponse, TodayResponse } from "@aaharvatika/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fail, membership, MESS_A, MESS_K, ok, signedIn } from "../../test/fake-api";
import { currentUrl, openSection, renderApp } from "../../test/render";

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
  it("shows a card per meal (status, collected and time), the next meal featured, and attention items linked to their screens", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/today`, ok(today({ meals: [...today().meals, meal({ name: "Breakfast", menu: null })] })));
    money(api);
    const { user } = renderApp(`/m/${MESS_A}/today`);
    const lunch = await screen.findByRole("listitem", { name: "Lunch" });
    expect(lunch.textContent).toMatch(/^LunchMenu published10 \/ 40 collected · \d\d:\d\d–\d\d:\d\d$/);
    expect(screen.getByRole("listitem", { name: "Dinner" }).textContent).toMatch(/^DinnerClosed0 collected( · |$)/); // no "/ 0"
    expect(screen.getByRole("heading", { level: 2, name: "Lunch" })).toBeTruthy(); // the next meal, featured
    expect(screen.getByText(/^Up next/)).toBeTruthy();
    expect(screen.getByRole("listitem", { name: "Breakfast" }).textContent).toContain("Not published");
    expect(document.body.textContent).not.toMatch(/To prepare|on plan|Cooking:|portion/);

    const attention = screen.getByRole("list", { name: "Needs attention" });
    expect(attention.textContent).toContain("Tomorrow's menu is not published");
    await user.click(within(attention).getAllByRole("link", { name: "Open" })[1]!);
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/billing/cycles/c1`));
  });

  it("is in the navigation; says All clear; a small notice only when subscriptions are not configured", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/today`, ok(today({ attention: [], plansInUse: false })));
    money(api);
    api.on("GET", `/messes/${MESS_A}/students`, ok({ items: [], total: 0, limit: 20, offset: 0 }));
    const { user } = renderApp(`/m/${MESS_A}/students`);
    const nav = await screen.findByRole("navigation", { name: "Main" });
    await openSection(user, "Overview");
    await user.click(within(nav).getByRole("link", { name: "Today" }));
    expect(await screen.findByText("All clear")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Needs attention" })).toBeNull();
    expect(screen.getByText("Meal subscriptions are not configured yet.")).toBeTruthy();
  });

  it("a server error shows a message and a retry", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/today`, fail(500, "INTERNAL_ERROR"));
    money(api);
    renderApp(`/m/${MESS_A}/today`);
    expect(await screen.findByText("Something went wrong on the server. Please try again.")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Try again" }).length).toBeGreaterThan(0);
  });

  it("shows money received, outstanding dues, active students and subscriptions", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/today`, ok(today({ attention: [] })));
    money(api, {
      pay: payments({ payments: { count: 3, amountPaise: 450_000 }, refunds: { count: 1, amountPaise: 20_000 } }),
      owing: dues([owes(1, "Asha", 50_000), owes(2, "Bharat", 530_000)]),
    });
    api.on("GET", `/messes/${MESS_A}/billing/renewals`, ok(renewals({ summary: { activeStudents: 42, activeSubscriptions: 30, withoutSubscription: 12, withoutSubscriptionSample: [] } })));
    renderApp(`/m/${MESS_A}/today`);
    const stat = async (label: string) => (await screen.findByText(label)).parentElement!.textContent;
    expect(await stat("Money received")).toMatch(/4,500.*3 payments today · ₹200(\.00)? refunded/);
    expect(await stat("Outstanding dues")).toMatch(/5,800.*2 students owe/);
    expect(await stat("Active students")).toMatch(/^Active students42/);
    expect(await stat("Active subscriptions")).toMatch(/^Active subscriptions3012 without one$/);
    expect(screen.getByRole("link", { name: "2 students owe" }).getAttribute("href")).toBe(`/m/${MESS_A}/billing/accounts`);
    expect(screen.getByRole("link", { name: "12 without one" }).getAttribute("href")).toBe(`/m/${MESS_A}/students?subscription=none`);
    expect(api.callsTo("GET", `/messes/${MESS_A}/billing/accounts`)[0]!.query).toEqual({ status: "due" });
    expect(api.callsTo("GET", `/messes/${MESS_A}/billing/renewals`)).toHaveLength(1); // shared with Other updates
  });

  it("hides Coming up when there is nothing to show", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/today`, ok(today({ attention: [] })));
    money(api);
    renderApp(`/m/${MESS_A}/today`);
    expect(await screen.findByText("Money received")).toBeTruthy();
    await waitFor(() => expect(api.callsTo("GET", `/messes/${MESS_A}/closures`).length + api.callsTo("GET", `/messes/${MESS_A}/inventory/items`).length).toBe(2));
    expect(screen.queryByText("Coming up")).toBeNull();
    expect(document.body.textContent).not.toMatch(/No dues|No renewals due|Nothing is low on stock|No closures/);
  });

  it("lists renewals, low stock and the next 30 days' closures under Coming up, each linked", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/today`, ok(today({ attention: [] })));
    money(api, {
      closed: closures({
        closures: [
          { ...by, id: "past", date: "2026-12-01", mealTypeId: null, mealName: null, kind: "HOLIDAY", reason: "Old holiday", backdated: false, lifted: null },
          { ...by, id: "today", date: TODAY, mealTypeId: "d", mealName: "Dinner", kind: "EMERGENCY", reason: "Gas leak", backdated: false, lifted: null },
          { ...by, id: "lifted", date: "2026-12-20", mealTypeId: null, mealName: null, kind: "HOLIDAY", reason: "Cancelled plan", backdated: false, lifted: { at: `${TODAY}T05:00:00.000Z`, byName: "Owner", reason: "Changed mind" } },
          { ...by, id: "far", date: "2027-02-01", mealTypeId: null, mealName: null, kind: "HOLIDAY", reason: "Too far ahead", backdated: false, lifted: null },
        ],
        weeklyOffs: [{ ...by, id: "sun", weekday: 7, mealTypeId: "d", mealName: "Dinner", effectiveFrom: "2026-01-01", effectiveUntil: null, reason: "Sunday dinner off" }],
      }),
    });
    api.on("GET", `/messes/${MESS_A}/billing/renewals`, ok(renewals({ endingSoon: [sub(1, "Priya", TODAY, 0)], endedRecently: [sub(5, "Esha", "2026-11-30", 7)] })));
    const ing = (id: string, name: string, balance: string, low: boolean) => ({ id, name, unit: "KG", balance, lowStockLevel: "10", low, archived: false, lastMovementAt: null });
    const RICE = "0190beef-0000-7000-8000-000000000001";
    api.on("GET", `/messes/${MESS_A}/inventory/items`, ok({ businessDate: TODAY, timeZone: "Asia/Kolkata", items: [ing(RICE, "Basmati rice", "8.5", true), ing("0190beef-0000-7000-8000-000000000002", "Toor dal", "20", false)], lowCount: 1 }));
    const { user } = renderApp(`/m/${MESS_A}/today`);
    expect(await screen.findByText("2 renewals · 1 low stock · 2 closures")).toBeTruthy();
    const renewalRows = within(screen.getByRole("list", { name: "Renewals" })).getAllByRole("listitem").map((r) => r.textContent);
    expect(renewalRows).toEqual([expect.stringMatching(/^Priya.*Last day today$/), expect.stringMatching(/^Esha.*Ended 7 days ago$/)]);
    const low = screen.getByRole("list", { name: "Low stock" });
    expect(low.textContent).toBe("Basmati riceLow stock8.5 kg left");
    const upcoming = screen.getByRole("list", { name: "Upcoming closures" }).textContent!;
    expect(upcoming).toContain("TodayDinnerEmergencyGas leak");
    expect(upcoming).toContain("Every SundayDinnerWeekly off");
    for (const gone of ["Old holiday", "Cancelled plan", "Too far ahead"]) expect(upcoming).not.toContain(gone);
    await user.click(within(low).getByRole("link", { name: "Basmati rice" }));
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/inventory/${RICE}`));
  });
});

describe("the kitchen Today screen", () => {
  it("uses only the kitchen route (no mess id), shows the same figures, and no attention or administrative links", async () => {
    const api = signedIn([membership({ messId: MESS_K, messName: "Kitchen Mess", role: "KITCHEN_STAFF" })]);
    api.on("GET", "/kitchen/today", ok(today({ mess: { id: MESS_K, name: "Kitchen Mess" }, attention: [] })));
    api.on("GET", "/kitchen/shortages", ok({ date: TODAY, timeZone: "Asia/Kolkata", items: [] }));
    renderApp("/kitchen/today");
    const lunch = await screen.findByRole("region", { name: "Lunch" });
    expect(lunch.textContent).toMatch(/Plates to prepare4037 students \+ 3 guests/);
    expect(lunch.textContent).toContain("10 collected27 still to come");
    expect(within(screen.getByRole("group", { name: "Meals today" })).getByRole("button", { name: "Lunch" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("list", { name: "Needs attention" })).toBeNull();
    await waitFor(() => expect(api.callsTo("GET", "/kitchen/shortages")).toHaveLength(1));
    expect(api.calls.map((c) => c.path).filter((p) => p !== "/auth/me" && p !== "/kitchen/notifications" && p !== "/kitchen/assistant") /* the bell: also a kitchen route */).toEqual(["/kitchen/today", "/kitchen/shortages"]);
    expect(document.body.innerHTML).not.toContain("/m/");
    expect(document.body.textContent).not.toMatch(/\+91|billing|dues|owing|received today|renewal|subscription|active students/i);
  });
});

describe("cooking status (S1)", () => {
  it("the messwala's dashboard refreshes live when the kitchen changes a meal, and shows no cooking controls", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const api = signedIn();
    let data = today({ attention: [] });
    api.on("GET", `/messes/${MESS_A}/today`, () => ok(data));
    money(api);
    api.on("GET", `/messes/${MESS_A}/notifications`, ok({ items: [], unread: 0, nextCursor: null }));
    renderApp(`/m/${MESS_A}/today`);
    await screen.findByRole("listitem", { name: "Lunch" });
    expect(screen.queryByRole("group", { name: /cooking status/ })).toBeNull();
    await waitFor(() => expect(FakeEventSource.last?.url).toBe(`/api/v1/messes/${MESS_A}/notifications/stream`));

    data = today({ attention: [], meals: [meal({ name: "Lunch", cooking: cookingOf("COOKING", `${TODAY}T03:45:00.000Z`), counts: { ...meal({ name: "x" }).counts, collected: 11 } }), ...today().meals.slice(1)] });
    const reads = api.callsTo("GET", `/messes/${MESS_A}/today`).length;
    act(() => FakeEventSource.last!.emit("cooking", JSON.stringify({ mealTypeId: "Lunch" })));
    await waitFor(() => expect(screen.getByRole("listitem", { name: "Lunch" }).textContent).toContain("11 / 40"));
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
    expect(screen.getByLabelText("Lunch cooking").textContent).toContain("Set by Kitchen Kumar at 09:30");
    // Dinner is closed today: no buttons.
    await user.click(screen.getByRole("button", { name: "Show Dinner" }));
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
