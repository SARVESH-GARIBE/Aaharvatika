import type { ActivityEntry, ActivityResponse } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { membership, MESS_A, ok, S1, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";
import { actionLabel, detailText } from "./ActivityPage";

const URL = `/messes/${MESS_A}/activity`;
const entry = (o: Partial<ActivityEntry> = {}): ActivityEntry => ({
  id: "a1",
  at: "2026-12-10T06:30:00.000Z",
  action: "payment.recorded",
  actorName: "Asha",
  targetType: "payment",
  targetId: null,
  studentId: S1,
  studentName: "Ravi Kumar",
  details: { amountPaise: 150_000, method: "UPI" },
  ...o,
});
const page = (items: ActivityEntry[], nextCursor: string | null = null): ActivityResponse => ({ timeZone: "Asia/Kolkata", items, nextCursor });

describe("activity log", () => {
  it("lists who did what, links the student, pages older entries and filters by category", async () => {
    const api = signedIn();
    api.on("GET", URL, (call) =>
      ok(
        call.query["category"] === "closures"
          ? page([entry({ id: "c1", action: "closure.created", studentId: null, studentName: null, actorName: null, details: { reason: "Diwali" } })])
          : call.query["before"] === "cur1"
            ? page([entry({ id: "a2", action: "meal_collection.voided", details: { reason: "Wrong student" } })])
            : page([entry()], "cur1"),
      ),
    );
    const { user } = renderApp(`/m/${MESS_A}/activity`);
    const list = await screen.findByRole("list", { name: "Activity" });
    expect(list.textContent).toContain("Payment recorded");
    expect(list.textContent).toContain("by Asha");
    expect(list.textContent).toMatch(/Amount: ₹\s?1,500\.00Method: UPI/);
    expect(screen.getByLabelText("Entries on this page by kind").textContent).toBe("Billing and payments1");
    expect(within(list).getByRole("link", { name: "Ravi Kumar" }).getAttribute("href")).toBe(`/m/${MESS_A}/students/${S1}`);

    await user.click(screen.getByRole("button", { name: "Show older" }));
    expect(await within(list).findByText("Meal collection voided")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show older" })).toBeNull();

    await user.click(within(screen.getByRole("group", { name: "Show" })).getByRole("button", { name: "Closures and holidays" }));
    expect(await screen.findByText("Closure created")).toBeTruthy();
    expect(screen.getByText("by the system")).toBeTruthy();
    expect(screen.getByLabelText("Entries on this page by kind").textContent).toBe("Closures and holidays1");
    expect(api.callsTo("GET", URL).some((c) => c.query["category"] === "closures")).toBe(true);
  });

  it("is a messwala screen: kitchen staff get no link and no request is made", async () => {
    const api = signedIn([membership({ role: "KITCHEN_STAFF" })]);
    renderApp(`/m/${MESS_A}/activity`);
    await waitFor(() => expect(document.body.textContent).toMatch(/cannot see the activity log|Collect meals/));
    expect(api.callsTo("GET", URL)).toHaveLength(0);
    expect(screen.queryByRole("link", { name: "Activity" })).toBeNull();
  });

  it("formats actions and details", () => {
    expect(actionLabel("meal_collection.voided")).toBe("Meal collection voided");
    expect(detailText("startsOn", "2026-12-01")).toBe("Starts on: 2026-12-01");
    expect(detailText("late", true)).toBe("Late: yes");
  });
});
