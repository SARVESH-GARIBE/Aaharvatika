import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SEARCH_DEBOUNCE_MS } from "../../features/students/StudentFilters";
import { currentUrl, renderApp } from "../../test/render";
import { detail, fail, listOf, MESS_A, ok, signedIn, student, S1, S2, S9 } from "../../test/fake-api";

const LIST = `/messes/${MESS_A}/students`;
const PATH = `/m/${MESS_A}/students`;
// The quick-filter tiles read one-row counts from the same address; these helpers look at the list itself.
const listCalls = (api: ReturnType<typeof signedIn>) => api.callsTo("GET", LIST).filter((call) => call.query["limit"] !== "1");
const lastQuery = (api: ReturnType<typeof signedIn>) => listCalls(api).at(-1)?.query;

function setup(items = [student()], extra?: Parameters<typeof listOf>[1]) {
  const api = signedIn();
  api.on("GET", LIST, ok(listOf(items, extra)));
  api.on("GET", `/messes/${MESS_A}/demo-import/status`, ok({ enabled: false, eligible: false }));
  return api;
}

describe("student list: showing students", () => {
  it("shows a loading state, then each student with status, WhatsApp state and a link", async () => {
    const api = signedIn();
    let release: (() => void) | undefined;
    api.on("GET", LIST, () => new Promise((resolve) => (release = () => resolve(ok(listOf([
      student({ id: S1, name: "Ravi Kumar", phone: "+919876500001", whatsappConfirmed: true, whatsappConfirmedAt: "2026-12-02T05:00:00Z" }),
      student({ id: S2, name: "Asha Patil", phone: "+919876500002", status: "INACTIVE", deactivatedAt: "2026-12-03T05:00:00Z" }),
    ]))))));
    renderApp(PATH);

    expect(await screen.findByText("Loading students…")).toBeTruthy();
    await waitFor(() => expect(release).toBeDefined()); // the loading text can show before the request starts
    release?.();

    const rows = await screen.findAllByRole("listitem");
    expect(rows).toHaveLength(2);
    const ravi = within(rows[0] as HTMLElement);
    expect(ravi.getByRole("link", { name: "Ravi Kumar" }).getAttribute("href")).toBe(`/m/${MESS_A}/students/${S1}`);
    expect(ravi.getByRole("link", { name: "View Ravi Kumar" }).getAttribute("href")).toBe(`/m/${MESS_A}/students/${S1}`);
    expect(ravi.getByText("+91 98765 00001")).toBeTruthy();
    expect(ravi.getByText("WhatsApp confirmed")).toBeTruthy();
    // A student who is not eating here shows why, in place of their WhatsApp state.
    const asha = within(rows[1] as HTMLElement);
    expect(asha.getByText("Deactivated")).toBeTruthy();
    expect(asha.queryByText(/WhatsApp/)).toBeNull();
    expect(screen.getByText("2 students")).toBeTruthy();
    expect(screen.queryByText("Loading students…")).toBeNull();
  });

  it("marks an active student who has not confirmed on WhatsApp", async () => {
    setup([student({ whatsappConfirmed: false })]);
    renderApp(PATH);
    const [row] = await screen.findAllByRole("listitem");
    expect(within(row as HTMLElement).getByText("Waiting for WhatsApp")).toBeTruthy();
  });

  it("the View button opens the student's details page", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/students`, ok(listOf([student()])));
    api.on("GET", `/messes/${MESS_A}/students/${S1}`, ok(detail()));
    const { user } = renderApp(PATH);
    await user.click(await screen.findByRole("link", { name: "View Ravi Kumar" }));
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/students/${S1}`));
    expect(await screen.findByRole("heading", { name: "Ravi Kumar" })).toBeTruthy();
  });

  it("asks the server for the default view: active students, by name, first page", async () => {
    const api = setup();
    renderApp(PATH);
    await screen.findByText("Ravi Kumar");
    expect(lastQuery(api)).toEqual({ status: "active", sort: "name", order: "asc", limit: "20", offset: "0" });
    expect(api.unhandled).toEqual([]);
  });

  it("reads a single student correctly in the count", async () => {
    setup([student()]);
    renderApp(PATH);
    expect(await screen.findByText("1 student")).toBeTruthy();
  });
});

describe("student list: quick filters and layout", () => {
  it("counts each quick filter from the server, and a tile sets the filters while keeping search and sort", async () => {
    const api = signedIn();
    const totals: Record<string, number> = { active: 38, unconfirmed: 12, none: 6, inactive: 4 };
    api.on("GET", LIST, (req) => {
      const key = req.query["subscription"] ?? req.query["whatsapp"] ?? req.query["status"] ?? "";
      return ok(listOf([student()], req.query["limit"] === "1" ? { total: totals[key] ?? 0, limit: 1 } : {}));
    });
    const { user } = renderApp(`${PATH}?q=ravi&sort=enrolled&order=desc`);
    const tiles = within(await screen.findByRole("group", { name: "Quick filters" }));
    const tile = (name: RegExp) => tiles.getByRole("button", { name });
    await waitFor(() => expect(tile(/Active students/).textContent).toContain("38"));
    expect(tile(/Waiting for WhatsApp/).textContent).toContain("12");
    expect(tile(/No subscription/).textContent).toContain("6");
    expect(tile(/Deactivated/).textContent).toContain("4");
    expect(tile(/Active students/).getAttribute("aria-pressed")).toBe("true");

    await user.click(tile(/Waiting for WhatsApp/));
    await waitFor(() => expect(lastQuery(api)).toMatchObject({ q: "ravi", status: "active", whatsapp: "unconfirmed", sort: "enrolled", order: "desc" }));
    expect(tile(/Waiting for WhatsApp/).getAttribute("aria-pressed")).toBe("true");
    expect(tile(/Active students/).getAttribute("aria-pressed")).toBe("false");

    await user.click(tile(/No subscription/));
    await waitFor(() => expect(lastQuery(api)).toMatchObject({ status: "active", subscription: "none" }));
    expect(Object.keys(lastQuery(api) ?? {})).not.toContain("whatsapp");

    await user.click(tile(/Deactivated/));
    await waitFor(() => expect(lastQuery(api)).toMatchObject({ status: "inactive" }));
    expect(Object.keys(lastQuery(api) ?? {})).not.toContain("subscription");
  });

  it("switches between cards and a list grouped by first letter, and remembers the choice", async () => {
    localStorage.removeItem("aaharvatika.students.layout");
    setup([student({ id: S1, name: "Asha Patil" }), student({ id: S2, name: "Bhakti Pawar" })]);
    const { user } = renderApp(PATH);
    await screen.findByText("Asha Patil");
    const layout = within(screen.getByRole("group", { name: "Layout" }));
    expect(layout.getByRole("button", { name: "Cards" }).getAttribute("aria-pressed")).toBe("true");
    const list = within(screen.getByRole("region", { name: "Student list" }));
    expect(list.queryByText("A")).toBeNull();

    await user.click(layout.getByRole("button", { name: "List" }));
    expect(layout.getByRole("button", { name: "List" }).getAttribute("aria-pressed")).toBe("true");
    expect(list.getAllByText("A")).toHaveLength(1);
    expect(list.getAllByText("B")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "View Bhakti Pawar" })).toBeTruthy();
    expect(localStorage.getItem("aaharvatika.students.layout")).toBe("list");
    localStorage.removeItem("aaharvatika.students.layout");
  });
});

describe("student list: empty and failing", () => {
  it("invites the first student when there are none", async () => {
    setup([]);
    renderApp(PATH);
    expect(await screen.findByText("No students yet")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Add student" })).toHaveLength(2); // header and the empty state
  });

  it("explains an empty search and lets the user clear it", async () => {
    const api = setup([]);
    const { user } = renderApp(`${PATH}?q=nobody&status=inactive`);
    expect(await screen.findByText("No students match these filters")).toBeTruthy();
    expect(screen.queryByText("No students yet")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(currentUrl()).toBe(PATH));
    await waitFor(() => expect(lastQuery(api)).toEqual({ status: "active", sort: "name", order: "asc", limit: "20", offset: "0" }));
    expect((screen.getByLabelText(/Search students/) as HTMLInputElement).value).toBe("");
  });

  it("shows a failure with a retry that works", async () => {
    const api = signedIn();
    api.on("GET", LIST, fail(500, "INTERNAL_ERROR"));
    const { user } = renderApp(PATH);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Could not load students");
    expect(alert.textContent).not.toContain("server says"); // raw server text is never shown

    api.on("GET", LIST, ok(listOf([student({ name: "Recovered Student" })])));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Recovered Student")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    [403, "MESS_NOT_ACTIVE", /is not active/],
    [403, "FORBIDDEN", /do not have permission/],
    [429, "TOO_MANY_REQUESTS", /Too many/],
  ])("explains a %s %s in plain words", async (status, code, message) => {
    const api = signedIn();
    api.on("GET", LIST, fail(status, code));
    renderApp(PATH);
    expect((await screen.findByRole("alert")).textContent).toMatch(message);
  });

  it("explains an unreachable server", async () => {
    const api = signedIn();
    api.on("GET", LIST, () => {
      throw new TypeError("offline");
    });
    renderApp(PATH);
    expect((await screen.findByRole("alert")).textContent).toContain("Cannot reach the server");
  });
});

describe("student list: paging", () => {
  const page = (all: number) => (call: { query: Record<string, string> }) => {
    const offset = Number(call.query["offset"]);
    const items = Array.from({ length: Math.max(0, Math.min(20, all - offset)) }, (_, i) => student({ id: `s${offset + i}`, name: `Student ${offset + i + 1}` }));
    return ok(listOf(items, { total: all, offset }));
  };

  it("shows where you are, and moves between pages through the address", async () => {
    const api = signedIn();
    api.on("GET", LIST, page(45));
    const { user } = renderApp(PATH);
    await screen.findByText("Student 1");
    expect(screen.getByText("Showing 1–20 of 45")).toBeTruthy();
    expect(screen.getByText("Page 1 of 3")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Previous" }) as HTMLButtonElement).disabled).toBe(true);

    await user.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Student 21");
    expect(currentUrl()).toBe(`${PATH}?page=2`);
    expect(lastQuery(api)?.["offset"]).toBe("20");
    expect(screen.getByText("Showing 21–40 of 45")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Student 41");
    expect(screen.getByText("Showing 41–45 of 45")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);

    await user.click(screen.getByRole("button", { name: "Previous" }));
    await screen.findByText("Student 21");
    expect(lastQuery(api)?.["offset"]).toBe("20");
  });

  it("falls back to the last real page when the page asked for no longer exists", async () => {
    const api = signedIn();
    api.on("GET", LIST, page(25));
    renderApp(`${PATH}?page=9`);
    await screen.findByText("Student 21");
    expect(currentUrl()).toBe(`${PATH}?page=2`);
  });

  it("does not show a Next button that goes nowhere for an exact multiple of the page size", async () => {
    const api = signedIn();
    api.on("GET", LIST, page(20));
    renderApp(PATH);
    await screen.findByText("Student 20");
    expect(screen.getByText("Page 1 of 1")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("student list: search, filters and sorting", () => {
  it("searches after a pause, once, and goes back to the first page", async () => {
    const api = setup();
    const { user } = renderApp(`${PATH}?page=2`);
    await screen.findByText("Ravi Kumar");
    const before = listCalls(api).length;

    await user.type(screen.getByLabelText(/Search students/), "rav");
    expect(listCalls(api)).toHaveLength(before); // not on every keystroke
    await waitFor(() => expect(lastQuery(api)?.["q"]).toBe("rav"), { timeout: SEARCH_DEBOUNCE_MS * 4 });
    expect(listCalls(api)).toHaveLength(before + 1);
    expect(lastQuery(api)?.["offset"]).toBe("0");
    expect(currentUrl()).toBe(`${PATH}?q=rav`);
  });

  it("passes a phone search through as typed, and trims spaces", async () => {
    const api = setup();
    const { user } = renderApp(PATH);
    await screen.findByText("Ravi Kumar");
    await user.type(screen.getByLabelText(/Search students/), "  98765 00001 ");
    await waitFor(() => expect(lastQuery(api)?.["q"]).toBe("98765 00001"));
  });

  it("drops the search when the box is emptied", async () => {
    const api = setup();
    const { user } = renderApp(`${PATH}?q=ravi`);
    await screen.findByText("Ravi Kumar");
    await user.clear(screen.getByLabelText(/Search students/));
    await waitFor(() => expect(Object.keys(lastQuery(api) ?? {})).not.toContain("q"));
    expect(currentUrl()).toBe(PATH);
  });

  it.each([
    ["Deactivated", "inactive"],
    ["Wrong number", "wrong_number"],
    ["All", "all"],
  ])("filters by status %s", async (label, status) => {
    const api = setup();
    const { user } = renderApp(PATH);
    await screen.findByText("Ravi Kumar");
    await user.click(screen.getByRole("button", { name: label }));
    await waitFor(() => expect(lastQuery(api)?.["status"]).toBe(status));
    expect(screen.getByRole("button", { name: label }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Active" }).getAttribute("aria-pressed")).toBe("false");
  });

  it.each([
    ["Confirmed", "confirmed"],
    ["Not confirmed", "unconfirmed"],
  ])("filters by WhatsApp: %s", async (label, value) => {
    const api = setup();
    const { user } = renderApp(PATH);
    await screen.findByText("Ravi Kumar");
    await user.selectOptions(screen.getByLabelText("WhatsApp"), label);
    await waitFor(() => expect(lastQuery(api)?.["whatsapp"]).toBe(value));
    await user.selectOptions(screen.getByLabelText("WhatsApp"), "Any");
    await waitFor(() => expect(Object.keys(lastQuery(api) ?? {})).not.toContain("whatsapp"));
  });

  it.each([
    ["Name Z–A", "name", "desc"],
    ["Newest first", "enrolled", "desc"],
    ["Oldest first", "enrolled", "asc"],
  ])("sorts by %s", async (label, sort, order) => {
    const api = setup();
    const { user } = renderApp(PATH);
    await screen.findByText("Ravi Kumar");
    await user.selectOptions(screen.getByLabelText("Sort by"), label);
    await waitFor(() => expect(lastQuery(api)).toMatchObject({ sort, order }));
  });

  it("filters to active students without a subscription today, keeping search and sort, and says which date", async () => {
    const api = signedIn();
    api.on("GET", LIST, (req) => ok(listOf([student()], req.query["subscription"] === "none" ? { total: 45, subscriptionDate: "2026-12-10" } : { total: 45 })));
    const { user } = renderApp(`${PATH}?q=ravi&sort=enrolled&order=desc&status=all&page=3`);
    await screen.findByText("Ravi Kumar");
    await user.selectOptions(screen.getByLabelText("Subscription"), "Without a subscription today");
    // Only active students can match, so the status goes back to Active; paging restarts; search and sort stay.
    await waitFor(() => expect(lastQuery(api)).toEqual({ q: "ravi", status: "active", subscription: "none", sort: "enrolled", order: "desc", limit: "20", offset: "0" }));
    expect(currentUrl()).toBe(`${PATH}?q=ravi&subscription=none&sort=enrolled&order=desc`);
    expect(await screen.findByText(/no subscription covering .*10 Dec/)).toBeTruthy();
    expect(screen.getByText(/45 students match/)).toBeTruthy();
    // Paging stays within the filter.
    await user.click(screen.getByRole("button", { name: /Next/ }));
    await waitFor(() => expect(lastQuery(api)).toMatchObject({ subscription: "none", offset: "20" }));
    // Another status drops it.
    await user.click(screen.getByRole("button", { name: "Deactivated" }));
    await waitFor(() => expect(lastQuery(api)).toMatchObject({ status: "inactive" }));
    expect(Object.keys(lastQuery(api) ?? {})).not.toContain("subscription");
    expect((screen.getByLabelText("Subscription") as HTMLSelectElement).value).toBe("");
  });

  it("opens straight on the filter from the address (the Today dashboard's link)", async () => {
    const api = setup([student()], { subscriptionDate: "2026-12-10" });
    renderApp(`${PATH}?subscription=none`);
    await waitFor(() => expect(lastQuery(api)).toMatchObject({ status: "active", subscription: "none", offset: "0" }));
    expect((screen.getByLabelText("Subscription") as HTMLSelectElement).value).toBe("none");
  });

  it("goes back to page 1 whenever a filter changes", async () => {
    const api = setup();
    const { user } = renderApp(`${PATH}?page=3`);
    await waitFor(() => expect(lastQuery(api)?.["offset"]).toBe("40"));
    await user.click(screen.getByRole("button", { name: "All" }));
    await waitFor(() => expect(lastQuery(api)).toMatchObject({ status: "all", offset: "0" }));
    expect(currentUrl()).toBe(`${PATH}?status=all`);
  });

  it("restores everything from the address, and shows it in the controls", async () => {
    const api = setup();
    renderApp(`${PATH}?q=ravi&status=all&whatsapp=unconfirmed&sort=enrolled&order=desc&page=2`);
    await waitFor(() => expect(lastQuery(api)).toEqual({ q: "ravi", status: "all", whatsapp: "unconfirmed", sort: "enrolled", order: "desc", limit: "20", offset: "20" }));
    expect((screen.getByLabelText(/Search students/) as HTMLInputElement).value).toBe("ravi");
    expect(screen.getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByLabelText("WhatsApp") as HTMLSelectElement).value).toBe("unconfirmed");
    expect((screen.getByLabelText("Sort by") as HTMLSelectElement).value).toBe("enrolled:desc");
  });

  it("ignores nonsense in a hand-edited address", async () => {
    const api = setup();
    renderApp(`${PATH}?status=hacked&sort=phone&order=up&whatsapp=maybe&page=-1&limit=9999&offset=5&messId=x`);
    await screen.findByText("Ravi Kumar");
    expect(lastQuery(api)).toEqual({ status: "active", sort: "name", order: "asc", limit: "20", offset: "0" });
  });

  it("shows the previous rows (same mess) while the next results load, and says it is updating", async () => {
    const api = setup([student({ name: "Ravi Kumar" })]);
    const { user } = renderApp(PATH);
    await screen.findByText("Ravi Kumar");
    let release: (() => void) | undefined;
    api.on("GET", LIST, () => new Promise((resolve) => (release = () => resolve(ok(listOf([student({ id: S9, name: "Inactive One" })]))))));
    await user.click(screen.getByRole("button", { name: "Deactivated" }));
    expect(await screen.findByText("Updating…")).toBeTruthy();
    expect(screen.getByText("Ravi Kumar")).toBeTruthy();
    release?.();
    expect(await screen.findByText("Inactive One")).toBeTruthy();
  });
});

describe("student list: students with no meal service chosen", () => {
  it("shows how many are waiting and a way to see just them, and asks the server only for them", async () => {
    const api = setup([student()], { unclassified: 3 });
    const { user } = renderApp(PATH);
    expect(await screen.findByText("3 students have no meal service chosen yet")).toBeTruthy();
    expect(screen.getByText(/Nothing is chosen for them/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Show them" }));
    await waitFor(() => expect(lastQuery(api)?.["serviceMode"]).toBe("unclassified"));
    expect(currentUrl()).toContain("serviceMode=unclassified");
    expect(await screen.findByRole("button", { name: "Show everyone" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Show everyone" }));
    await waitFor(() => expect(lastQuery(api)?.["serviceMode"]).toBeUndefined());
  });

  it("says nothing when everyone has been classified", async () => {
    setup([student()], { unclassified: 0 });
    renderApp(PATH);
    await screen.findByText("1 student");
    expect(screen.queryByText(/no meal service chosen yet/)).toBeNull();
  });
});
