import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { membership, MESS_A, ok, signedIn, type FakeApi } from "../../test/fake-api";
import { calendarView, DAY_API, DAYS, dayMeal, dayView, TODAY } from "../../test/menu-day-fixtures";
import { DIGEST, preview, previewDay, previewMeal, publishedMenus, publishResult, PREVIEW, PUBLICATIONS, PUBLISHED } from "../../test/publishing-fixtures";
import { currentUrl, renderApp } from "../../test/render";
import { activeMealTypes, BREAKFAST, LUNCH, MEAL_TYPES, summary, template, TEMPLATE, TEMPLATES, templateList, T1 } from "../../test/template-fixtures";

/** The Menu section's front door: draft → preview → confirm → published → share. Real pages over a fake API. */
const SHARE = `/messes/${MESS_A}/menu-share`;
const page = `/m/${MESS_A}/menus`;
const draftToday = () =>
  dayView({
    date: TODAY,
    meals: [
      dayMeal({ mealTypeId: BREAKFAST, name: "Breakfast", key: "BREAKFAST", sortOrder: 1, resolved: { source: "TEMPLATE", note: null, items: [{ name: "Poha", description: null, note: null }] }, current: null, pendingChanges: true }),
      dayMeal({ resolved: { source: "TEMPLATE", note: null, items: [{ name: "Dal", description: null, note: null }, { name: "Rice", description: null, note: null }] }, current: null, pendingChanges: true }),
    ],
  });
const publishedToday = (closure: ReturnType<typeof publishedMenus>["days"][number]["closure"] = null) => {
  const base = publishedMenus().days[0]!;
  return publishedMenus({ days: [{ ...base, date: TODAY, closure }] });
};
const emptyPublished = () => publishedMenus({ days: [{ date: TODAY, closure: null, meals: [] }] });

function setup(options: { day?: ReturnType<typeof dayView>; published?: () => ReturnType<typeof publishedMenus>; share?: { enabled: boolean; token: string | null } } = {}): FakeApi {
  const api = signedIn([membership()]);
  api.on("GET", MEAL_TYPES, ok({ ...activeMealTypes(), businessDate: TODAY }));
  api.on("GET", DAY_API(TODAY), ok(options.day ?? draftToday()));
  api.on("GET", DAYS, (call) => ok(calendarView(call.query["from"] ?? "", call.query["to"] ?? "")));
  api.on("GET", PUBLISHED, () => ok((options.published ?? emptyPublished)()));
  api.on("GET", SHARE, ok(options.share ?? { enabled: true, token: "tok123" }));
  api.on("GET", TEMPLATES, ok(templateList([summary({ id: T1, name: "Standard week", isDefault: true })], T1)));
  return api;
}

/** user-event installs its own clipboard when a user is set up, so the spy goes on after renderApp. */
const spyClipboard = (fails = false) => vi.spyOn(navigator.clipboard, "writeText").mockImplementation(() => (fails ? Promise.reject(new Error("denied")) : Promise.resolve()));
afterEach(() => vi.restoreAllMocks());

describe("the Menu section's landing page", () => {
  it("opens on today with its status, the meals and one obvious publish action, and shows no share box for a draft", async () => {
    setup();
    renderApp(page);
    expect(await screen.findByRole("heading", { name: "Today's menu", level: 1 })).toBeTruthy();
    expect(await screen.findByText("Draft — not published")).toBeTruthy();
    const lunch = screen.getByRole("region", { name: "Lunch" });
    expect(lunch.textContent).toMatch(/Dal.*Rice/);
    expect(screen.getByRole("button", { name: "Publish today's menu" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Share" })).toBeNull(); // nothing is published, so nothing to share
    expect(screen.getByRole("navigation", { name: "This week" }).querySelectorAll("button")).toHaveLength(7);
  });

  it("previews, asks to confirm, and only then publishes exactly the previewed menu; sharing then appears", async () => {
    let published = false;
    const api = setup({ published: () => (published ? publishedToday() : emptyPublished()) });
    api.on("POST", PREVIEW, ok(preview({ days: [previewDay({ date: TODAY, meals: [previewMeal({ mealTypeId: BREAKFAST, name: "Breakfast" }), previewMeal()] })], totals: { new: 2, changed: 0, unchanged: 0, empty: 0, closed: 0, locked: 0, noWindow: 0 } })));
    api.on("POST", PUBLICATIONS, () => ((published = true), ok(publishResult({ created: [{ date: TODAY, mealTypeId: LUNCH, version: 1 }] }))));
    const { user } = renderApp(page);
    await user.click(await screen.findByRole("button", { name: "Publish today's menu" }));

    const dialog = await screen.findByRole("dialog", { name: "Preview before publishing" });
    expect(api.callsTo("POST", PREVIEW)[0]?.body).toEqual({ from: TODAY, to: TODAY, templateId: T1, closedDays: "skip" });
    expect(await within(dialog).findByText("Breakfast")).toBeTruthy();
    expect(api.callsTo("POST", PUBLICATIONS)).toHaveLength(0); // a preview publishes nothing

    await user.click(within(dialog).getByRole("button", { name: "Publish…" }));
    expect(await screen.findByRole("dialog", { name: "Publish this menu?" })).toBeTruthy();
    expect(api.callsTo("POST", PUBLICATIONS)).toHaveLength(0); // still nothing: confirmation pending
    await user.click(screen.getByRole("button", { name: "Yes, publish" }));

    await waitFor(() => expect(api.callsTo("POST", PUBLICATIONS)).toHaveLength(1));
    expect(api.callsTo("POST", PUBLICATIONS)[0]?.body).toMatchObject({ from: TODAY, to: TODAY, templateId: T1, digest: DIGEST });
    const share = await screen.findByRole("region", { name: "Share" });
    expect(within(share).getByRole("heading", { name: "Share today's menu with students" })).toBeTruthy();
  });

  it("going back at the confirmation publishes nothing", async () => {
    const api = setup();
    api.on("POST", PREVIEW, ok(preview({ days: [previewDay({ date: TODAY })] })));
    const { user } = renderApp(page);
    await user.click(await screen.findByRole("button", { name: "Publish today's menu" }));
    await user.click(await screen.findByRole("button", { name: "Publish…" }));
    await user.click(await screen.findByRole("button", { name: "Go back" }));
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(api.callsTo("POST", PUBLICATIONS)).toHaveLength(0);
  });

  it("builds the WhatsApp message from the PUBLISHED menu, and says what 'Share' does and does not do", async () => {
    setup({ published: () => publishedToday() });
    renderApp(page);
    const share = await screen.findByRole("region", { name: "Share" });
    const text = within(share).getByLabelText("Message preview").textContent ?? "";
    expect(text).toContain("Annapurna Mess");
    expect(text).toMatch(/Breakfast.*\nPoha/);
    const link = within(share).getByRole("link", { name: /Share on WhatsApp/ });
    expect(link.getAttribute("href")).toBe(`https://wa.me/?text=${encodeURIComponent(text)}`);
    expect(share.textContent).toMatch(/nothing is sent from here/i);
    expect(screen.queryByText(/was shared|sent to students/i)).toBeNull();
  });

  it("copies the student menu link only when the browser confirms; a failed copy says so", async () => {
    setup({ published: () => publishedToday() });
    const { user } = renderApp(page);
    const writeText = spyClipboard();
    await user.click(await screen.findByRole("button", { name: /Copy menu link/ }));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/menu/tok123`);
    expect(await screen.findByText("Menu link copied.")).toBeTruthy();
  });

  it("a failed copy is reported, not claimed", async () => {
    setup({ published: () => publishedToday() });
    const { user } = renderApp(page);
    spyClipboard(true);
    await user.click(await screen.findByRole("button", { name: /Copy menu link/ }));
    expect(await screen.findByText(/Could not copy menu link/)).toBeTruthy();
    expect(screen.queryByText("Menu link copied.")).toBeNull();
  });

  it("marks a published day that was edited afterwards as Updated and warns that the share text lacks the edit", async () => {
    const day = draftToday();
    day.meals[0] = { ...day.meals[0]!, current: { version: 1, state: "PUBLISHED", publishedAt: "2026-12-06T10:00:00.000Z" }, pendingChanges: true };
    day.meals[1] = { ...day.meals[1]!, current: { version: 1, state: "PUBLISHED", publishedAt: "2026-12-06T10:00:00.000Z" }, pendingChanges: false };
    setup({ day, published: () => publishedToday() });
    renderApp(page);
    expect(await screen.findByText("Updated — changes not published")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Publish the update" })).toBeTruthy();
    expect((await screen.findByRole("region", { name: "Share" })).textContent).toMatch(/without your latest changes/);
  });

  it("shows how a closure affects the menu, with a way to the closures screen", async () => {
    setup({ published: () => publishedToday({ kind: "HOLIDAY", wholeDay: true, reason: "Diwali", mealTypeIds: [] }) });
    renderApp(page);
    const alert = await screen.findByText(/The mess is closed all day \(Diwali\)/);
    expect(alert).toBeTruthy();
    expect(screen.getByRole("link", { name: "Change holidays and closures" }).getAttribute("href")).toBe(`/m/${MESS_A}/closures`);
    expect((await screen.findByRole("region", { name: "Share" })).textContent).toMatch(/The mess is closed/);
  });

  it("a saved menu is applied as drafts only, after a confirmation, and nothing is published", async () => {
    const api = setup();
    api.on("GET", TEMPLATE(T1), ok(template({ id: T1, meals: [{ weekday: 1, mealTypeId: LUNCH, mealTypeName: "Lunch", mealTypeArchived: false, note: null, items: [{ name: "Khichdi", description: null, note: null }] }] })));
    api.on("PUT", new RegExp(`${DAY_API(TODAY)}/overrides/.*`), ok(draftToday()));
    const { user } = renderApp(page);
    const saved = await screen.findByRole("region", { name: "Saved menus" });
    await user.click(await within(saved).findByRole("button", { name: "Use for this day" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toMatch(/Nothing is published/);
    expect(api.callsTo("PUT", new RegExp("/overrides/"))).toHaveLength(0); // not before the confirmation
    await user.click(within(dialog).getByRole("button", { name: "Fill as drafts" }));
    await waitFor(() => expect(api.callsTo("PUT", new RegExp("/overrides/"))).toHaveLength(1));
    expect(api.callsTo("PUT", new RegExp("/overrides/"))[0]?.body).toEqual({ kind: "CONTENT", note: null, items: [{ name: "Khichdi", description: null, note: null }] });
    expect(api.callsTo("POST", PUBLICATIONS)).toHaveLength(0);
    expect(currentUrl()).toBe(page);
  });

  it("the older pages stay one click away", async () => {
    setup();
    renderApp(page);
    expect((await screen.findByRole("link", { name: "Month calendar" })).getAttribute("href")).toBe(`/m/${MESS_A}/menus/calendar`);
    expect(screen.getByRole("link", { name: "Publishing history" })).toBeTruthy();
  });
});
