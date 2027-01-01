import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MESS_A, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

describe("the messwala's student page", () => {
  it("gives the wall QR code for this mess and shows what students said", async () => {
    const api = signedIn();
    api.on("GET", `/public/student-page/${MESS_A}`, ok({ messName: "Mess", whatsappNumber: null, whatsappUrl: null }));
    api.on("GET", `/messes/${MESS_A}/meal-feedback`, (call) =>
      ok(call.query["days"] === "30" ? { from: "2026-12-07", to: "2027-01-05", count: 0, average: null, meals: [], items: [] } : { from: "2026-12-30", to: "2027-01-05", count: 2, average: 3.5, meals: [{ mealName: "Lunch", count: 2, average: 3.5 }], items: [{ id: "f1", studentName: "Ravi K", date: "2027-01-05", mealName: "Lunch", rating: 2, comment: "too salty" }] }),
    );
    const { user } = renderApp(`/m/${MESS_A}/student-page`);
    expect(await screen.findByRole("img", { name: /QR code of the student page/ })).toBeTruthy();
    expect((screen.getByLabelText("Student page link") as HTMLInputElement).value).toBe(`${window.location.origin}/student?mess=${MESS_A}`);
    expect(await screen.findByText("Connect your WhatsApp number first")).toBeTruthy();
    expect(within(await screen.findByRole("list", { name: "Ratings" })).getByText("too salty")).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Period"), "30");
    expect(await screen.findByText(/No student has rated a meal/)).toBeTruthy();
  });
});
