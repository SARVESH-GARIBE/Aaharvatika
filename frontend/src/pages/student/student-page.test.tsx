import type { StudentMealView } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, mockApi, ok } from "../../test/fake-api";
import { currentUrl, renderApp } from "../../test/render";

const RAVI = { memberships: [{ membershipId: "m1", messId: "a1", messName: "Annapurna Mess", displayName: "Ravi K" }] };
const LUNCH: StudentMealView = {
  date: "2027-01-05", mealTypeId: "lunch", name: "Lunch", note: null, dishes: [{ name: "Dal", description: null }, { name: "Rice", description: null }],
  startsAt: "2027-01-05T06:30:00.000Z", endsAt: "2027-01-05T09:00:00.000Z", state: "OPEN", changeUntil: "2027-01-05T04:30:00.000Z", canChange: true, canAsk: true,
  swaps: [{ id: "s1", name: "Paneer curry", left: 3 }, { id: "s2", name: "Curd rice", left: 0 }], addOns: [{ itemId: "roti", name: "Roti", unitPricePaise: 800 }], changes: [], feedback: null, canRate: false,
};
const EATEN: StudentMealView = { ...LUNCH, state: "DELIVERED", canChange: false, canAsk: false, canRate: true, swaps: [], addOns: [], changeUntil: null };

function world(meals: StudentMealView[], delivery: object | null = null) {
  const api = mockApi();
  api.on("GET", "/student/me", () => ok(RAVI));
  api.on("GET", "/student/messes/a1/meals", () => ok({ messName: "Annapurna Mess", timeZone: "Asia/Kolkata", businessDate: "2027-01-05", meals }));
  api.on("GET", "/student/messes/a1/delivery", () => ok({ delivery }));
  return api;
}

describe("the student's page", () => {
  it("shows today's meal and customises it: a free swap, a priced extra with its total, and a written request", async () => {
    const api = world([LUNCH]);
    api.on("POST", "/student/messes/a1/meals/customize", () => ok({ results: [{ label: "Paneer curry", outcome: "ACCEPTED", message: null }, { label: "Roti × 2", outcome: "REFUSED", message: "The price has changed." }, { label: "less spicy", outcome: "WAITING", message: null }] }));
    const { user } = renderApp("/student");
    const meal = within(await screen.findByRole("article", { name: /Lunch/ }));
    expect(meal.getByText("Dal, Rice")).toBeTruthy();
    await user.click(meal.getByRole("button", { name: "Customize" }));
    const dialog = within(await screen.findByRole("dialog"));
    const confirm = () => dialog.getByRole("button", { name: /^Confirm/ }) as HTMLButtonElement;
    expect(confirm().disabled).toBe(true);
    expect((dialog.getByRole("radio", { name: /Curd rice/ }) as HTMLInputElement).disabled).toBe(true);
    await user.click(dialog.getByRole("radio", { name: /Paneer curry/ }));
    await user.click(dialog.getByRole("button", { name: "More Roti" }));
    await user.click(dialog.getByRole("button", { name: "More Roti" }));
    expect(dialog.getByText("Adds ₹16.00 to your bill")).toBeTruthy();
    await user.type(dialog.getByLabelText("Anything else?"), "less spicy");
    await user.click(confirm());
    const outcome = within(await screen.findByRole("list", { name: "What happened" }));
    expect(outcome.getByText(/The price has changed/)).toBeTruthy();
    expect(outcome.getByText(/Sent to your mess/)).toBeTruthy();
    expect(api.callsTo("POST", "/student/messes/a1/meals/customize")[0]!.body).toEqual({ date: "2027-01-05", mealTypeId: "lunch", alternativeId: "s1", addOns: [{ itemId: "roti", quantity: 2, unitPricePaise: 800 }], request: "less spicy" });
  });

  it("cancels one's own change and shows the reason when the server refuses", async () => {
    const api = world([{ ...LUNCH, changes: [{ id: "c1", kind: "ADD_ON", status: "APPROVED", label: "Roti × 2", pricePaise: 1600, note: null, canCancel: true }] }]);
    api.on("DELETE", "/student/messes/a1/meals/changes/c1", () => ({ status: 409, body: { error: { code: "OVERRIDE_REASON_REQUIRED", message: "The deadline for that meal has passed.", requestId: "r" } } }));
    const { user } = renderApp("/student");
    expect(await screen.findByText(/₹16\.00/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Cancel Roti × 2" }));
    expect(await screen.findByText("The deadline for that meal has passed.")).toBeTruthy();
  });

  it("a delivered tiffin: confirm it and give feedback, but not change it", async () => {
    const api = world([EATEN], { stopId: "stop1", messName: "Annapurna Mess", studentFirstName: "Ravi", serviceDate: "2027-01-05", status: "DELIVERED", stopsAhead: null, partnerLocation: null, destination: null, eta: null, etaUnavailableReason: null, canConfirm: true, confirmedAt: null });
    api.on("POST", "/student/messes/a1/delivery/stop1/received", () => ok({ confirmed: true, alreadyConfirmed: false, confirmedAt: "2027-01-05T06:00:00.000Z" }));
    api.on("PUT", "/student/messes/a1/meals/feedback", () => ({ status: 204 }));
    const { user } = renderApp("/student");
    await user.click(await screen.findByRole("button", { name: "Yes, received" }));
    await waitFor(() => expect(api.callsTo("POST", "/student/messes/a1/delivery/stop1/received")).toHaveLength(1));
    expect(screen.queryByRole("button", { name: "Customize" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Give feedback" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect((dialog.getByRole("button", { name: "Send feedback" }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(dialog.getByRole("radio", { name: "4 of 5, Good" }));
    await user.type(dialog.getByLabelText("Comment (optional)"), "nice dal");
    await user.click(dialog.getByRole("button", { name: "Send feedback" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.callsTo("PUT", "/student/messes/a1/meals/feedback")[0]!.body).toEqual({ date: "2027-01-05", mealTypeId: "lunch", rating: 4, comment: "nice dal" });
  });
});

describe("the QR code on the wall", () => {
  it("names the mess, offers its WhatsApp, and opens that mess's page after signing in", async () => {
    let signedIn = false;
    const api = mockApi();
    api.on("GET", "/student/me", () => (signedIn ? ok(RAVI) : fail(401, "UNAUTHENTICATED")));
    api.on("GET", "/public/student-page/a1", () => ok({ messName: "Annapurna Mess", whatsappNumber: "+91 90000 00000", whatsappUrl: "https://wa.me/919000000000?text=LOGIN" }));
    api.on("POST", "/auth/student/login", () => ((signedIn = true), ok(RAVI)));
    const { user } = renderApp("/student?mess=a1");
    expect((await screen.findByRole("link", { name: "Get the code on WhatsApp" })).getAttribute("href")).toContain("text=LOGIN");
    expect(screen.getByText("Annapurna Mess")).toBeTruthy();
    await user.type(screen.getByLabelText("Registered mobile number"), "9876543210");
    await user.type(screen.getByLabelText("6-digit code"), "123456");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Welcome to Annapurna Mess")).toBeTruthy();
    expect(currentUrl()).toBe("/student?mess=a1");
  });

  it("says so when it belongs to a mess where the student is not enrolled", async () => {
    world([]);
    renderApp("/student?mess=other");
    expect(await screen.findByText("Not your mess")).toBeTruthy();
    expect(screen.getByText("Welcome to Annapurna Mess")).toBeTruthy();
  });
});

describe("the private link in the arrival message", () => {
  const TOKEN = "t".repeat(43);
  const open = (hash = `#${TOKEN}`) => renderApp({ pathname: "/student/open", hash } as never);
  it("opens the student's page and leaves no secret in the address or storage", async () => {
    const api = world([LUNCH]);
    api.on("POST", "/auth/student/link", () => ok({ ...RAVI, messId: "a1" }));
    open();
    expect(await screen.findByText("Welcome to Annapurna Mess")).toBeTruthy();
    expect(api.callsTo("POST", "/auth/student/link").map((c) => c.body)).toEqual([{ token: TOKEN }]);
    expect(currentUrl()).toBe("/student?mess=a1");
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain(TOKEN);
  });
  it.each([["LINK_EXPIRED", 410, "This link has expired"], ["NOT_FOUND", 404, "This link does not work"], ["STUDENT_LINK_NEEDS_CODE", 409, "Sign in with a code"]])("explains %s and offers the code sign-in", async (code, status, title) => {
    mockApi().on("POST", "/auth/student/link", () => fail(status, code));
    open();
    expect(await screen.findByText(title)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe("/student/sign-in");
  });
});
