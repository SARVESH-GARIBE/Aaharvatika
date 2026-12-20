import type { ManualPassOptionsResponse, ManualPassResponse, ShortageListResponse, ShortageView, TodayMealView, TodayResponse } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { detail, fail, listOf, membership, MESS_A, MESS_K, ok, signedIn, S1 } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const DAY = "2026-12-10";
const LIST = `/messes/${MESS_A}/students`;
const PASSES = `${LIST}/${S1}/meal-passes`;
const TOKEN = "AHV1.secret-opaque-token";

const option = (o: Partial<ManualPassOptionsResponse["meals"][number]> = {}) => ({
  date: DAY,
  mealTypeId: "lunch",
  mealName: "Lunch",
  startsAt: `${DAY}T06:30:00.000Z`,
  endsAt: `${DAY}T09:00:00.000Z`,
  livePass: null,
  collected: false,
  ...o,
});
const options = (o: Partial<ManualPassOptionsResponse> = {}): ManualPassOptionsResponse => ({ timeZone: "UTC", eligible: true, meals: [option()], ...o });
const issued = (o: Partial<ManualPassResponse> = {}): ManualPassResponse => ({
  passId: "p1",
  token: TOKEN,
  qr: { size: 21, rows: Array.from({ length: 21 }, (_, y) => (y % 2 ? "1".repeat(21) : "0".repeat(21))) },
  studentName: "Ravi Kumar",
  date: DAY,
  mealTypeId: "lunch",
  mealName: "Lunch",
  validFrom: `${DAY}T06:00:00.000Z`,
  validUntil: `${DAY}T09:30:00.000Z`,
  replaced: 0,
  ...o,
});

function student(opts: ManualPassOptionsResponse, role: "MESSWALA" = "MESSWALA") {
  const api = signedIn([membership({ role })]);
  api.on("GET", LIST, ok(listOf([])));
  api.on("GET", `${LIST}/${S1}`, ok(detail()));
  api.on("GET", `${LIST}/${S1}/whatsapp`, ok({ state: "NOT_INVITED", confirmedAt: null, optedOutAt: null, invite: null, consents: [], messages: [], deliveryEnabled: false }));
  api.on("GET", `${PASSES}/open`, ok(opts));
  return api;
}

afterEach(() => vi.restoreAllMocks());

describe("manual meal pass on the student page", () => {
  it("shows the pass as a QR code with print, without WhatsApp; the token is sent nowhere but the screen", async () => {
    const api = student(options());
    api.on("POST", PASSES, ok(issued(), 201));
    const print = vi.spyOn(window, "print").mockImplementation(() => undefined);
    const { user } = renderApp(`/m/${MESS_A}/students/${S1}`);
    const panel = await screen.findByRole("region", { name: "Meal pass" });
    expect(await within(panel).findByRole("heading", { name: "Meal pass" })).toBeTruthy();
    await user.click(await within(panel).findByRole("button", { name: "Show pass" }));
    const card = await within(panel).findByRole("region", { name: "Meal pass to show" });
    expect(within(card).getByRole("img", { name: "Meal pass QR code for Ravi Kumar" }).querySelector("path")?.getAttribute("d")).toMatch(/^M4 5h1v1h-1z/);
    expect(card.textContent).toContain("Valid 06:00 – 09:30. Works once.");
    expect(within(card).getByLabelText("Pass code for typing").textContent).toBe(TOKEN);
    expect(api.callsTo("POST", PASSES)[0]?.body).toEqual({ date: DAY, mealTypeId: "lunch", replace: false });
    // The token is in no URL or query.
    expect(api.calls.some((c) => c.path.includes(TOKEN) || JSON.stringify(c.query).includes(TOKEN))).toBe(false);
    await user.click(within(card).getByRole("button", { name: "Print" }));
    expect(print).toHaveBeenCalledTimes(1);
    await user.click(within(card).getByRole("button", { name: "Hide pass" }));
    expect(screen.queryByText(TOKEN)).toBeNull();
  });

  it("never replaces a working pass without confirming, and explains refusals", async () => {
    const api = student(options({ meals: [option({ livePass: { issuedAt: `${DAY}T06:10:00.000Z`, channel: "WHATSAPP" } })] }));
    api.on("POST", PASSES, ok(issued({ replaced: 1 }), 201));
    const { user } = renderApp(`/m/${MESS_A}/students/${S1}`);
    const panel = await screen.findByRole("region", { name: "Meal pass" });
    expect(await within(panel).findByText("A pass issued over WhatsApp at 06:10 still works.")).toBeTruthy();
    expect(within(panel).queryByRole("button", { name: "Show pass" })).toBeNull();
    await user.click(within(panel).getByRole("button", { name: "Replace pass" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("The earlier pass stops working immediately, including one sent on WhatsApp.");
    expect(api.callsTo("POST", PASSES)).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Replace pass" }));
    expect(await within(panel).findByText("The earlier pass no longer works.")).toBeTruthy();
    expect(api.callsTo("POST", PASSES)[0]?.body).toMatchObject({ replace: true });
  });

  it("shows server refusals and the no-meal-open state", async () => {
    const api = student(options());
    api.on("POST", PASSES, fail(409, "NOT_SUBSCRIBED"));
    const { user } = renderApp(`/m/${MESS_A}/students/${S1}`);
    const panel = await screen.findByRole("region", { name: "Meal pass" });
    await user.click(await within(panel).findByRole("button", { name: "Show pass" }));
    expect(await within(panel).findByText("No meal plan or extra-meal order covers this meal for the student.")).toBeTruthy();
  });

  it("says when no meal is open", async () => {
    student(options({ meals: [] }));
    renderApp(`/m/${MESS_A}/students/${S1}`);
    const panel = await screen.findByRole("region", { name: "Meal pass" });
    expect(await within(panel).findByText(/No meal open now/)).toBeTruthy();
  });
});

const meal = (o: Partial<TodayMealView> & { name: string }): TodayMealView => ({
  mealTypeId: o.name,
  closed: false,
  closure: null,
  menu: { version: 1, note: null, items: [{ id: "i1", name: "Dal", description: null, note: null }, { id: "i2", name: "Rice", description: null, note: null }] },
  service: { phase: "IN_SERVICE", startsAt: `${DAY}T06:30:00.000Z`, endsAt: `${DAY}T09:00:00.000Z`, locksAt: `${DAY}T06:00:00.000Z` },
  counts: { basis: "CUTOFF_PASSED", cutoffAt: null, scheduled: 4, skipped: 0, extraMeals: 0, guests: 0, expectedStudents: 4, expectedTotal: 4, collected: 1, remaining: 3 },
  items: [],
  cooking: { status: "NOT_STARTED", updatedAt: null, updatedByName: null },
  ...o,
});
const kitchenToday = (): TodayResponse => ({
  mess: { id: MESS_K, name: "Kitchen Mess" },
  now: `${DAY}T07:00:00.000Z`,
  businessDate: DAY,
  timeZone: "UTC",
  date: DAY,
  plansInUse: true,
  meals: [meal({ name: "Lunch" }), meal({ name: "Dinner", service: { phase: "ENDED", startsAt: `${DAY}T13:30:00.000Z`, endsAt: `${DAY}T16:00:00.000Z`, locksAt: `${DAY}T13:00:00.000Z` } })],
  attention: [],
});
const shortage = (o: Partial<ShortageView> = {}): ShortageView => ({
  id: "s1",
  date: DAY,
  mealTypeId: "Lunch",
  mealName: "Lunch",
  itemNames: ["Dal"],
  status: "REPORTED",
  reportedByName: "Kitchen",
  reportedAt: `${DAY}T07:00:00.000Z`,
  decidedByName: null,
  decidedAt: null,
  targetCount: null,
  notices: null,
  ...o,
});
const shortages = (items: ShortageView[]): ShortageListResponse => ({ deliveryEnabled: true, date: DAY, timeZone: "UTC", items });

describe("shortages", () => {
  it("kitchen reports from Today: only open meals, ticked published items, through the kitchen route", async () => {
    const api = signedIn([membership({ messId: MESS_K, messName: "Kitchen Mess", role: "KITCHEN_STAFF" })]);
    api.on("GET", "/kitchen/today", ok(kitchenToday()));
    api.on("GET", "/kitchen/shortages", ok(shortages([])));
    api.on("POST", "/kitchen/shortages", ok(shortage(), 201));
    const { user } = renderApp("/kitchen/today");
    const section = await screen.findByRole("region", { name: "Shortages" });
    await user.click(within(section).getByRole("button", { name: "Report shortage" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getAllByRole("radio").map((r) => r.closest("label")?.textContent)).toEqual(["Lunch"]); // Dinner is over
    api.on("GET", "/kitchen/shortages", ok(shortages([shortage()])));
    await user.click(within(dialog).getByRole("checkbox", { name: "Dal" }));
    await user.click(within(dialog).getByRole("button", { name: "Report shortage" }));
    expect(await within(section).findByText("Lunch: Dal")).toBeTruthy();
    expect(within(section).getByText("Waiting for messwala")).toBeTruthy();
    expect(api.callsTo("POST", "/kitchen/shortages")[0]?.body).toEqual({ mealTypeId: "Lunch", itemNames: ["Dal"] });
    expect(api.calls.some((c) => c.path.startsWith("/messes/"))).toBe(false);
  });

  it("messwala authorizes after confirming, and sees delivery counts without calling sent delivered", async () => {
    const api = signedIn();
    const URL = `/messes/${MESS_A}/shortages`;
    api.on("GET", URL, ok(shortages([shortage()])));
    api.on("POST", `${URL}/s1/authorize`, ok(shortage({ status: "AUTHORIZED", targetCount: 3 })));
    const { user } = renderApp(`/m/${MESS_A}/shortages`);
    const item = await screen.findByRole("listitem", { name: "Lunch: Dal" });
    await user.click(within(item).getByRole("button", { name: "Notify students" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Only students who opted in to WhatsApp, are expected for this meal and have not collected it are told.");
    const counts = { QUEUED: 0, SENDING: 0, SENT: 2, DELIVERED: 0, READ: 0, FAILED: 0, UNCERTAIN: 0, CANCELLED: 1, TEMPLATE_REQUIRED: 0 };
    api.on("GET", URL, ok(shortages([shortage({ status: "AUTHORIZED", targetCount: 3, decidedByName: "Boss", notices: counts })])));
    await user.click(within(dialog).getByRole("button", { name: "Notify students" }));
    await waitFor(() => expect(api.callsTo("POST", `${URL}/s1/authorize`)).toHaveLength(1));
    const delivery = await screen.findByRole("list", { name: "Notice delivery" });
    expect(delivery.textContent).toContain("Sent (not yet confirmed delivered): 2");
    expect(delivery.textContent).toContain("Not sent: 1");
    expect(delivery.textContent).not.toContain("Delivered:");
  });

  it("is not available to kitchen staff on the mess side", async () => {
    signedIn([membership({ role: "KITCHEN_STAFF" })]);
    renderApp(`/m/${MESS_A}/shortages`);
    await waitFor(() => expect(document.body.textContent).not.toContain("Notify students"));
  });
});
