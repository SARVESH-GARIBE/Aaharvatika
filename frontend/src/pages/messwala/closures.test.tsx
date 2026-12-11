import type { ClosureListResponse, MealClosureView, WeeklyOffView } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, membership, MESS_A, ok, signedIn } from "../../test/fake-api";
import { TODAY } from "../../test/menu-day-fixtures";
import { allMealTypes, MEAL_TYPES_ALL } from "../../test/publishing-fixtures";
import { currentUrl, renderApp } from "../../test/render";
import { LUNCH } from "../../test/template-fixtures";

const API = `/messes/${MESS_A}/closures`;
const PAGE = `/m/${MESS_A}/closures`;
const C1 = "0190c105-0000-7000-8000-000000000001";
const W1 = "0190c105-0000-7000-8000-0000000000a1";

const closure = (o: Partial<MealClosureView> = {}): MealClosureView => ({
  id: C1,
  date: "2026-12-25",
  mealTypeId: null,
  mealName: null,
  kind: "HOLIDAY",
  reason: "Christmas",
  createdByName: "Asha",
  createdAt: "2026-12-01T05:00:00.000Z",
  backdated: false,
  lifted: null,
  ...o,
});
const weeklyOff = (o: Partial<WeeklyOffView> = {}): WeeklyOffView => ({
  id: W1,
  weekday: 7,
  mealTypeId: null,
  mealName: null,
  effectiveFrom: "2026-12-13",
  effectiveUntil: null,
  reason: "Sunday off",
  createdByName: "Asha",
  createdAt: "2026-12-01T05:00:00.000Z",
  ...o,
});
const listOf = (o: Partial<ClosureListResponse> = {}): ClosureListResponse => ({
  timeZone: "Asia/Kolkata",
  businessDate: TODAY,
  from: "2026-11-06",
  to: "2027-04-06",
  closures: [closure(), closure({ id: "0190c105-0000-7000-8000-000000000002", date: "2026-12-05", kind: "EMERGENCY", mealTypeId: LUNCH, mealName: "Lunch", reason: "Gas leak", backdated: true })],
  weeklyOffs: [weeklyOff()],
  ...o,
});

function setup() {
  const api = signedIn();
  api.on("GET", API, ok(listOf()));
  api.on("GET", MEAL_TYPES_ALL, ok(allMealTypes()));
  return api;
}

describe("closures and holidays", () => {
  it("lists upcoming closures and weekly offs, with kind, scope and who recorded them (no past-31-days list)", async () => {
    setup();
    renderApp(PAGE);
    expect(await screen.findByRole("heading", { name: "Closures and holidays" })).toBeTruthy();
    const lists = await screen.findAllByRole("list", { name: "Closures" });
    expect(lists).toHaveLength(1);
    expect(lists[0]!.textContent).toMatch(/Whole day.*Holiday.*Christmas/);
    expect(screen.queryByText(/Gas leak/)).toBeNull(); // a past closure
    expect(screen.queryByRole("heading", { name: /Past 31 days/ })).toBeNull();
    expect(screen.getByRole("list", { name: "Weekly offs" }).textContent).toMatch(/Every Sunday.*Whole day.*Sunday off/);
    // Never a phone number or member list.
    expect(document.body.textContent).not.toMatch(/\+91/);
  });

  it("records a holiday for selected meals, validating first, and shows the billing treatment before saving", async () => {
    const api = setup();
    api.on("POST", API, ok({ closures: [closure({ mealTypeId: LUNCH, mealName: "Lunch" })] }, 201));
    const { user } = renderApp(PAGE);
    await user.click(await screen.findByRole("button", { name: "Close a day or meal" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/usual closure credit/)).toBeTruthy();
    await user.click(within(dialog).getByLabelText("Selected meals"));
    await user.click(within(dialog).getByRole("button", { name: "Record closure" }));
    expect(within(dialog).getByText("Give a reason (at least 3 characters)")).toBeTruthy();
    expect(within(dialog).getByText("Choose at least one meal")).toBeTruthy();
    expect(api.callsTo("POST", API)).toHaveLength(0);
    // Archived meal types are not offered.
    expect(within(dialog).queryByLabelText("Dinner")).toBeNull();
    await user.click(within(dialog).getByLabelText("Lunch"));
    await user.type(within(dialog).getByLabelText("Reason"), "Staff wedding");
    await user.click(within(dialog).getByRole("button", { name: "Record closure" }));
    await waitFor(() => expect(api.callsTo("POST", API)).toHaveLength(1));
    expect(api.callsTo("POST", API)[0]?.body).toEqual({ date: "2026-12-08", kind: "HOLIDAY", wholeDay: false, mealTypeIds: [LUNCH], reason: "Staff wedding" });
    expect(await screen.findByText("Closure recorded.")).toBeTruthy();
  });

  it("an emergency defaults to today, explains NO closure credit, and refusals are explained", async () => {
    const api = setup();
    api.on("POST", API, fail(409, "CYCLE_CLOSED"));
    const { user } = renderApp(PAGE);
    await user.click(await screen.findByRole("button", { name: "Close a day or meal" }));
    const dialog = await screen.findByRole("dialog");
    await user.selectOptions(within(dialog).getByLabelText("Kind"), "EMERGENCY");
    expect((within(dialog).getByLabelText("Date") as HTMLInputElement).value).toBe(TODAY);
    expect(within(dialog).getByText(/No closure credit is given to anyone/)).toBeTruthy();
    await user.clear(within(dialog).getByLabelText("Date"));
    await user.type(within(dialog).getByLabelText("Date"), "2026-12-09");
    await user.type(within(dialog).getByLabelText("Reason"), "Gas leak");
    await user.click(within(dialog).getByRole("button", { name: "Record closure" }));
    expect(within(dialog).getByText("An emergency closure is for today or an earlier day")).toBeTruthy();
    await user.clear(within(dialog).getByLabelText("Date"));
    await user.type(within(dialog).getByLabelText("Date"), "2026-11-20");
    await user.click(within(dialog).getByRole("button", { name: "Record closure" }));
    expect(await within(dialog).findByText(/month is closed/)).toBeTruthy();
    expect(api.callsTo("POST", API)[0]?.body).toMatchObject({ date: "2026-11-20", kind: "EMERGENCY", wholeDay: true });
  });

  it("lifts a closure with a reason, and ends a weekly off", async () => {
    const api = setup();
    api.on("POST", `${API}/${C1}/lift`, ok(closure({ lifted: { at: "x", byName: "Asha", reason: "Plans changed" } })));
    api.on("POST", `/messes/${MESS_A}/weekly-offs/${W1}/end`, ok(weeklyOff({ effectiveUntil: TODAY })));
    const { user } = renderApp(PAGE);
    const upcoming = (await screen.findAllByRole("list", { name: "Closures" }))[0]!;
    await user.click(within(upcoming).getByRole("button", { name: "Lift…" }));
    let dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Reason"), "Plans changed");
    await user.click(within(dialog).getByRole("button", { name: "Lift closure" }));
    await waitFor(() => expect(api.callsTo("POST", `${API}/${C1}/lift`)[0]?.body).toEqual({ reason: "Plans changed" }));

    await user.click(within(screen.getByRole("list", { name: "Weekly offs" })).getByRole("button", { name: "End…" }));
    dialog = await screen.findByRole("dialog");
    // It started after today: the earliest end is the day before it starts.
    expect((within(dialog).getByLabelText("Last day it applies") as HTMLInputElement).value).toBe("2026-12-12");
    await user.click(within(dialog).getByRole("button", { name: "End weekly off" }));
    await waitFor(() => expect(api.callsTo("POST", `/messes/${MESS_A}/weekly-offs/${W1}/end`)[0]?.body).toEqual({ effectiveUntil: "2026-12-12" }));
  });

  it("kitchen staff never reach it: they are sent to the kitchen screens, which have no closures link", async () => {
    const api = signedIn([membership({ role: "KITCHEN_STAFF" })]);
    renderApp(PAGE);
    await waitFor(() => expect(currentUrl()).toBe("/kitchen/menu"));
    expect(screen.queryByRole("link", { name: "Closures and holidays" })).toBeNull();
    expect(api.callsTo("GET", API)).toHaveLength(0);
  });

  it("a messwala finds it under Mess in the navigation", async () => {
    setup();
    const { user } = renderApp(`/m/${MESS_A}/closures`);
    const nav = await screen.findByRole("navigation", { name: "Main" });
    await user.click(within(nav).getByRole("link", { name: "Closures and holidays" }));
    expect(currentUrl()).toBe(PAGE);
  });
});
