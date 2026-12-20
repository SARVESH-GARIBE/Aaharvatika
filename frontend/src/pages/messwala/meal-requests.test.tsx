import type { MealRequestListResponse } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { membership, MESS_A, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const base = `/messes/${MESS_A}`;
const data: MealRequestListResponse = {
  requests: [{ id: "q1", kind: "SPECIAL", status: "PENDING_APPROVAL", studentName: "Ravi Kumar", date: "2026-12-21", mealName: "Lunch", request: "No onion", note: null, createdAt: "2026-12-20T06:00:00.000Z" }],
  alternatives: [{ id: "a1", mealTypeId: "lunch", mealName: "Lunch", name: "Jain food", dailyLimit: 5 }],
};

describe("Meal requests", () => {
  it("approves a waiting request with a note and stops offering an option", async () => {
    const api = signedIn([membership({ role: "MESSWALA" })]);
    api.on("GET", `${base}/meal-types`, ok({ items: [] }));
    api.on("GET", `${base}/meal-requests`, ok(data));
    api.on("POST", `${base}/meal-requests/q1/decision`, ok(data));
    api.on("DELETE", `${base}/meal-alternatives/a1`, ok({}));
    const { user } = renderApp(`/m/${MESS_A}/meal-requests`);
    const card = await screen.findByRole("listitem", { name: "Ravi Kumar: No onion" });
    expect(card.textContent).toContain("Waiting for you");
    await user.type(within(card).getByRole("textbox"), "Fine today");
    await user.click(within(card).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(api.callsTo("POST", `${base}/meal-requests/q1/decision`).map((c) => c.body)).toEqual([{ approve: true, note: "Fine today" }]));
    expect(screen.getByRole("region", { name: "Pre-approved options" }).textContent).toContain("Jain food (at most 5 a day)");
    await user.click(screen.getByRole("button", { name: "Stop offering" }));
    await waitFor(() => expect(api.callsTo("DELETE", `${base}/meal-alternatives/a1`)).toHaveLength(1));
  });
});
