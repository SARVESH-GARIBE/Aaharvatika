import type { TodayMealView, TodayResponse } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, membership, MESS_A, ok, signedIn, type FakeApi } from "../../test/fake-api";
import {
  BREAKFAST,
  C1,
  C2,
  collection,
  COLLECTION_API,
  collectionList,
  collectionPage,
  COLLECTIONS_API,
  collectionsPage,
  LUNCH,
  TODAY,
  VOID_API,
} from "../../test/meal-fixtures";
import { allMealTypes, MEAL_TYPES_ALL } from "../../test/publishing-fixtures";
import { currentUrl, renderApp, openSection } from "../../test/render";

/** The line above the list: counted and voided for the picked meal. */
const summary = () => screen.getByText((_, el) => el?.tagName === "P" && (el.textContent ?? "").includes("counted ·"));

const voided = { reason: "Scanned the wrong pass", voidedByName: "Asha", voidedAt: `${TODAY}T08:00:00.000Z` };

function setup(memberships = [membership()]): FakeApi {
  const api = signedIn(memberships);
  api.on("GET", MEAL_TYPES_ALL, ok(allMealTypes()));
  api.on("GET", COLLECTIONS_API, ok(collectionList([])));
  return api;
}

describe("messwala: meal collection history", () => {
  it("is in the main navigation, and lists today's collections (the server's today) with the mess's local times", async () => {
    const api = setup();
    api.on("GET", COLLECTIONS_API, ok(collectionList([collection(), collection({ id: C2, studentName: "Priya S", attempt: 2, collectedAt: `${TODAY}T07:20:00.000Z`, void: null }), collection({ id: "0190c011-0000-7000-8000-000000000003", studentName: "Meena", void: voided })])));
    const { user } = renderApp(`/m/${MESS_A}/students`);
    const nav = await screen.findByRole("navigation", { name: "Main" });
    await openSection(user, "Meals");
    await user.click(within(nav).getByRole("link", { name: "Meal collections" }));
    await waitFor(() => expect(currentUrl()).toBe(collectionsPage));

    expect(await screen.findByRole("heading", { name: "Meal collections", level: 1 })).toBeTruthy();
    const list = await screen.findByRole("region", { name: "Collections" });
    expect(api.callsTo("GET", COLLECTIONS_API)[0]?.query).toEqual({ date: TODAY });
    expect(summary().textContent).toBe("2 counted · 1 voided");
    expect(within(list).getByRole("heading", { name: /Lunch/ }).textContent).toBe("Lunch2 counted · 1 voided");
    // Earliest first, whatever order the server sent.
    const rows = within(list).getAllByRole("listitem").map((li) => li.textContent);
    expect(rows[0]).toMatch(/12:41.*Ravi Kumar.*Recorded by Kiran \(kitchen\).*Counts/);
    expect(rows[1]).toMatch(/12:41.*Meena.*Voided: Scanned the wrong pass.*Voided/);
    expect(rows[2]).toMatch(/12:50.*Priya S.*Counts.*Collected again \(#2\)/);
    expect(within(list).getByRole("link", { name: "Ravi Kumar" }).getAttribute("href")).toBe(collectionPage(C1));
    expect(within(list).getByRole("link", { name: "Open Ravi Kumar's collection" }).getAttribute("href")).toBe(collectionPage(C1));
    // A messwala sees names, never phone numbers, in this history.
    expect(list.textContent).not.toMatch(/\+91/);
  });

  it("picks a meal with the meal cards and a day with the day picker; both live in the address, and the day is read once", async () => {
    const api = setup();
    api.on("GET", COLLECTIONS_API, ok(collectionList([collection(), collection({ id: C2, studentName: "Asha P", mealTypeId: BREAKFAST, mealName: "Breakfast", collectedAt: `${TODAY}T02:30:00.000Z` })])));
    const { user } = renderApp(collectionsPage);
    const cards = await screen.findByRole("group", { name: "Meals" });
    await within(cards).findByText("Every meal of the day");
    const buttons = within(cards).getAllByRole("button");
    // The archived Dinner has no collections today, so it gets no card.
    expect(buttons.map((b) => b.textContent)).toEqual(["All meals2Every meal of the day", "Breakfast108:00", "Lunch112:41"]);
    expect(buttons[0]?.getAttribute("aria-pressed")).toBe("true");

    await user.click(buttons[2]!);
    await waitFor(() => expect(currentUrl()).toBe(`${collectionsPage}?meal=${LUNCH}`));
    expect(buttons[2]?.getAttribute("aria-pressed")).toBe("true");
    const list = screen.getByRole("region", { name: "Collections" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent?.match(/Ravi Kumar|Asha P/)?.[0])).toEqual(["Ravi Kumar"]);
    // The meal is picked here: the server is still asked for the whole day.
    expect(api.callsTo("GET", COLLECTIONS_API).every((c) => c.query.mealTypeId === undefined)).toBe(true);

    await user.click(screen.getByRole("button", { name: "Previous day" }));
    await waitFor(() => expect(currentUrl()).toBe(`${collectionsPage}?meal=${LUNCH}&date=2026-12-06`));
    await waitFor(() => expect(api.callsTo("GET", COLLECTIONS_API).at(-1)?.query).toEqual({ date: "2026-12-06" }));
    await user.click(screen.getByRole("button", { name: "Today" }));
    await waitFor(() => expect(currentUrl()).toBe(`${collectionsPage}?meal=${LUNCH}`));
  });

  it("narrows the list to counted, voided or recollected entries (in the address), or by a search on student or staff", async () => {
    const api = setup();
    api.on("GET", COLLECTIONS_API, ok(collectionList([collection(), collection({ id: C2, studentName: "Priya S", attempt: 2, collectedAt: `${TODAY}T07:20:00.000Z` }), collection({ id: "0190c011-0000-7000-8000-000000000003", studentName: "Meena", void: voided })])));
    const { user } = renderApp(collectionsPage);
    const list = await screen.findByRole("region", { name: "Collections" });
    // The first link of each row is the student's name.
    const names = () => within(screen.getByRole("region", { name: "Collections" })).getAllByRole("listitem").map((li) => li.querySelector("a")?.textContent);
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);

    const show = screen.getByRole("group", { name: "Show collections" });
    await user.click(within(show).getByRole("button", { name: "Voided" }));
    await waitFor(() => expect(currentUrl()).toBe(`${collectionsPage}?show=voided`));
    expect(names()).toEqual(["Meena"]);
    expect(summary().textContent).toBe("2 counted · 1 voided · 1 shown");
    await user.click(within(show).getByRole("button", { name: "Collected again" }));
    expect(names()).toEqual(["Priya S"]);
    await user.click(within(show).getByRole("button", { name: "All" }));
    await waitFor(() => expect(currentUrl()).toBe(collectionsPage));

    await user.type(screen.getByLabelText("Search collections"), "kiran");
    expect(names()).toHaveLength(3);
    await user.clear(screen.getByLabelText("Search collections"));
    await user.type(screen.getByLabelText("Search collections"), "nobody");
    expect(screen.getByText("No collections match these filters")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(within(await screen.findByRole("region", { name: "Collections" })).getAllByRole("listitem")).toHaveLength(3);
    expect(api.callsTo("GET", COLLECTIONS_API).every((c) => c.query.date === TODAY)).toBe(true);
  });

  it("today: shows the meal being served against what was expected, with a word on the other meals", async () => {
    const api = setup();
    const service = (phase: "IN_SERVICE" | "ENDED", start: string, end: string) => ({ phase, startsAt: `${TODAY}T${start}:00.000Z`, endsAt: `${TODAY}T${end}:00.000Z`, locksAt: `${TODAY}T${start}:00.000Z` });
    const counts = (collected: number, expectedTotal: number) => ({ basis: "CUTOFF_PASSED" as const, cutoffAt: null, scheduled: expectedTotal, skipped: 0, extraMeals: 0, guests: 0, expectedStudents: expectedTotal, expectedTotal, collected, remaining: expectedTotal - collected });
    const meal = (o: Partial<TodayMealView>): TodayMealView => ({ mealTypeId: LUNCH, name: "Lunch", closed: false, closure: null, menu: null, service: null, counts: counts(0, 0), items: [], cooking: { status: "NOT_STARTED", updatedAt: null, updatedByName: null }, ...o });
    const today: TodayResponse = {
      mess: { id: MESS_A, name: "Mess" },
      now: `${TODAY}T07:30:00.000Z`,
      businessDate: TODAY,
      timeZone: "Asia/Kolkata",
      date: TODAY,
      plansInUse: true,
      meals: [
        meal({ mealTypeId: BREAKFAST, name: "Breakfast", service: service("ENDED", "02:00", "04:00"), counts: counts(17, 42) }),
        meal({ mealTypeId: LUNCH, name: "Lunch", service: service("IN_SERVICE", "06:30", "09:00"), counts: counts(5, 42) }),
      ],
      attention: [],
    };
    api.on("GET", `/messes/${MESS_A}/today`, ok(today));
    api.on("GET", COLLECTIONS_API, ok(collectionList([collection()])));
    renderApp(collectionsPage);
    const banner = await screen.findByRole("region", { name: "Serving now" });
    expect(banner.textContent).toContain("Serving now · Lunch · 12:00–14:30");
    expect(banner.textContent).toContain("5 of 42 collected");
    expect(within(banner).getByRole("list", { name: "Other meals today" }).textContent).toBe("Breakfast · done · 17 of 42");
    const cards = screen.getByRole("group", { name: "Meals" });
    expect(await within(cards).findByText("Serving now · 12:41")).toBeTruthy();
    expect(within(cards).getByText("Done")).toBeTruthy();
  });

  it("another day: no serving-now banner, and Today's read is not asked for", async () => {
    const api = setup();
    renderApp(`${collectionsPage}?date=2026-12-05`);
    await screen.findByText(/No meal collections on/);
    expect(screen.queryByRole("region", { name: "Serving now" })).toBeNull();
    expect(api.callsTo("GET", `/messes/${MESS_A}/today`)).toHaveLength(0);
  });

  it("ignores a hand-edited date or meal that is not valid, falling back to today and all meals", async () => {
    const api = setup();
    renderApp(`${collectionsPage}?date=2026-02-30&meal=not-a-meal`);
    await screen.findByText(/No meal collections on/);
    expect(api.callsTo("GET", COLLECTIONS_API)[0]?.query).toEqual({ date: TODAY });
  });

  it("explains an empty day, and offers a retry when loading fails", async () => {
    const api = setup();
    api.on("GET", COLLECTIONS_API, fail(500, "INTERNAL_ERROR"));
    const { user } = renderApp(`${collectionsPage}?date=2026-12-05`);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load meal collections");
    expect(alert.textContent).toContain("Reference: req-123");
    api.on("GET", COLLECTIONS_API, ok(collectionList([], { date: "2026-12-05" })));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No meal collections on Sat, 5 Dec")).toBeTruthy();
  });

  it("is not offered to kitchen staff, who are sent to the Kitchen Staff Interface", async () => {
    const api = setup([membership({ role: "KITCHEN_STAFF" })]);
    api.on("GET", "/kitchen/published-menus", fail(500, "INTERNAL_ERROR"));
    renderApp(collectionsPage);
    await waitFor(() => expect(currentUrl()).toBe("/kitchen/menu"));
    expect(api.callsTo("GET", COLLECTIONS_API)).toHaveLength(0);
  });

  it("explains a mess that is not active yet, without asking the server", async () => {
    const api = setup([membership({ messStatus: "PENDING" })]);
    renderApp(collectionsPage);
    expect(await screen.findByText("This mess is not active yet")).toBeTruthy();
    expect(api.callsTo("GET", COLLECTIONS_API)).toHaveLength(0);
  });
});

describe("messwala: one collection, and voiding it", () => {
  it("shows the full record with a link to the exact menu version served", async () => {
    const api = setup();
    api.on("GET", COLLECTION_API(C1), ok(collection()));
    renderApp(collectionPage(C1));
    expect(await screen.findByRole("heading", { name: "Ravi Kumar", level: 1 })).toBeTruthy();
    const record = screen.getByRole("region", { name: "Collection record" });
    expect(record.textContent).toMatch(/Collected at7 Dec 2026, 12:41/);
    expect(record.textContent).toContain("Recorded byKiran (kitchen)");
    expect(record.textContent).toContain("First collection of this meal");
    expect(within(record).getByRole("link", { name: "Version 2" }).getAttribute("href")).toBe(`/m/${MESS_A}/menus/history/${TODAY}/${LUNCH}/2`);
    expect(screen.getByRole("link", { name: "Back to Meal collections" }).getAttribute("href")).toBe(`${collectionsPage}?date=${TODAY}`);
    expect(api.calls.some((c) => c.method !== "GET")).toBe(false);
  });

  it("voids with a mandatory reason and an explicit confirmation; the record stays and the void is shown", async () => {
    const api = setup();
    api.on("GET", COLLECTION_API(C1), ok(collection()));
    const after = collection({ void: voided });
    // Like the real server: from now on the collection is read back with its void.
    api.on("POST", VOID_API(C1), () => {
      api.on("GET", COLLECTION_API(C1), ok(after));
      return ok(after, 201);
    });
    const { user } = renderApp(collectionPage(C1));
    await user.click(await screen.findByRole("button", { name: "Void collection…" }));
    const dialog = await screen.findByRole("dialog", { name: "Void this collection?" });
    expect(dialog.textContent).toContain("stays in the history, marked as voided");
    expect(dialog.textContent).toContain("can collect this meal again with a new meal pass");

    // No reason, or too short: refused here, nothing sent.
    await user.click(within(dialog).getByRole("button", { name: "Void collection" }));
    expect(within(dialog).getByText("Give a reason of at least 3 characters")).toBeTruthy();
    await user.type(within(dialog).getByLabelText("Reason (required)"), "  ok ");
    await user.click(within(dialog).getByRole("button", { name: "Void collection" }));
    expect(api.callsTo("POST", VOID_API(C1))).toHaveLength(0);

    await user.clear(within(dialog).getByLabelText("Reason (required)"));
    await user.type(within(dialog).getByLabelText("Reason (required)"), "  Scanned the wrong pass ");
    await user.click(within(dialog).getByRole("button", { name: "Void collection" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.callsTo("POST", VOID_API(C1))[0]?.body).toEqual({ reason: "Scanned the wrong pass" });

    const voidBox = await screen.findByRole("region", { name: "Voided" });
    expect(voidBox.textContent).toContain("Scanned the wrong pass");
    expect(voidBox.textContent).toContain("Voided byAsha");
    expect(voidBox.textContent).toContain("The record above is kept unchanged");
    expect(screen.getByRole("region", { name: "Collection record" }).textContent).toContain("12:41");
    expect(screen.queryByRole("button", { name: "Void collection…" })).toBeNull();
    expect(await screen.findByText("Collection voided.")).toBeTruthy();
  });

  it("a collection someone already voided: nothing changes, and the recorded void is shown", async () => {
    const api = setup();
    api.on("GET", COLLECTION_API(C1), ok(collection()));
    api.on("POST", VOID_API(C1), fail(409, "ALREADY_VOIDED"));
    const { user } = renderApp(collectionPage(C1));
    await user.click(await screen.findByRole("button", { name: "Void collection…" }));
    api.on("GET", COLLECTION_API(C1), ok(collection({ void: { ...voided, voidedByName: "Ramesh" } })));
    await user.type(screen.getByLabelText("Reason (required)"), "Duplicate scan");
    await user.click(screen.getByRole("button", { name: "Void collection" }));
    expect(await screen.findByText(/had already been voided, so nothing was changed/)).toBeTruthy();
    expect((await screen.findByRole("region", { name: "Voided" })).textContent).toContain("Ramesh");
  });

  it("shows a refused void in the dialog and keeps the typed reason", async () => {
    const api = setup();
    api.on("GET", COLLECTION_API(C1), ok(collection()));
    api.on("POST", VOID_API(C1), fail(403, "FORBIDDEN"));
    const { user } = renderApp(collectionPage(C1));
    await user.click(await screen.findByRole("button", { name: "Void collection…" }));
    await user.type(screen.getByLabelText("Reason (required)"), "Wrong student");
    await user.click(screen.getByRole("button", { name: "Void collection" }));
    const dialog = screen.getByRole("dialog");
    expect((await within(dialog).findByRole("alert")).textContent).toContain("Only a messwala can view or void meal collections.");
    expect((within(dialog).getByLabelText("Reason (required)") as HTMLTextAreaElement).value).toBe("Wrong student");
    expect(api.callsTo("POST", VOID_API(C1))).toHaveLength(1);
  });

  it("a voided collection offers no void action; a recollection says so", async () => {
    const api = setup();
    api.on("GET", COLLECTION_API(C2), ok(collection({ id: C2, attempt: 2, void: voided, mealTypeId: BREAKFAST, mealName: "Breakfast" })));
    renderApp(collectionPage(C2));
    expect(await screen.findByRole("region", { name: "Voided" })).toBeTruthy();
    expect(screen.getByText("Collected again after a void (#2)")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Void collection/ })).toBeNull();
  });

  it("a collection of another mess (or none) is not found", async () => {
    const api = setup();
    api.on("GET", COLLECTION_API(C1), fail(404, "NOT_FOUND"));
    renderApp(collectionPage(C1));
    expect((await screen.findByRole("alert")).textContent).toContain("This collection was not found in this mess.");
  });
});
