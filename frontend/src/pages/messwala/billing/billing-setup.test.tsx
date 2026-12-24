import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, ok } from "../../../test/fake-api";
import { adjustment, B, billingApi, item, LUNCH, page, plan, PLAN, PLAN_V1, RAVI, subscription, THALI, TODAY } from "../../../test/billing-fixtures";
import { BREAKFAST } from "../../../test/publishing-fixtures";
import { currentUrl, renderApp } from "../../../test/render";

describe("meal adjustments", () => {
  it("records a skip; when the SERVER says the cutoff has passed, asks for an override reason and sends it", async () => {
    const api = billingApi();
    let tries = 0;
    api.on("POST", `${B}/meal-adjustments`, () => {
      tries += 1;
      return tries === 1 ? fail(409, "OVERRIDE_REASON_REQUIRED", { cutoffAt: "2026-12-07T04:30:00.000Z" }) : ok(adjustment({ timeliness: "LATE_OVERRIDE", overrideReason: "Phoned at 9:30" }), 201);
    });
    const { user } = renderApp(page("/adjustments"));
    expect(await screen.findByText("No meal adjustments in December 2026")).toBeTruthy();
    expect(api.callsTo("GET", `${B}/meal-adjustments`)[0]?.query).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    await user.click(screen.getByRole("button", { name: "Record adjustment" }));
    const dialog = await screen.findByRole("dialog", { name: "Record a meal adjustment" });
    expect(dialog.textContent).toContain("only if the meal is not collected");
    await user.selectOptions(within(dialog).getByLabelText("Meal"), LUNCH);
    await user.click(within(dialog).getByRole("button", { name: "Record adjustment" }));
    expect(await within(dialog).findByText("The cutoff for this meal has passed")).toBeTruthy();
    expect(api.callsTo("POST", `${B}/meal-adjustments`)[0]?.body).toEqual({
      memberId: RAVI,
      kind: "SKIP",
      date: TODAY,
      mealTypeId: LUNCH,
      itemId: null,
      quantity: 1,
      requestedVia: "IN_PERSON",
      requestedAt: null,
      overrideReason: null,
    });
    await user.click(within(dialog).getByRole("button", { name: "Record late, with override" }));
    expect(within(dialog).getByText("Give the reason for recording this after the cutoff")).toBeTruthy();
    expect(api.callsTo("POST", `${B}/meal-adjustments`)).toHaveLength(1);
    await user.type(within(dialog).getByLabelText("Override reason (required)"), "Phoned at 9:30");
    await user.click(within(dialog).getByRole("button", { name: "Record late, with override" }));
    expect(await screen.findByText("Skip recorded (late, with override).")).toBeTruthy();
    expect(api.callsTo("POST", `${B}/meal-adjustments`)[1]?.body).toMatchObject({ overrideReason: "Phoned at 9:30" });
  });

  it("orders need a matching item: portion items for extra units, meal items for guests; the copied price is shown", async () => {
    const api = billingApi();
    api.on("POST", `${B}/meal-adjustments`, fail(409, "GUEST_MEAL_TOO_EARLY", { servedUntil: "2026-12-07T09:00:00.000Z" }));
    const { user } = renderApp(page("/adjustments"));
    await user.click(await screen.findByRole("button", { name: "Record adjustment" }));
    const dialog = await screen.findByRole("dialog", { name: "Record a meal adjustment" });
    await user.selectOptions(within(dialog).getByLabelText("Meal"), LUNCH);
    await user.selectOptions(within(dialog).getByLabelText("Kind"), "EXTRA_ITEM");
    expect((within(dialog).getByLabelText("Item") as HTMLSelectElement).textContent).toBe("Roti");
    expect(dialog.textContent).toContain("Price per unit now: ₹8.00");
    expect(dialog.textContent).toContain("even if the meal is not served or collected");
    await user.selectOptions(within(dialog).getByLabelText("Kind"), "GUEST_MEAL");
    expect((within(dialog).getByLabelText("Item") as HTMLSelectElement).textContent).toBe("Guest thali");
    expect(dialog.textContent).toContain("Always charged; cannot be cancelled.");
    await user.clear(within(dialog).getByLabelText("Guests"));
    await user.type(within(dialog).getByLabelText("Guests"), "2");
    await user.click(within(dialog).getByRole("button", { name: "Record adjustment" }));
    expect(await within(dialog).findByText("Guest meals are recorded after the meal has been served.")).toBeTruthy();
    expect(api.callsTo("POST", `${B}/meal-adjustments`)[0]?.body).toMatchObject({ kind: "GUEST_MEAL", itemId: THALI, quantity: 2 });
    // Breakfast has no matching item.
    await user.selectOptions(within(dialog).getByLabelText("Meal"), BREAKFAST);
    expect((within(dialog).getByLabelText("Item") as HTMLSelectElement).textContent).toBe("No matching item");
  });

  it("history shows timeliness and late cancellations that keep the charge; guest meals have no cancel action", async () => {
    const api = billingApi();
    api.on(
      "GET",
      `${B}/meal-adjustments`,
      ok({
        timeZone: "Asia/Kolkata",
        from: "2026-12-01",
        to: "2026-12-31",
        items: [
          adjustment(),
          adjustment({ id: "a2", kind: "EXTRA_ITEM", itemName: "Roti", unitPricePaise: 800, quantity: 2, cancellation: { cancelledAt: "2026-12-09T06:00:00.000Z", cancelledByName: "Asha", reason: null, timeliness: "LATE_OVERRIDE", overrideReason: "Wrong student", chargeRetained: true } }),
          adjustment({ id: "a3", kind: "GUEST_MEAL", itemName: "Guest thali", unitPricePaise: 7_000, timeliness: "AFTER_SERVICE" }),
        ],
      }),
    );
    api.on("POST", /\/meal-adjustments\/.*\/cancel$/, () => fail(409, "OVERRIDE_REASON_REQUIRED"));
    const { user } = renderApp(page("/adjustments"));
    const list = await screen.findByRole("list", { name: "Meal adjustments" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows[0]?.textContent).toMatch(/Skip.*Ravi Kumar.*Lunch.*On time.*Cancel…/);
    expect(rows[1]?.textContent).toMatch(/Extra item.*× 2.*Roti.*₹8\.00 per unit.*Cancelled late — still charged/);
    expect(rows[2]?.textContent).toMatch(/Guest meal.*After service/);
    expect(within(rows[2] as HTMLElement).queryByRole("button")).toBeNull();

    await user.click(within(rows[0] as HTMLElement).getByRole("button", { name: "Cancel…" }));
    const dialog = await screen.findByRole("dialog", { name: "Cancel this skip?" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel adjustment" }));
    expect(await within(dialog).findByLabelText("Override reason (required)")).toBeTruthy();
    expect(api.calls.find((c) => c.path.endsWith("/cancel"))?.body).toEqual({ reason: null, overrideReason: null });
  });

  it("month filter lives in the address", async () => {
    const api = billingApi();
    renderApp(page("/adjustments?month=2026-11"));
    await screen.findByText("No meal adjustments in November 2026");
    expect(api.callsTo("GET", `${B}/meal-adjustments`)[0]?.query).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(currentUrl()).toBe(page("/adjustments?month=2026-11"));
  });
});

describe("plans, items and policy", () => {
  it("creates a plan: rupees become paise, weekdays per meal; validation before sending; the server's rate check is explained", async () => {
    const api = billingApi();
    api.on("POST", `${B}/plans`, fail(422, "PLAN_RATES_EXCEED_PRICE"));
    const { user } = renderApp(page("/plans"));
    expect((await screen.findByRole("list", { name: "Plans" })).textContent).toMatch(/v1Full tiffin₹3,000\.00a month.*Lunch.*Every day.*₹50\.00 a meal.*1 current subscriber/);
    await user.click(screen.getByRole("button", { name: "New plan" }));
    const dialog = await screen.findByRole("dialog", { name: "New plan" });
    await user.click(within(dialog).getByRole("button", { name: "Create plan" }));
    expect(within(dialog).getByText("Enter the monthly price in rupees")).toBeTruthy();
    expect(within(dialog).getByText("Choose at least one meal")).toBeTruthy();
    await user.type(within(dialog).getByLabelText("Plan name"), "Lunch only");
    await user.type(within(dialog).getByLabelText("Monthly price (₹)"), "1600");
    await user.click(within(dialog).getByRole("checkbox", { name: "Lunch" }));
    await user.type(within(dialog).getByLabelText("Lunch rate per meal (₹)"), "50");
    await user.click(within(within(dialog).getByRole("group", { name: "Lunch weekdays" })).getByRole("checkbox", { name: "Sun" }));
    await user.click(within(dialog).getByRole("button", { name: "Create plan" }));
    expect(await within(dialog).findByText(/The meal rates add up to more than the monthly price/)).toBeTruthy();
    expect(api.callsTo("POST", `${B}/plans`)[0]?.body).toEqual({ name: "Lunch only", pricePaise: 160_000, meals: [{ mealTypeId: LUNCH, ratePaise: 5_000, weekdays: [1, 2, 3, 4, 5, 6] }] });
  });

  it("a new price is a new version (expected version sent); the month's fee breakdown comes from the server", async () => {
    const api = billingApi();
    api.on("GET", `${B}/plans/${PLAN}`, ok({ ...plan(), versions: [plan().currentVersion] }));
    api.on("GET", `${B}/policy`, ok({ timeZone: "Asia/Kolkata", businessDate: TODAY, current: null, upcoming: [], history: [], defaults: { skipCreditBps: 5000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG", feeTiming: "PREPAID" } }));
    api.on("GET", `${B}/plans/${PLAN}/versions/1/breakdown`, ok({ planVersionId: PLAN_V1, month: "2026-12", pricePaise: 300_000, scheduledMeals: 31, mealPartPaise: 155_000, fixedPartPaise: 145_000, meals: [] }));
    api.on("POST", `${B}/plans/${PLAN}/versions`, fail(409, "PLAN_VERSION_CHANGED"));
    const { user } = renderApp(page(`/plans/${PLAN}`));
    const fee = await screen.findByRole("region", { name: "Fee in December 2026" });
    await waitFor(() => expect(fee.textContent).toMatch(/Scheduled meals31Meal part₹1,550\.00Fixed part₹1,450\.00Monthly fee₹3,000\.00/));
    expect(api.callsTo("GET", `${B}/plans/${PLAN}/versions/1/breakdown`)[0]?.query).toEqual({ month: "2026-12" });
    await user.click(screen.getByRole("button", { name: "New price…" }));
    const dialog = await screen.findByRole("dialog", { name: "New price for “Full tiffin”" });
    expect((within(dialog).getByLabelText("Monthly price (₹)") as HTMLInputElement).value).toBe("3000.00");
    await user.clear(within(dialog).getByLabelText("Monthly price (₹)"));
    await user.type(within(dialog).getByLabelText("Monthly price (₹)"), "3200");
    await user.click(within(dialog).getByRole("button", { name: "Save new version" }));
    expect(await within(dialog).findByText("Someone changed this plan meanwhile. Reload it and make your change again.")).toBeTruthy();
    expect(api.callsTo("POST", `${B}/plans/${PLAN}/versions`)[0]?.body).toEqual({ expectedVersion: 1, pricePaise: 320_000, meals: [{ mealTypeId: LUNCH, ratePaise: 5_000, weekdays: [1, 2, 3, 4, 5, 6, 7] }] });
  });

  it("items: portion vs meal, reduction credit, archive", async () => {
    const api = billingApi();
    api.on("POST", `${B}/items/${item().id}/archive`, ok({ ...item(), archivedAt: "2026-12-07T05:00:00.000Z", versions: [] }));
    const { user } = renderApp(page("/items"));
    const list = await screen.findByRole("list", { name: "Items" });
    expect(list.textContent).toMatch(/Roti.*Portion.*₹8\.00 per unit · credit ₹5\.00 per unit less.*Lunch/);
    expect(list.textContent).toMatch(/Guest thali.*Meal.*₹70\.00 per unit/);
    await user.click(within(list).getAllByRole("button", { name: "Archive" })[0] as HTMLElement);
    expect(await screen.findByText("Item archived.")).toBeTruthy();
    expect(api.callsTo("POST", `${B}/items/${item().id}/archive`)).toHaveLength(1);
  });

  it("policy: shows what is in effect and saves a new one from a later month", async () => {
    const api = billingApi();
    const current = { id: "p1", effectiveFrom: "2026-12-01", skipCreditBps: 5000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG" as const, feeTiming: "PREPAID" as const, createdAt: "2026-11-30T00:00:00.000Z", createdByName: "Asha" };
    const response = { timeZone: "Asia/Kolkata", businessDate: TODAY, current, upcoming: [], history: [current], defaults: { skipCreditBps: 5000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG", feeTiming: "PREPAID" } };
    api.on("GET", `${B}/policy`, ok(response));
    api.on("POST", `${B}/policy`, ok(response, 201));
    const { user } = renderApp(page("/policy"));
    const now = await screen.findByRole("region", { name: "In effect today" });
    expect(now.textContent).toMatch(/Skip credit50% of the meal rate.*Closure credit100%.*Skip cutoff120 minutes.*Listed for review/);
    await user.click(screen.getByRole("button", { name: "New policy…" }));
    const dialog = await screen.findByRole("dialog", { name: "New billing policy" });
    expect((within(dialog).getByLabelText("Takes effect from (month)") as HTMLInputElement).value).toBe("2027-01");
    await user.clear(within(dialog).getByLabelText("Skip credit (% of the meal rate)"));
    await user.type(within(dialog).getByLabelText("Skip credit (% of the meal rate)"), "40");
    await user.click(within(dialog).getByRole("button", { name: "Save policy" }));
    expect(await screen.findByText("Policy saved.")).toBeTruthy();
    expect(api.callsTo("POST", `${B}/policy`)[0]?.body).toEqual({ effectiveFrom: "2027-01-01", skipCreditBps: 4000, closureCreditBps: 10000, skipCutoffMinutes: 120, uncoveredCollections: "FLAG", feeTiming: "PREPAID" });
  });
});

describe("subscriptions", () => {
  it("lists current plans by student with history and effective dates; 'all' includes ended ones", async () => {
    const api = billingApi();
    api.on("GET", `${B}/subscriptions`, (call) =>
      ok({
        businessDate: TODAY,
        subscriptions: call.query["status"] === "all" ? [subscription(), subscription({ id: "s0", status: "ENDED", startsOn: "2026-11-01", endsOn: "2026-11-30", itemChanges: [] })] : [subscription()],
      }),
    );
    const { user } = renderApp(page("/subscriptions"));
    const list = await screen.findByRole("list", { name: "Subscriptions" });
    expect(list.textContent).toMatch(/Ravi Kumar.*Tue, 1 Dec → ongoing.*Full tiffin · ₹3,000\.00\/mo.*Active/);
    await user.click(screen.getByRole("button", { name: "All history" }));
    await waitFor(() => expect(screen.getByRole("list", { name: "Subscriptions" }).textContent).toContain("Ended"));
    expect(api.callsTo("GET", `${B}/subscriptions`).at(-1)?.query).toEqual({ status: "all" });
  });
});

describe("billing redesign: filters and shortcuts", () => {
  it("subscriptions: the 'No plan today' tile lists students without a plan, each with Assign plan", async () => {
    billingApi();
    const { user } = renderApp(page("/subscriptions"));
    const tiles = await screen.findByRole("group", { name: "Filter subscriptions" });
    await waitFor(() => expect(within(tiles).getByRole("button", { name: /No plan today/ }).textContent).toContain("2"));
    await user.click(within(tiles).getByRole("button", { name: /No plan today/ }));
    await waitFor(() => expect(currentUrl()).toBe(`${page("/subscriptions")}?view=noplan`));
    const list = screen.getByRole("list", { name: "Students without a plan" });
    expect(list.textContent).toMatch(/Priya Sharma.*Kiran Patil/);
    await user.click(within(list).getAllByRole("button", { name: "Assign plan" })[0] as HTMLElement);
    expect(await screen.findByRole("dialog", { name: "Assign a plan — Priya Sharma" })).toBeTruthy();
  });

  it("meal adjustments: kind tiles count and filter, the month steps in the address", async () => {
    const api = billingApi();
    api.on("GET", `${B}/meal-adjustments`, ok({ timeZone: "Asia/Kolkata", from: "2026-12-01", to: "2026-12-31", items: [adjustment(), adjustment({ id: "a2", kind: "EXTRA_ITEM", itemName: "Roti", unitPricePaise: 800, quantity: 2 })] }));
    const { user } = renderApp(page("/adjustments"));
    const tiles = await screen.findByRole("group", { name: "Filter by kind" });
    await waitFor(() => expect(within(tiles).getByRole("button", { name: /Extra item/ }).textContent).toMatch(/1₹16\.00 to charge/));
    await user.click(within(tiles).getByRole("button", { name: /Extra item/ }));
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Meal adjustments" })).getAllByRole("listitem")).toHaveLength(1));
    expect(screen.getByRole("list", { name: "Meal adjustments" }).textContent).toMatch(/Extra item.*\+₹16\.00/);
    expect(currentUrl()).toContain("kind=EXTRA_ITEM");
    await user.click(screen.getByRole("button", { name: "Previous month" }));
    await waitFor(() => expect(currentUrl()).toContain("month=2026-11"));
  });

  it("plans and items share one screen with a switch", async () => {
    billingApi();
    const { user } = renderApp(page("/plans"));
    await screen.findByRole("list", { name: "Plans" });
    await user.click(screen.getByRole("button", { name: "Items" }));
    await waitFor(() => expect(currentUrl()).toBe(page("/items")));
    expect(await screen.findByRole("list", { name: "Items" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "New item" })).toBeTruthy();
  });

  it("a plan card offers a new price without leaving the list", async () => {
    billingApi();
    const { user } = renderApp(page("/plans"));
    const list = await screen.findByRole("list", { name: "Plans" });
    await user.click(within(list).getByRole("button", { name: "New price…" }));
    expect(await screen.findByRole("dialog", { name: "New price for “Full tiffin”" })).toBeTruthy();
  });
});
