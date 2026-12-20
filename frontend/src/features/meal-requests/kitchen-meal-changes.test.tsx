import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ok, signedIn } from "../../test/fake-api";
import { KitchenMealChanges } from "./KitchenMealChanges";

describe("the kitchen's approved meal changes", () => {
  it("lists what to cook differently and for whom", async () => {
    signedIn([]).on("GET", "/kitchen/meal-requests", ok({ today: "2026-12-20", items: [{ id: "r1", studentName: "Ravi", date: "2026-12-20", mealName: "Lunch", request: "Curd rice" }] }));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <KitchenMealChanges />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Curd rice")).toBeTruthy();
    expect(screen.getByText("Ravi · Lunch · Today")).toBeTruthy();
  });
});
