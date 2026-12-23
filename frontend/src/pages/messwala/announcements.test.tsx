import type { AnnouncementPreviewResponse, RecipientGroup, ShortageReportView } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, membership, MESS_A, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const base = `/messes/${MESS_A}`;
const counts = (o: Partial<Record<RecipientGroup, number>>): Record<RecipientGroup, number> => ({
  SEND: 0, REVIEW: 0, COLLECTED: 0, SKIPPED: 0, NOT_ENTITLED: 0, NO_PLAN: 0, MEAL_CANCELLED: 0, OPTED_OUT: 0, NO_WHATSAPP: 0, ...o,
});
const preview: AnnouncementPreviewResponse = {
  deliveryEnabled: true,
  activeStudents: 3,
  counts: counts({ SEND: 1, COLLECTED: 1, REVIEW: 1 }),
  students: [
    { memberId: "1", studentName: "Ravi Kumar", group: "SEND" },
    { memberId: "2", studentName: "Priya Sharma", group: "COLLECTED" },
    { memberId: "3", studentName: "Asha Rao", group: "REVIEW" },
  ],
  messageText: "Annapurna Mess: Dal has run out.",
  warnings: [],
  plansConfigured: true,
  mealClosed: false,
  templateConfigured: false,
  outsideWindow: 0,
  digest: "d".repeat(64),
};

function owner() {
  const api = signedIn([membership({ role: "MESSWALA" })]);
  api.on("GET", `${base}/meal-types`, ok({ items: [] }));
  api.on("GET", `${base}/announcements`, ok({ deliveryEnabled: true, items: [] }));
  return api;
}

describe("Notify students", () => {
  it("shows who is included and excluded, sends only after confirmation, and drops a stale list", async () => {
    const api = owner();
    api.on("POST", `${base}/announcements/preview`, ok(preview));
    api.on("POST", `${base}/announcements`, fail(409, "PREVIEW_STALE", "The recipients have changed. Check the list again before sending"));
    const { user } = renderApp(`/m/${MESS_A}/announcements?kind=GENERAL&message=Dal+has+run+out.`);
    await user.click(await screen.findByRole("button", { name: "Preview recipients" }));
    const list = await screen.findByRole("region", { name: "Recipient preview" });
    expect(list.textContent).toContain("1 of 3 active students");
    expect(list.textContent).toContain("Already collected: 1");
    expect(list.textContent).toContain("Needs review: collection recorded, then cancelled: 1");
    expect(api.callsTo("POST", `${base}/announcements`)).toEqual([]);
    await user.click(within(list).getByRole("button", { name: "Send to 1" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Send" }));
    expect(await within(dialog).findByText(/recipients have changed since the preview/)).toBeTruthy();
    expect(api.callsTo("POST", `${base}/announcements`)[0]!.body).toMatchObject({ digest: preview.digest, kind: "GENERAL", date: null });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Recipient preview" })).toBeNull());
  });

  it("does not treat a cancellation message as a cancellation: closing the meal is its own confirmed step", async () => {
    const api = owner();
    api.on("POST", `${base}/announcements/preview`, ok({ ...preview, plansConfigured: false }));
    api.on("POST", `${base}/closures`, fail(409, "CLOSURE_TOO_LATE", "Too late"));
    const { user } = renderApp(`/m/${MESS_A}/announcements?kind=MEAL_CANCELLED&date=2026-12-21&meal=lunch&message=Gas+failed.`);
    await user.click(await screen.findByRole("button", { name: "Preview recipients" }));
    const list = await screen.findByRole("region", { name: "Recipient preview" });
    const send = within(list).getByRole("button", { name: "Send to 1" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    await user.click(within(list).getByRole("checkbox", { name: /Meal plans are not set up/ }));
    expect(send.disabled).toBe(false);
    await user.click(within(list).getByRole("button", { name: "Close this meal" }));
    expect(api.callsTo("POST", `${base}/closures`)).toEqual([]);
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Close meal" }));
    // Planned first, then an emergency closure once the menu has locked.
    await waitFor(() => expect(api.callsTo("POST", `${base}/closures`).map((c) => (c.body as { kind: string }).kind)).toEqual(["HOLIDAY", "EMERGENCY"]));
    expect(api.callsTo("POST", `${base}/announcements`)).toEqual([]);
  });

  it("lists kitchen reports on Shortages and acknowledges one", async () => {
    const api = owner();
    const report: ShortageReportView = {
      id: "r1", kind: "FOOD", status: "OPEN", item: "Paneer curry", quantity: 20, unit: "servings", quantityKind: "REMAINING",
      mealTypeId: "lunch", mealName: "Lunch", date: "2026-12-20", urgency: "URGENT", note: null, reportedByName: "Kitchen",
      reportedAt: "2026-12-20T06:00:00.000Z", handledByName: null, handledAt: null, inventory: null,
    };
    api.on("GET", `${base}/shortages`, ok({ deliveryEnabled: true, date: "2026-12-20", timeZone: "UTC", items: [] }));
    api.on("GET", `${base}/shortage-reports`, ok({ items: [report] }));
    api.on("PATCH", `${base}/shortage-reports/r1`, ok({ ...report, status: "ACKNOWLEDGED" }));
    const { user } = renderApp(`/m/${MESS_A}/shortages`);
    const card = await screen.findByRole("listitem", { name: "Paneer curry · left 20 servings" });
    expect(card.textContent).toContain("Prepared food");
    expect(within(card).getByRole("link", { name: "Write a student notification" }).getAttribute("href")).toContain("kind=FOOD_SHORTAGE");
    await user.click(within(card).getByRole("button", { name: "Acknowledge" }));
    await waitFor(() => expect(api.callsTo("PATCH", `${base}/shortage-reports/r1`).map((c) => c.body)).toEqual([{ status: "ACKNOWLEDGED" }]));
  });
});
