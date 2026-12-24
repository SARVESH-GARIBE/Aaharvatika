import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { currentUrl, renderApp } from "../../test/render";
import { publishedMenus } from "../../test/publishing-fixtures";
import { fail, listOf, me, membership, mockApi, MESS_A, MESS_B, MESS_C, MESS_K, ok, signedIn, student } from "../../test/fake-api";

const LIST = (messId: string) => `/messes/${messId}/students`;
const A = membership();
const B = membership({ messId: MESS_B, messName: "Bhojan Mess" });
const C = membership({ messId: MESS_C, messName: "Chitra Mess", messStatus: "PENDING" });
const K = membership({ messId: MESS_K, messName: "Kitchen Mess", role: "KITCHEN_STAFF" });
const switcher = () => screen.getByRole("combobox", { name: "Mess" }) as HTMLSelectElement;
/** The messes on offer (the "+ Add mess" entry at the end is checked on its own). */
const optionLabels = () =>
  within(switcher())
    .getAllByRole("option")
    .map((o) => o.textContent)
    .filter((t) => t !== "+ Add mess");

function withLists(api: ReturnType<typeof signedIn>) {
  api.on("GET", LIST(MESS_A), ok(listOf([student({ name: "Ravi of Annapurna" })])));
  api.on("GET", LIST(MESS_B), ok(listOf([student({ name: "Sita of Bhojan" })])));
  return api;
}

describe("mess switcher: what it shows", () => {
  it("shows just the mess name as a dropdown, even with one mess, ending with \"+ Add mess\"", async () => {
    withLists(signedIn([A]));
    const { user } = renderApp(`/m/${MESS_A}/students`);
    await screen.findByText("Ravi of Annapurna");
    const options = within(switcher()).getAllByRole("option").map((o) => o.textContent);
    expect(options).toEqual(["Annapurna Mess", "+ Add mess"]);
    expect(switcher().value).toBe(MESS_A);
    expect(within(screen.getByRole("group", { name: "Current mess" })).getByText("Mess").className).toContain("sr-only"); // no visible "Mess" label

    await user.selectOptions(switcher(), "+ Add mess");
    await waitFor(() => expect(currentUrl()).toBe("/new-mess"));
  });

  it("offers only the messes the user manages as a messwala, in name order, with the current one selected", async () => {
    withLists(signedIn([B, K, A]));
    renderApp(`/m/${MESS_B}/students`);
    await screen.findByText("Sita of Bhojan");
    expect(optionLabels()).toEqual(["Annapurna Mess", "Bhojan Mess"]); // the kitchen role is not a Messwala Panel mess
    expect(switcher().value).toBe(MESS_B);
  });

  it("labels messes that are not active, so it is clear why nothing can be managed there", async () => {
    const suspended = membership({ messId: "0190ffff-0000-7000-8000-00000000000f", messName: "Dhaba Mess", messStatus: "SUSPENDED" });
    withLists(signedIn([A, C, suspended]));
    renderApp(`/m/${MESS_A}/students`);
    await screen.findByText("Ravi of Annapurna");
    expect(optionLabels()).toEqual(["Annapurna Mess", "Chitra Mess — not active", "Dhaba Mess — suspended"]);
  });

  it("a kitchen mess's address leaves the Messwala Panel for the Kitchen Staff Interface, which has no mess switcher", async () => {
    const api = signedIn([A, K]);
    api.on("GET", "/kitchen/published-menus", ok(publishedMenus()));
    renderApp(`/m/${MESS_K}/students`);
    await waitFor(() => expect(currentUrl()).toBe("/kitchen/menu"));
    expect(screen.queryByRole("combobox", { name: "Mess" })).toBeNull();
    expect(api.calls.filter((c) => c.path.startsWith(`/messes/${MESS_K}`))).toEqual([]);
  });

  it("builds its list only from the server's answer, whatever the address bar says", async () => {
    withLists(signedIn([A, B]));
    renderApp(`/m/${MESS_A}/students?messId=${MESS_C}&memberships=${MESS_C}&mess=${MESS_K}`);
    await screen.findByText("Ravi of Annapurna");
    expect(optionLabels()).toEqual(["Annapurna Mess", "Bhojan Mess"]);
  });

  it("flags a mess that is not active right next to its name", async () => {
    signedIn([A, C]);
    renderApp(`/m/${MESS_C}/students`);
    await screen.findByText("This mess is not active");
    expect(within(screen.getByRole("group", { name: "Current mess" })).getByText("not active", { selector: "span.rounded-full" })).toBeTruthy();
  });
});

describe("mess switcher: switching", () => {
  it("goes to the other mess's dashboard without signing out or asking for a password", async () => {
    const api = withLists(signedIn([A, B]));
    const { user } = renderApp(`/m/${MESS_A}/students`);
    await screen.findByText("Ravi of Annapurna");

    await user.selectOptions(switcher(), "Bhojan Mess");
    expect(await screen.findByText("Sita of Bhojan")).toBeTruthy();
    expect(currentUrl()).toBe(`/m/${MESS_B}/students`);
    expect(switcher().value).toBe(MESS_B);
    expect(api.callsTo("POST", "/auth/logout")).toHaveLength(0);
    expect(api.callsTo("POST", "/auth/login")).toHaveLength(0);
    expect(screen.queryByLabelText("Password")).toBeNull();
    // Still signed in: the same session keeps working for the next switch.
    await user.selectOptions(switcher(), "Annapurna Mess");
    expect(await screen.findByText("Ravi of Annapurna")).toBeTruthy();
    expect(api.calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("never shows the previous mess's students while the new mess loads", async () => {
    const api = withLists(signedIn([A, B]));
    let release: (() => void) | undefined;
    api.on("GET", LIST(MESS_B), () => new Promise((resolve) => (release = () => resolve(ok(listOf([student({ name: "Sita of Bhojan" })]))))));
    const { user } = renderApp(`/m/${MESS_A}/students`);
    await screen.findByText("Ravi of Annapurna");

    await user.selectOptions(switcher(), "Bhojan Mess");
    expect(await screen.findByText("Loading students…")).toBeTruthy();
    expect(screen.queryByText("Ravi of Annapurna")).toBeNull();
    expect(within(screen.getByRole("group", { name: "Current mess" })).getByText("Bhojan Mess")).toBeTruthy(); // the header already says where you are
    await waitFor(() => expect(release).toBeDefined()); // the loading text can show before the request starts
    release?.();
    expect(await screen.findByText("Sita of Bhojan")).toBeTruthy();
  });

  it("stops the old mess's requests that are still running, and keeps none of its data", async () => {
    const api = signedIn([A, B]);
    api.on("GET", LIST(MESS_A), () => new Promise(() => undefined)); // never answers
    api.on("GET", LIST(MESS_B), ok(listOf([student({ name: "Sita of Bhojan" })])));
    const { user, client } = renderApp(`/m/${MESS_A}/students`);
    await screen.findByText("Loading students…");
    const pending = api.callsTo("GET", LIST(MESS_A))[0];

    await user.selectOptions(switcher(), "Bhojan Mess");
    await screen.findByText("Sita of Bhojan");
    expect(pending?.signal?.aborted).toBe(true);
    expect(client.getQueryCache().findAll({ queryKey: ["mess", MESS_A] })).toHaveLength(0);
  });

  it("forgets the old mess's cached students", async () => {
    withLists(signedIn([A, B]));
    const { user, client } = renderApp(`/m/${MESS_A}/students`);
    await screen.findByText("Ravi of Annapurna");
    expect(client.getQueryCache().findAll({ queryKey: ["mess", MESS_A] }).length).toBeGreaterThan(0);
    await user.selectOptions(switcher(), "Bhojan Mess");
    await screen.findByText("Sita of Bhojan");
    expect(client.getQueryCache().findAll({ queryKey: ["mess", MESS_A] })).toHaveLength(0);
    expect(JSON.stringify(client.getQueryCache().findAll().map((q) => q.state.data))).not.toContain("Ravi of Annapurna");
  });

  it("starts the new mess's screen afresh: nothing typed in the old one carries over", async () => {
    const api = withLists(signedIn([A, B]));
    const { user } = renderApp(`/m/${MESS_A}/students`);
    await screen.findByText("Ravi of Annapurna");
    await user.type(screen.getByLabelText(/Search students/), "ravi");
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_A}/students?q=ravi`));

    await user.selectOptions(switcher(), "Bhojan Mess");
    await screen.findByText("Sita of Bhojan");
    expect((screen.getByLabelText(/Search students/) as HTMLInputElement).value).toBe("");
    expect(api.callsTo("GET", LIST(MESS_B)).every((c) => c.query["q"] === undefined)).toBe(true);
  });

  it("never carries an open form into another mess (browser Back can change the mess under a dialog)", async () => {
    const api = withLists(signedIn([A, B]));
    api.on("POST", LIST(MESS_B), ok({}, 201));
    const { user } = renderApp(`/m/${MESS_A}/students`);
    await screen.findByText("Ravi of Annapurna");
    await user.click(screen.getByRole("button", { name: "Add student" }));
    await user.type(await screen.findByLabelText("Name"), "Typed while in Annapurna");
    await user.type(screen.getByLabelText("Mobile number"), "9876500001");

    // The mess changes while the dialog is open, as it can with the Back button.
    fireEvent.change(switcher(), { target: { value: MESS_B } });
    expect(await screen.findByText("Sita of Bhojan")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByDisplayValue("Typed while in Annapurna")).toBeNull();
    expect(api.callsTo("POST", LIST(MESS_B))).toHaveLength(0);
  });

  it("takes you to a pending mess's page, which explains the situation and asks for no students", async () => {
    const api = withLists(signedIn([A, C]));
    const { user } = renderApp(`/m/${MESS_A}/students`);
    await screen.findByText("Ravi of Annapurna");
    await user.selectOptions(switcher(), "Chitra Mess — not active");
    expect(await screen.findByText("This mess is not active")).toBeTruthy();
    expect(currentUrl()).toBe(`/m/${MESS_C}/students`);
    expect(api.callsTo("GET", LIST(MESS_C))).toHaveLength(0);
    expect(screen.queryByText("Ravi of Annapurna")).toBeNull();
  });

  it("cannot be steered into a mess that is not in the list", async () => {
    withLists(signedIn([A, B]));
    renderApp(`/m/${MESS_A}/students`);
    await screen.findByText("Ravi of Annapurna");
    fireEvent.change(switcher(), { target: { value: MESS_K } }); // not an option
    fireEvent.change(switcher(), { target: { value: "../../evil" } });
    expect(currentUrl()).toBe(`/m/${MESS_A}/students`);
    expect(screen.getByText("Ravi of Annapurna")).toBeTruthy();
  });

  it("does nothing when the current mess is chosen again", async () => {
    const api = withLists(signedIn([A, B]));
    const { user } = renderApp(`/m/${MESS_A}/students`);
    await screen.findByText("Ravi of Annapurna");
    const before = api.callsTo("GET", LIST(MESS_A)).length;
    await user.selectOptions(switcher(), "Annapurna Mess");
    expect(currentUrl()).toBe(`/m/${MESS_A}/students`);
    expect(api.callsTo("GET", LIST(MESS_A)).length).toBe(before);
  });
});

describe("mess switcher: staying correct", () => {
  it("re-reads the memberships from the server whenever the list is opened", async () => {
    let current = [A, B];
    const api = withLists(mockApi([{ method: "GET", path: "/auth/me", respond: () => ok(me(current)) }]) as ReturnType<typeof signedIn>);
    const { user } = renderApp(`/m/${MESS_A}/students`);
    await screen.findByText("Ravi of Annapurna");
    expect(optionLabels()).toEqual(["Annapurna Mess", "Bhojan Mess"]);

    const before = api.callsTo("GET", "/auth/me").length;
    current = [A, membership({ messId: MESS_C, messName: "Chitra Mess" })]; // B removed, C added, on the server
    await user.click(switcher());
    await waitFor(() => expect(optionLabels()).toEqual(["Annapurna Mess", "Chitra Mess"]));
    expect(api.callsTo("GET", "/auth/me").length).toBeGreaterThan(before);
  });

  it("keeps the list it has and says so when the memberships cannot be refreshed", async () => {
    let down = false;
    const api = mockApi([{ method: "GET", path: "/auth/me", respond: () => (down ? Promise.reject(new TypeError("offline")) : ok(me([A, B]))) }]);
    withLists(api as ReturnType<typeof signedIn>);
    const { user } = renderApp(`/m/${MESS_A}/students`);
    await screen.findByText("Ravi of Annapurna");
    down = true;
    await user.click(switcher());
    expect(await screen.findByText("Could not refresh your messes")).toBeTruthy();
    expect(optionLabels()).toEqual(["Annapurna Mess", "Bhojan Mess"]);
  });

  it("drops a mess the server no longer accepts: its page becomes Not found and it leaves the list", async () => {
    let current = [A, B];
    const api = mockApi([{ method: "GET", path: "/auth/me", respond: () => ok(me(current)) }]);
    api.on("GET", LIST(MESS_B), ok(listOf([student({ name: "Sita of Bhojan" })])));
    api.on("GET", LIST(MESS_A), () => {
      current = [B]; // the user's membership of A was deactivated meanwhile
      return fail(404, "NOT_FOUND");
    });
    renderApp(`/m/${MESS_A}/students`);
    expect(await screen.findByText("Not found")).toBeTruthy();
    expect(screen.getByText("This mess does not exist, or you are not a member of it.")).toBeTruthy();
    expect(screen.queryByText("Annapurna Mess")).toBeNull();
  });

  it("keeps working after a session-wide refresh: the signed-in user is the one the server names", async () => {
    withLists(signedIn([A, B]));
    renderApp(`/m/${MESS_A}/students`);
    await screen.findByText("Ravi of Annapurna");
    expect(within(screen.getByRole("complementary")).getByText("Asha")).toBeTruthy();
  });
});
