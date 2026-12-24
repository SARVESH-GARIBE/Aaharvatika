import type { TemplateMealResponse, TemplateResponse } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, MESS_A, ok, signedIn, type FakeApi } from "../../test/fake-api";
import { currentUrl, renderApp, openSection } from "../../test/render";
import { activeMealTypes, BREAKFAST, DINNER, editorPage, LUNCH, MEAL_TYPES, SNACK, template, TEMPLATE, templateList, TEMPLATES, templatesPage } from "../../test/template-fixtures";

const cell = (weekday: number, mealTypeId: string, mealTypeName: string, names: string[], o: Partial<TemplateMealResponse> = {}): TemplateMealResponse => ({
  weekday,
  mealTypeId,
  mealTypeName,
  mealTypeArchived: false,
  note: null,
  items: names.map((name) => ({ name, description: null, note: null })),
  ...o,
});

const STANDARD = template({
  revision: 2,
  meals: [cell(1, BREAKFAST, "Breakfast", ["Poha", "Tea"]), cell(3, LUNCH, "Lunch", ["Dal", "Rice", "Salad", "Papad", "Curd"], { note: "With pickle" })],
});

function setup(t: TemplateResponse = STANDARD): FakeApi {
  const api = signedIn();
  api.on("GET", TEMPLATE(), ok(t));
  api.on("GET", MEAL_TYPES, ok(activeMealTypes()));
  api.on("GET", TEMPLATES, ok(templateList([t])));
  return api;
}

const grid = () => screen.getByRole("table", { name: "Weekly plan: weekdays by meal type" });
const saveButton = () => screen.getByRole("button", { name: "Save template" });

describe("viewing a template", () => {
  it("shows a loading state, then a 7-day grid with a column per active meal type", async () => {
    let release: (() => void) | undefined;
    const api = setup();
    api.on("GET", TEMPLATE(), () => new Promise((resolve) => (release = () => resolve(ok(STANDARD)))));
    renderApp(editorPage());
    expect(await screen.findByText("Loading template…")).toBeTruthy();
    await waitFor(() => expect(release).toBeDefined()); // the loading text can show before the request starts
    release?.();
    expect(await screen.findByRole("heading", { name: "Standard week" })).toBeTruthy();

    const table = grid();
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Day", "Breakfast", "Lunch", "Dinner"]);
    expect(within(table).getAllByRole("rowheader")).toHaveLength(7);
    expect(within(table).getByRole("button", { name: "Edit Monday Breakfast" }).textContent).toContain("Poha, Tea");
    expect(within(table).getByRole("button", { name: "Edit Wednesday Lunch" }).textContent).toMatch(/Dal, Rice, Salad and 2 more.*With pickle/);
    expect(within(table).getByRole("button", { name: "Plan Sunday Dinner" }).textContent).toContain("Nothing planned");
    expect(screen.getByText(/Version 2/)).toBeTruthy();
    expect(screen.getByText("All changes saved")).toBeTruthy();
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows only Not found for a template of another mess or one that does not exist", async () => {
    const api = setup();
    api.on("GET", TEMPLATE(), fail(404, "NOT_FOUND"));
    renderApp(editorPage());
    expect(await screen.findByText("This template does not exist in this mess.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("offers a retry when loading fails", async () => {
    const api = setup();
    api.on("GET", TEMPLATE(), fail(500, "INTERNAL_ERROR"));
    const { user } = renderApp(editorPage());
    expect((await screen.findByRole("alert")).textContent).toContain("Could not load this template");
    api.on("GET", TEMPLATE(), ok(STANDARD));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Standard week" })).toBeTruthy();
  });

  it("shows meals of archived meal types read-only, outside the grid, and never sends them", async () => {
    const withArchived = template({ revision: 2, meals: [cell(1, LUNCH, "Lunch", ["Dal"]), cell(2, SNACK, "Snack", ["Samosa"], { mealTypeArchived: true })] });
    const api = setup(withArchived);
    api.on("PUT", TEMPLATE(), (call) => ok({ ...withArchived, revision: 3, name: (call.body as { name: string }).name }));
    const { user } = renderApp(editorPage());
    const section = await screen.findByRole("region", { name: "Meals for archived meal types" });
    expect(section.textContent).toMatch(/Tuesday · Snack:\s*Samosa/);
    expect(within(grid()).queryByText("Samosa")).toBeNull();
    expect(within(grid()).queryByRole("columnheader", { name: "Snack" })).toBeNull();

    await user.type(screen.getByLabelText("Name"), " 2");
    await user.click(saveButton());
    await waitFor(() => expect(api.callsTo("PUT", TEMPLATE())).toHaveLength(1));
    const body = api.callsTo("PUT", TEMPLATE())[0]?.body as { meals: { mealTypeId: string }[] };
    expect(body.meals.map((m) => m.mealTypeId)).toEqual([LUNCH]);
  });
});

describe("editing the grid and saving", () => {
  it("plans a meal in the dialog, then saves the whole template with the revision it was based on", async () => {
    const api = setup();
    api.on("PUT", TEMPLATE(), ok(template({ revision: 3, updatedAt: "2026-12-04T06:00:00.000Z", meals: [...STANDARD.meals, cell(5, DINNER, "Dinner", ["Khichdi", "Kadhi"], { note: "Light" })] })));
    const { user } = renderApp(editorPage());
    await user.click(await screen.findByRole("button", { name: "Plan Friday Dinner" }));
    const dialog = await screen.findByRole("dialog", { name: "Friday · Dinner" });
    await user.type(within(dialog).getByLabelText("Item 1"), "  Khichdi ");
    await user.click(within(dialog).getByRole("button", { name: "Add item" }));
    await user.type(within(dialog).getByLabelText("Item 2"), "Kadhi");
    await user.type(within(dialog).getByLabelText(/Meal note/), "Light");
    await user.click(within(dialog).getByRole("button", { name: "Done" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(grid()).getByRole("button", { name: "Edit Friday Dinner" }).textContent).toMatch(/Khichdi, Kadhi.*Light/);
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
    expect(api.callsTo("PUT", TEMPLATE())).toHaveLength(0); // nothing is sent until Save

    await user.click(saveButton());
    expect(await screen.findByText("Template saved.")).toBeTruthy();
    const body = api.callsTo("PUT", TEMPLATE())[0]?.body as { expectedRevision: number; name: string; description: null; meals: unknown[] };
    expect(body.expectedRevision).toBe(2);
    expect(body.name).toBe("Standard week");
    expect(body.description).toBeNull();
    expect(body.meals).toContainEqual({ weekday: 5, mealTypeId: DINNER, note: "Light", items: [{ name: "Khichdi", description: null, note: null }, { name: "Kadhi", description: null, note: null }] });
    expect(body.meals).toHaveLength(3);
    expect(screen.getByText(/Version 3/)).toBeTruthy();
    expect(screen.getByText("All changes saved")).toBeTruthy();
  });

  it("edits, reorders and removes items, with descriptions and notes", async () => {
    const api = setup();
    api.on("PUT", TEMPLATE(), (call) => ok({ ...STANDARD, revision: 3, meals: STANDARD.meals }));
    const { user } = renderApp(editorPage());
    await user.click(await screen.findByRole("button", { name: "Edit Monday Breakfast" }));
    const dialog = await screen.findByRole("dialog", { name: "Monday · Breakfast" });
    expect((within(dialog).getByLabelText("Item 1") as HTMLInputElement).value).toBe("Poha");
    await user.click(within(dialog).getByRole("button", { name: "Move item 2 up" }));
    expect((within(dialog).getByLabelText("Item 1") as HTMLInputElement).value).toBe("Tea");
    await user.type(within(dialog).getAllByLabelText("Description (optional)")[1]!, "Flattened rice");
    await user.type(within(dialog).getAllByLabelText(/Note \(optional/)[1]!, "Contains peanuts");
    await user.click(within(dialog).getByRole("button", { name: "Add item" }));
    await user.type(within(dialog).getByLabelText("Item 3"), "Banana");
    await user.click(within(dialog).getByRole("button", { name: "Remove item 3" }));
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    await user.click(saveButton());
    await waitFor(() => expect(api.callsTo("PUT", TEMPLATE())).toHaveLength(1));
    const body = api.callsTo("PUT", TEMPLATE())[0]?.body as { meals: { weekday: number; items: unknown[] }[] };
    expect(body.meals.find((m) => m.weekday === 1)?.items).toEqual([
      { name: "Tea", description: null, note: null },
      { name: "Poha", description: "Flattened rice", note: "Contains peanuts" },
    ]);
  });

  it("checks a meal in the dialog before taking it: blank and repeated items are pointed out", async () => {
    setup();
    const { user } = renderApp(editorPage());
    await user.click(await screen.findByRole("button", { name: "Plan Tuesday Lunch" }));
    const dialog = await screen.findByRole("dialog", { name: "Tuesday · Lunch" });
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(within(dialog).getByText("Item name is required")).toBeTruthy();
    await user.type(within(dialog).getByLabelText("Item 1"), "Dal");
    await user.click(within(dialog).getByRole("button", { name: "Add item" }));
    await user.type(within(dialog).getByLabelText("Item 2"), " DAL ");
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(within(dialog).getByText("This item is listed twice")).toBeTruthy();
    expect(within(dialog).getByLabelText("Item 2").getAttribute("aria-invalid")).toBe("true");

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(within(grid()).getByRole("button", { name: "Plan Tuesday Lunch" })).toBeTruthy();
    expect(screen.getByText("All changes saved")).toBeTruthy();
  });

  it("'Nothing planned' empties a cell; undoing the change by hand makes the template clean again", async () => {
    setup();
    const { user } = renderApp(editorPage());
    await user.click(await screen.findByRole("button", { name: "Edit Monday Breakfast" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Nothing planned" }));
    expect(within(grid()).getByRole("button", { name: "Plan Monday Breakfast" })).toBeTruthy();
    expect(screen.getByText("Unsaved changes")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(within(grid()).getByRole("button", { name: "Edit Monday Breakfast" })).toBeTruthy();
    expect(screen.getByText("All changes saved")).toBeTruthy();
  });

  it("renames, and shows a taken name next to the field", async () => {
    const api = setup();
    api.on("PUT", TEMPLATE(), fail(409, "TEMPLATE_NAME_EXISTS"));
    const { user } = renderApp(editorPage());
    const name = await screen.findByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Exams");
    await user.click(saveButton());
    expect(await screen.findByText(/already exists/)).toBeTruthy();
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Unsaved changes")).toBeTruthy(); // the draft is kept
  });

  it("refuses to send an invalid name, without asking the server", async () => {
    const api = setup();
    const { user } = renderApp(editorPage());
    await user.clear(await screen.findByLabelText("Name"));
    await user.click(saveButton());
    expect(await screen.findByText("Template name is required")).toBeTruthy();
    expect(api.callsTo("PUT", TEMPLATE())).toHaveLength(0);
  });

  it("keeps every unsaved change when the network fails, and can try again", async () => {
    const api = setup();
    api.on("PUT", TEMPLATE(), fail(503, "MENU_BUSY"));
    const { user } = renderApp(editorPage());
    await user.type(await screen.findByLabelText(/Description/), "Term time");
    await user.click(saveButton());
    expect((await screen.findByRole("alert")).textContent).toMatch(/Not saved.*being saved right now/);
    expect((screen.getByLabelText(/Description/) as HTMLInputElement).value).toBe("Term time");

    api.on("PUT", TEMPLATE(), ok({ ...STANDARD, revision: 3, description: "Term time" }));
    await user.click(saveButton());
    expect(await screen.findByText("Template saved.")).toBeTruthy();
  });

  it("when a meal type was archived meanwhile, says so and offers to reload", async () => {
    const api = setup();
    api.on("PUT", TEMPLATE(), fail(409, "MEAL_TYPE_ARCHIVED"));
    const { user } = renderApp(editorPage());
    await user.type(await screen.findByLabelText(/Description/), "x");
    await user.click(saveButton());
    expect((await screen.findByRole("alert")).textContent).toMatch(/archived in the meantime/);
    api.on("GET", MEAL_TYPES, ok(activeMealTypes(activeMealTypes().items.filter((t) => t.id !== BREAKFAST))));
    api.on("GET", TEMPLATE(), ok({ ...STANDARD, revision: 3, meals: [{ ...STANDARD.meals[0]!, mealTypeArchived: true }, STANDARD.meals[1]!] }));
    await user.click(screen.getByRole("button", { name: "Reload template" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Load the latest saved version?" })).getByRole("button", { name: "Load latest" }));
    expect(await screen.findByText(/Version 3/)).toBeTruthy();
    expect(within(grid()).queryByRole("columnheader", { name: "Breakfast" })).toBeNull();
    expect(screen.getByRole("region", { name: "Meals for archived meal types" }).textContent).toContain("Poha");
  });
});

describe("when someone else saved first (revision conflict)", () => {
  async function conflicted() {
    const api = setup();
    api.on("PUT", TEMPLATE(), fail(409, "REVISION_CONFLICT", { currentRevision: 5 }));
    const rendered = renderApp(editorPage());
    await rendered.user.type(await screen.findByLabelText(/Description/), "Mine");
    await rendered.user.click(saveButton());
    expect(await screen.findByText("Someone else changed this template")).toBeTruthy();
    return { api, ...rendered };
  }

  it("explains that nothing was saved, keeps the draft, and blocks a blind re-save", async () => {
    await conflicted();
    expect(screen.getByText(/now version 5/)).toBeTruthy();
    expect(screen.getByText("Your changes are not saved yet.")).toBeTruthy();
    expect((screen.getByLabelText(/Description/) as HTMLInputElement).value).toBe("Mine");
    expect((saveButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it("'Load their version' replaces the draft with the latest saved template, after asking", async () => {
    const { api, user } = await conflicted();
    api.on("GET", TEMPLATE(), ok({ ...STANDARD, revision: 5, description: "Theirs" }));
    await user.click(screen.getByRole("button", { name: "Load their version" }));
    const dialog = await screen.findByRole("dialog", { name: "Load the latest saved version?" });
    expect(dialog.textContent).toMatch(/unsaved changes on this screen will be lost/);
    await user.click(within(dialog).getByRole("button", { name: "Load latest" }));
    await waitFor(() => expect((screen.getByLabelText(/Description/) as HTMLInputElement).value).toBe("Theirs"));
    expect(screen.getByText(/Version 5/)).toBeTruthy();
    expect(screen.queryByText("Someone else changed this template")).toBeNull();
    expect(screen.getByText("All changes saved")).toBeTruthy();
  });

  it("'Save mine over theirs' re-sends exactly this draft based on their revision, after a clear warning", async () => {
    const { api, user } = await conflicted();
    api.on("PUT", TEMPLATE(), ok({ ...STANDARD, revision: 6, description: "Mine" }));
    await user.click(screen.getByRole("button", { name: "Save mine over theirs" }));
    const dialog = await screen.findByRole("dialog", { name: "Save your version over theirs?" });
    expect(dialog.textContent).toMatch(/version 5\) will be replaced/);
    await user.click(within(dialog).getByRole("button", { name: "Save mine" }));
    expect(await screen.findByText("Template saved.")).toBeTruthy();
    const puts = api.callsTo("PUT", TEMPLATE());
    expect(puts.map((c) => (c.body as { expectedRevision: number }).expectedRevision)).toEqual([2, 5]);
    expect((puts[1]?.body as { description: string }).description).toBe("Mine");
    expect(screen.getByText(/Version 6/)).toBeTruthy();
  });
});

describe("archived templates, archiving and copying from the editor", () => {
  it("an archived template is read-only until restored", async () => {
    const archived = { ...STANDARD, archived: true, revision: 3 };
    const api = setup(archived);
    api.on("POST", `${TEMPLATE()}/restore`, ok({ ...STANDARD, revision: 4 }));
    const { user } = renderApp(editorPage());
    expect(await screen.findByText("This template is archived")).toBeTruthy();
    // No cell can be planned or edited while archived.
    expect(within(grid()).queryByRole("button", { name: /^(Plan|Edit) / })).toBeNull();
    expect(within(grid()).getByText("Poha, Tea")).toBeTruthy();
    expect((screen.getByLabelText("Name") as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Save template" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Restore" }));
    expect(await screen.findByText("Standard week was restored.")).toBeTruthy();
    expect(within(grid()).getByRole("button", { name: "Edit Monday Breakfast" })).toBeTruthy();
    expect(screen.getByText(/Version 4/)).toBeTruthy();
  });

  it("archives from the editor after asking, and becomes read-only", async () => {
    const api = setup();
    api.on("POST", `${TEMPLATE()}/archive`, ok({ ...STANDARD, archived: true, revision: 3 }));
    const { user } = renderApp(editorPage());
    await user.click(await screen.findByRole("button", { name: "Archive" }));
    await user.click(within(await screen.findByRole("dialog", { name: "Archive Standard week?" })).getByRole("button", { name: "Archive" }));
    expect(await screen.findByText("This template is archived")).toBeTruthy();
  });

  it("offers copy and archive only when nothing is unsaved (they work on the saved template)", async () => {
    setup();
    const { user } = renderApp(editorPage());
    expect(await screen.findByRole("button", { name: "Make a copy" })).toBeTruthy();
    await user.type(screen.getByLabelText(/Description/), "x");
    expect(screen.queryByRole("button", { name: "Make a copy" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
  });

  it("makes a copy and opens it", async () => {
    const api = setup();
    const COPY = "0190ffff-0000-7000-8000-000000000008";
    api.on("POST", TEMPLATES, ok(template({ id: COPY, name: "Copy of Standard week", revision: 1 }), 201));
    api.on("GET", TEMPLATE(COPY), ok(template({ id: COPY, name: "Copy of Standard week", revision: 1, meals: STANDARD.meals })));
    const { user } = renderApp(editorPage());
    await user.click(await screen.findByRole("button", { name: "Make a copy" }));
    const dialog = await screen.findByRole("dialog", { name: "Copy template" });
    await user.click(within(dialog).getByRole("button", { name: "Create template" }));
    await waitFor(() => expect(currentUrl()).toBe(editorPage(COPY)));
    expect(api.callsTo("POST", TEMPLATES)[0]?.body).toMatchObject({ copyFromTemplateId: STANDARD.id });
    expect(await screen.findByRole("heading", { name: "Copy of Standard week" })).toBeTruthy();
  });

  it("asks before leaving with unsaved changes", async () => {
    setup();
    const { user } = renderApp(editorPage());
    await user.type(await screen.findByLabelText(/Description/), "x");
    await user.click(screen.getByRole("link", { name: "Back to All templates" }));
    const dialog = await screen.findByRole("dialog", { name: "Leave without saving?" });
    expect(currentUrl()).toBe(editorPage());
    await user.click(within(dialog).getByRole("button", { name: "Leave" }));
    await waitFor(() => expect(currentUrl()).toBe(templatesPage));
  });
});

describe("leaving through the main navigation", () => {
  const studentsPage = `/m/${MESS_A}/students`;
  function navSetup(): FakeApi {
    const api = setup();
    api.on("GET", `/messes/${MESS_A}/students`, ok({ items: [], total: 0, limit: 20, offset: 0 }));
    return api;
  }
  const mainNav = () => screen.getByRole("navigation", { name: "Main" });
  const description = () => screen.getByLabelText(/Description/) as HTMLTextAreaElement;

  it("navigates at once when nothing is unsaved", async () => {
    navSetup();
    const { user } = renderApp(editorPage());
    await screen.findByLabelText(/Description/);
    await openSection(user, "Mess management");
    await user.click(within(mainNav()).getByRole("link", { name: "Students" }));
    await waitFor(() => expect(currentUrl()).toBe(studentsPage));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks first when there are unsaved changes; Cancel keeps the editor and the draft", async () => {
    navSetup();
    const { user } = renderApp(editorPage());
    await user.type(await screen.findByLabelText(/Description/), "Exam fortnight");
    await openSection(user, "Mess management");
    await user.click(within(mainNav()).getByRole("link", { name: "Students" }));
    const dialog = await screen.findByRole("dialog", { name: "Leave without saving?" });
    expect(currentUrl()).toBe(editorPage());

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(currentUrl()).toBe(editorPage());
    expect(description().value).toBe("Exam fortnight");
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
  });

  it("leaves when confirmed", async () => {
    navSetup();
    const { user } = renderApp(editorPage());
    await user.type(await screen.findByLabelText(/Description/), "x");
    await user.click(within(screen.getByRole("navigation", { name: "Menus" })).getByRole("link", { name: "Menu templates" }));
    const dialog = await screen.findByRole("dialog", { name: "Leave without saving?" });
    await user.click(within(dialog).getByRole("button", { name: "Leave" }));
    await waitFor(() => expect(currentUrl()).toBe(templatesPage));
    expect(await screen.findByRole("heading", { name: "Menu templates" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("stops asking once the changes are saved", async () => {
    const api = navSetup();
    api.on("PUT", TEMPLATE(), (call) => ok(template({ ...STANDARD, revision: 3, description: (call.body as { description: string }).description })));
    const { user } = renderApp(editorPage());
    await user.type(await screen.findByLabelText(/Description/), "Saved one");
    await user.click(saveButton());
    expect(await screen.findByText("All changes saved")).toBeTruthy();
    await openSection(user, "Mess management");
    await user.click(within(mainNav()).getByRole("link", { name: "Students" }));
    await waitFor(() => expect(currentUrl()).toBe(studentsPage));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
