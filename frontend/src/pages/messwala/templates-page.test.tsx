import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, membership, ok, signedIn, MESS_A } from "../../test/fake-api";
import { currentUrl, renderApp, openSection } from "../../test/render";
import { publishedMenus } from "../../test/publishing-fixtures";
import { activeMealTypes, editorPage, MEAL_TYPES, summary, T1, T2, template, TEMPLATE, templateList, TEMPLATES, templatesPage } from "../../test/template-fixtures";

function setup(items = [summary()], defaultTemplateId: string | null = null, memberships = [membership()]) {
  const api = signedIn(memberships);
  api.on("GET", TEMPLATES, (call) => ok(templateList(call.query["includeArchived"] === "true" ? items : items.filter((t) => !t.archived), defaultTemplateId)));
  api.on("GET", MEAL_TYPES, ok(activeMealTypes()));
  return api;
}

describe("menu templates list", () => {
  it("is reachable from the main navigation for a messwala", async () => {
    const api = setup();
    api.on("GET", `/messes/${MESS_A}/students`, ok({ items: [], total: 0, limit: 20, offset: 0 }));
    const { user } = renderApp(`/m/${MESS_A}/students`);
    await openSection(user, "Meals");
    await user.click(within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name: "Menus" }));
    await user.click(within(await screen.findByRole("navigation", { name: "Menus" })).getByRole("link", { name: "Menu templates" }));
    expect(await screen.findByRole("heading", { name: "Menu templates" })).toBeTruthy();
    expect(currentUrl()).toBe(templatesPage);
  });

  it("shows a loading state, then each template with its default and meal count", async () => {
    let release: (() => void) | undefined;
    const api = setup();
    api.on("GET", TEMPLATES, () => new Promise((resolve) => (release = () => resolve(ok(templateList([summary({ isDefault: true, mealCount: 14, description: "Term time" }), summary({ id: T2, name: "Exams", mealCount: 1 })], T1))))));
    renderApp(templatesPage);
    expect(await screen.findByText("Loading templates…")).toBeTruthy();
    await waitFor(() => expect(release).toBeDefined()); // the loading text can show before the request starts
    release?.();
    const list = await screen.findByRole("list");
    const rows = within(list).getAllByRole("listitem");
    expect(rows[0]?.textContent).toMatch(/Standard week.*Default.*Term time.*14 meals planned/);
    expect(rows[1]?.textContent).toMatch(/Exams.*1 meal planned/);
    expect(within(list).getByRole("link", { name: "Standard week" }).getAttribute("href")).toBe(editorPage());
    expect(api.callsTo("GET", TEMPLATES)[0]?.query).toEqual({ includeArchived: "false" });
  });

  it("shows archived templates only when asked", async () => {
    const api = setup([summary(), summary({ id: T2, name: "Old week", archived: true })]);
    const { user } = renderApp(templatesPage);
    await screen.findByRole("link", { name: "Standard week" });
    expect(screen.queryByText("Old week")).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: "Show archived templates" }));
    const row = (await screen.findByRole("link", { name: "Old week" })).closest("li") as HTMLElement;
    expect(row.textContent).toContain("Archived");
    expect(within(row).getByRole("button", { name: "Restore Old week" })).toBeTruthy();
    expect(api.callsTo("GET", TEMPLATES).at(-1)?.query).toEqual({ includeArchived: "true" });
  });

  it("explains the empty state and offers to create the first template", async () => {
    setup([]);
    const { user } = renderApp(templatesPage);
    expect(await screen.findByText("No templates yet")).toBeTruthy();
    await user.click(screen.getAllByRole("button", { name: "New template" })[1]!);
    expect(await screen.findByRole("dialog", { name: "New template" })).toBeTruthy();
  });

  it("offers a retry when loading fails", async () => {
    const api = setup();
    api.on("GET", TEMPLATES, fail(500, "INTERNAL_ERROR"));
    const { user } = renderApp(templatesPage);
    expect((await screen.findByRole("alert")).textContent).toContain("Could not load templates");
    api.on("GET", TEMPLATES, ok(templateList([summary()])));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("link", { name: "Standard week" })).toBeTruthy();
  });

  it("works while the mess is waiting for approval (setup)", async () => {
    setup([summary()], null, [membership({ messStatus: "PENDING" })]);
    renderApp(templatesPage);
    expect(await screen.findByRole("link", { name: "Standard week" })).toBeTruthy();
  });

  it("asks nothing of the server for a suspended mess, and says why", async () => {
    const api = setup([summary()], null, [membership({ messStatus: "SUSPENDED" })]);
    renderApp(templatesPage);
    expect(await screen.findByText("This mess is suspended")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New template" })).toBeNull();
    expect(api.callsTo("GET", TEMPLATES)).toHaveLength(0);
  });

  it("is not offered to kitchen staff, and its address shows nothing to them", async () => {
    const api = setup([summary()], null, [membership({ role: "KITCHEN_STAFF" })]);
    api.on("GET", "/kitchen/published-menus", ok(publishedMenus()));
    renderApp(templatesPage);
    await waitFor(() => expect(currentUrl()).toBe("/kitchen/menu"));
    expect(api.calls.filter((c) => c.path.startsWith("/messes"))).toEqual([]); // no management or student request
    expect(screen.queryByRole("link", { name: "Menu templates" })).toBeNull();
    expect(api.callsTo("GET", TEMPLATES)).toHaveLength(0);
  });
});

describe("creating a template", () => {
  it("checks the name before asking the server", async () => {
    const api = setup([]);
    const { user } = renderApp(templatesPage);
    await user.click((await screen.findAllByRole("button", { name: "New template" }))[0]!);
    const dialog = await screen.findByRole("dialog", { name: "New template" });
    await user.click(within(dialog).getByRole("button", { name: "Create template" }));
    expect(within(dialog).getByText("Template name is required")).toBeTruthy();
    expect(api.callsTo("POST", TEMPLATES)).toHaveLength(0);
  });

  it("creates an empty template with normalized text and opens it", async () => {
    const api = setup([]);
    api.on("POST", TEMPLATES, ok(template({ id: T2, name: "Exam week", revision: 1 }), 201));
    api.on("GET", TEMPLATE(T2), ok(template({ id: T2, name: "Exam week", revision: 1 })));
    const { user } = renderApp(templatesPage);
    await user.click((await screen.findAllByRole("button", { name: "New template" }))[0]!);
    const dialog = await screen.findByRole("dialog", { name: "New template" });
    await user.type(within(dialog).getByLabelText("Name"), "  Exam   week ");
    await user.click(within(dialog).getByRole("button", { name: "Create template" }));
    await waitFor(() => expect(currentUrl()).toBe(editorPage(T2)));
    expect(api.callsTo("POST", TEMPLATES)[0]?.body).toEqual({ name: "Exam week", description: null });
    expect(await screen.findByRole("heading", { name: "Exam week" })).toBeTruthy();
  });

  it("copies an existing template, archived ones included", async () => {
    const api = setup([summary(), summary({ id: T2, name: "Old week", archived: true })]);
    api.on("POST", TEMPLATES, ok(template({ id: "0190ffff-0000-7000-8000-000000000009", name: "Copy of Standard week" }), 201));
    api.on("GET", /\/menu-templates\/0190ffff-0000-7000-8000-000000000009$/, ok(template({ id: "0190ffff-0000-7000-8000-000000000009", name: "Copy of Standard week" })));
    const { user } = renderApp(templatesPage);
    await user.click(await screen.findByRole("button", { name: "Make a copy of Standard week" }));
    const dialog = await screen.findByRole("dialog", { name: "Copy template" });
    expect((within(dialog).getByLabelText("Name") as HTMLInputElement).value).toBe("Copy of Standard week");
    const options = await within(dialog).findAllByRole("option");
    await waitFor(() => expect(within(dialog).getAllByRole("option").map((o) => o.textContent)).toContain("A copy of Old week (archived)"));
    expect(options.length).toBeGreaterThan(0);
    await user.click(within(dialog).getByRole("button", { name: "Create template" }));
    await waitFor(() => expect(api.callsTo("POST", TEMPLATES)).toHaveLength(1));
    expect(api.callsTo("POST", TEMPLATES)[0]?.body).toEqual({ name: "Copy of Standard week", description: null, copyFromTemplateId: T1 });
  });

  it("shows a taken name next to the name field", async () => {
    const api = setup([]);
    api.on("POST", TEMPLATES, fail(409, "TEMPLATE_NAME_EXISTS"));
    const { user } = renderApp(templatesPage);
    await user.click((await screen.findAllByRole("button", { name: "New template" }))[0]!);
    const dialog = await screen.findByRole("dialog", { name: "New template" });
    await user.type(within(dialog).getByLabelText("Name"), "Standard week");
    await user.click(within(dialog).getByRole("button", { name: "Create template" }));
    expect(await within(dialog).findByText(/already exists/)).toBeTruthy();
    expect(within(dialog).getByLabelText("Name").getAttribute("aria-invalid")).toBe("true");
  });

  it("explains the template limit, with the reference to quote", async () => {
    const api = setup([]);
    api.on("POST", TEMPLATES, fail(409, "TEMPLATE_LIMIT"));
    const { user } = renderApp(templatesPage);
    await user.click((await screen.findAllByRole("button", { name: "New template" }))[0]!);
    const dialog = await screen.findByRole("dialog", { name: "New template" });
    await user.type(within(dialog).getByLabelText("Name"), "One more");
    await user.click(within(dialog).getByRole("button", { name: "Create template" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toMatch(/most templates allowed/);
    expect(alert.textContent).toContain("req-123");
    expect(alert.textContent).not.toContain("server says");
  });
});

describe("archiving and restoring from the list", () => {
  it("asks first, warns when it is the default, then archives", async () => {
    const api = setup([summary({ isDefault: true })], T1);
    api.on("POST", `${TEMPLATE()}/archive`, ok(template({ archived: true, revision: 3 })));
    const { user } = renderApp(templatesPage);
    await user.click(await screen.findByRole("button", { name: "Archive Standard week" }));
    const dialog = await screen.findByRole("dialog", { name: "Archive Standard week?" });
    expect(dialog.textContent).toMatch(/This is the default template/);
    expect(dialog.textContent).toMatch(/already published from it do not change/);
    expect(api.callsTo("POST", `${TEMPLATE()}/archive`)).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Archive" }));
    expect(await screen.findByText("Standard week was archived.")).toBeTruthy();
    expect(api.callsTo("POST", `${TEMPLATE()}/archive`)).toHaveLength(1);
  });

  it("keeps the dialog open with a plain message when archiving fails", async () => {
    const api = setup([summary()]);
    api.on("POST", `${TEMPLATE()}/archive`, fail(503, "MENU_BUSY"));
    const { user } = renderApp(templatesPage);
    await user.click(await screen.findByRole("button", { name: "Archive Standard week" }));
    const dialog = await screen.findByRole("dialog", { name: "Archive Standard week?" });
    await user.click(within(dialog).getByRole("button", { name: "Archive" }));
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(/being saved right now/);
  });

  it("restores, and explains when the name is taken meanwhile", async () => {
    const api = setup([summary({ archived: true })]);
    api.on("POST", `${TEMPLATE()}/restore`, fail(409, "TEMPLATE_NAME_EXISTS"));
    const { user } = renderApp(templatesPage);
    await user.click(await screen.findByRole("checkbox", { name: "Show archived templates" }));
    await user.click(await screen.findByRole("button", { name: "Restore Standard week" }));
    expect(await screen.findByText(/already exists/)).toBeTruthy();

    api.on("POST", `${TEMPLATE()}/restore`, ok(template({ revision: 4 })));
    await user.click(screen.getByRole("button", { name: "Restore Standard week" }));
    expect(await screen.findByText("Standard week was restored.")).toBeTruthy();
  });
});
