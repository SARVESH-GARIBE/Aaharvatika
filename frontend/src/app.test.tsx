import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { currentUrl, renderApp } from "./test/render";
import { publishedMenus } from "./test/publishing-fixtures";
import { fail, listOf, me, membership, mockApi, MESS_A, MESS_B, ok, signedIn, student, S1 } from "./test/fake-api";

const LIST_A = `/messes/${MESS_A}/students`;
const LIST_B = `/messes/${MESS_B}/students`;

describe("signing in", () => {
  it.each([
    ["on signing in", false],
    ["when already signed in", true],
  ])("does not return to a mess the user is not a member of, %s", async (_name, alreadySignedIn) => {
    let signed = alreadySignedIn;
    mockApi([
      { method: "GET", path: "/auth/me", respond: () => (signed ? ok(me()) : fail(401, "UNAUTHENTICATED")) },
      { method: "POST", path: "/auth/login", respond: () => ((signed = true), ok(me())) },
      { method: "GET", path: LIST_A, respond: () => ok(listOf([student({ name: "Ravi Kumar" })])) },
    ]);
    // A link saved from another account or another database.
    const { user } = renderApp({ pathname: "/login", state: { from: "/m/01a260e4-e290-744e-a7cf-3a525a3bb7e8/profile" } });
    if (!alreadySignedIn) {
      await user.type(await screen.findByLabelText("Email"), "asha@example.com");
      await user.type(screen.getByLabelText("Password"), "correct horse battery");
      await user.click(screen.getByRole("button", { name: "Sign In" }));
    }

    expect(await screen.findByText("Ravi Kumar")).toBeTruthy();
    expect(currentUrl()).toBe(`/m/${MESS_A}/students`);
  });

  it("sends a signed-out visitor to the sign-in page, then back to where they were going", async () => {
    let signed = false;
    const api = mockApi([
      { method: "GET", path: "/auth/me", respond: () => (signed ? ok(me()) : fail(401, "UNAUTHENTICATED")) },
      { method: "POST", path: "/auth/login", respond: () => ((signed = true), ok(me())) },
      { method: "GET", path: LIST_A, respond: () => ok(listOf([student({ name: "Ravi Kumar" })])) },
      { method: "GET", path: `${LIST_A.replace("/students", "")}/demo-import/status`, respond: () => ok({ enabled: false, eligible: false }) },
    ]);
    const { user } = renderApp(`/m/${MESS_A}/students?status=all`);

    expect(await screen.findByRole("heading", { name: "Welcome Back!" })).toBeTruthy();
    expect(currentUrl()).toBe("/login");

    await user.type(screen.getByLabelText("Email"), "  Asha@Example.com ");
    await user.type(screen.getByLabelText("Password"), "correct horse battery");
    await user.click(screen.getByRole("button", { name: "Sign In" }));

    expect(await screen.findByText("Ravi Kumar")).toBeTruthy();
    expect(currentUrl()).toBe(`/m/${MESS_A}/students?status=all`);
    expect(api.callsTo("POST", "/auth/login")[0]?.body).toEqual({ email: "asha@example.com", password: "correct horse battery" });
    expect(api.unhandled).toEqual([]);
  });

  it("starts from an empty cache: nothing from an earlier user survives signing in", async () => {
    let signed = false;
    mockApi([
      { method: "GET", path: "/auth/me", respond: () => (signed ? ok(me()) : fail(401, "UNAUTHENTICATED")) },
      { method: "POST", path: "/auth/login", respond: () => ((signed = true), ok(me())) },
      { method: "GET", path: LIST_A, respond: () => ok(listOf([])) },
    ]);
    const { user, client } = renderApp("/login");
    client.setQueryData(["mess", MESS_A, "students", "list", {}], { items: [{ name: "Left behind by an earlier user" }] });
    await user.type(await screen.findByLabelText("Email"), "asha@example.com");
    await user.type(screen.getByLabelText("Password"), "correct horse battery");
    await user.click(screen.getByRole("button", { name: "Sign In" }));
    await screen.findByRole("heading", { name: "Students" });
    expect(JSON.stringify(client.getQueryCache().findAll().map((q) => q.state.data))).not.toContain("Left behind");
  });

  it("says so, and stays put, when the password is wrong", async () => {
    mockApi([
      { method: "GET", path: "/auth/me", respond: () => fail(401, "UNAUTHENTICATED") },
      { method: "POST", path: "/auth/login", respond: () => fail(401, "INVALID_CREDENTIALS") },
    ]);
    const { user } = renderApp("/login");
    await user.type(await screen.findByLabelText("Email"), "asha@example.com");
    await user.type(screen.getByLabelText("Password"), "wrong password!");
    await user.click(screen.getByRole("button", { name: "Sign In" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Wrong email or password.");
    expect(currentUrl()).toBe("/login");
  });

  it("explains rate limiting and network failure", async () => {
    const api = mockApi([
      { method: "GET", path: "/auth/me", respond: () => fail(401, "UNAUTHENTICATED") },
      { method: "POST", path: "/auth/login", respond: () => fail(429, "TOO_MANY_REQUESTS") },
    ]);
    const { user } = renderApp("/login");
    await user.type(await screen.findByLabelText("Email"), "asha@example.com");
    await user.type(screen.getByLabelText("Password"), "whatever-password");
    await user.click(screen.getByRole("button", { name: "Sign In" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Too many attempts");
    api.on("POST", "/auth/login", () => {
      throw new TypeError("offline");
    });
    await user.click(screen.getByRole("button", { name: "Sign In" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Cannot reach the server"));
  });

  it("does not send a request for an empty or malformed form", async () => {
    const api = mockApi([{ method: "GET", path: "/auth/me", respond: () => fail(401, "UNAUTHENTICATED") }]);
    const { user } = renderApp("/login");
    await user.click(await screen.findByRole("button", { name: "Sign In" }));
    expect(screen.getByRole("alert").textContent).toContain("Enter your email address and password.");
    await user.type(screen.getByLabelText("Email"), "not-an-email");
    await user.type(screen.getByLabelText("Password"), "x");
    await user.click(screen.getByRole("button", { name: "Sign In" }));
    expect(api.callsTo("POST", "/auth/login")).toHaveLength(0);
  });

  it("only ever returns to a path on this site", async () => {
    signedIn().on("GET", LIST_A, ok(listOf([])));
    renderApp({ pathname: "/login", state: { from: "//evil.example/steal" } });
    await screen.findByRole("heading", { name: "Students" });
    expect(currentUrl()).toBe(`/m/${MESS_A}/students`);
  });

  it("sends a signed-in user away from the sign-in page", async () => {
    signedIn().on("GET", LIST_A, ok(listOf([])));
    renderApp("/login");
    await screen.findByRole("heading", { name: "Students" });
    expect(currentUrl()).toBe(`/m/${MESS_A}/students`);
  });

  it("signs out: tells the server, empties everything cached, and returns to sign-in", async () => {
    const api = signedIn();
    api.on("GET", LIST_A, ok(listOf([student({ name: "Private Student" })])));
    api.on("POST", "/auth/logout", { status: 204 });
    const { user, client } = renderApp(`/m/${MESS_A}/students`);
    await screen.findByText("Private Student");

    api.on("GET", "/auth/me", fail(401, "UNAUTHENTICATED"));
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await screen.findByLabelText("Email");
    expect(api.callsTo("POST", "/auth/logout")).toHaveLength(1);
    expect(currentUrl()).toBe("/login");
    expect(client.getQueryCache().findAll({ queryKey: ["mess"] })).toHaveLength(0);
    expect(screen.queryByText("Private Student")).toBeNull();
  });

  it("returns to sign-in, with nothing left behind, if the server says the session has ended", async () => {
    const api = signedIn();
    api.on("GET", LIST_A, ok(listOf([student({ name: "Private Student" })])));
    const { user, client } = renderApp(`/m/${MESS_A}/students`);
    await screen.findByText("Private Student");

    api.on("GET", "/auth/me", fail(401, "UNAUTHENTICATED"));
    api.on("GET", LIST_A, fail(401, "UNAUTHENTICATED"));
    await user.click(screen.getByRole("button", { name: "Active" })); // any change that asks the server again
    await user.click(screen.getByRole("button", { name: "All" }));
    await screen.findByLabelText("Email");
    expect(currentUrl()).toBe("/login");
    expect(screen.queryByText("Private Student")).toBeNull();
    expect(client.getQueryCache().findAll({ queryKey: ["mess"] })).toHaveLength(0);
  });
});

describe("a failed refresh", () => {
  it("does not throw a signed-in user out to an error page", async () => {
    let down = false;
    const api = mockApi([
      { method: "GET", path: "/auth/me", respond: () => (down ? Promise.reject(new TypeError("offline")) : ok(me([membership(), membership({ messId: MESS_B, messName: "Bhojan Mess" })]))) },
      { method: "GET", path: LIST_A, respond: () => ok(listOf([student({ name: "Ravi Kumar" })])) },
      { method: "GET", path: `${LIST_A.replace("/students", "")}/demo-import/status`, respond: () => ok({ enabled: false, eligible: false }) },
    ]);
    const { user, client } = renderApp(`/m/${MESS_A}/students`);
    await screen.findByText("Ravi Kumar");
    down = true;
    await client.refetchQueries({ queryKey: ["me"] });
    await user.click(screen.getByRole("button", { name: "Active" }));
    expect(screen.queryByText("Could not load your account")).toBeNull();
    expect(screen.getByText("Ravi Kumar")).toBeTruthy();
    expect(api.unhandled).toEqual([]);
  });

  it("still shows the error page when the very first load fails, with a retry", async () => {
    let down = true;
    mockApi([{ method: "GET", path: "/auth/me", respond: () => (down ? Promise.reject(new TypeError("offline")) : fail(401, "UNAUTHENTICATED")) }]);
    const { user } = renderApp("/");
    expect(await screen.findByText("Could not load your account")).toBeTruthy();
    down = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByLabelText("Email")).toBeTruthy();
  });
});

describe("finding the right mess", () => {
  it("opens the first mess (a messwala's before a kitchen role) from the start page", async () => {
    signedIn([membership({ messId: MESS_B, messName: "Kitchen Mess", role: "KITCHEN_STAFF" }), membership()]).on("GET", LIST_A, ok(listOf([])));
    renderApp("/");
    await screen.findByRole("heading", { name: "Students" });
    expect(currentUrl()).toBe(`/m/${MESS_A}/students`);
  });

  it("says so for a user with no mess", async () => {
    signedIn([]);
    renderApp("/");
    expect(await screen.findByText("No mess yet")).toBeTruthy();
  });

  it.each([["a mess the user is not a member of", "0190cccc-0000-7000-8000-00000000000c"], ["something that is not an id", "nope"]])(
    "shows Not found for %s, and asks the server for nothing",
    async (_label, messId) => {
      const api = signedIn();
      renderApp(`/m/${messId}/students`);
      expect(await screen.findByText("Not found")).toBeTruthy();
      expect(api.calls.filter((c) => c.path.includes("/students"))).toEqual([]);
    },
  );

  it("sends kitchen staff to the Kitchen Staff Interface and never asks for student data", async () => {
    const api = signedIn([membership({ role: "KITCHEN_STAFF" })]);
    api.on("GET", "/kitchen/published-menus", ok(publishedMenus()));
    renderApp(`/m/${MESS_A}/students`);
    await waitFor(() => expect(currentUrl()).toBe("/kitchen/menu"));
    expect(api.calls.filter((c) => c.path.startsWith("/messes"))).toEqual([]); // no management or student request
    expect(screen.queryByRole("link", { name: "Students" })).toBeNull();
  });

  it("holds student screens back for a mess that is not active, and offers no way to add", async () => {
    const api = signedIn([membership({ messStatus: "PENDING" })]);
    renderApp(`/m/${MESS_A}/students`);
    expect(await screen.findByText("This mess is not active")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add student" })).toBeNull();
    expect(api.calls.filter((c) => c.path.includes("/students"))).toEqual([]);
  });

  it("explains a suspended mess", async () => {
    signedIn([membership({ messStatus: "SUSPENDED" })]);
    renderApp(`/m/${MESS_A}/students`);
    expect(await screen.findByText("This mess is suspended")).toBeTruthy();
  });
});

describe("tenant isolation in the browser", () => {
  it("never shows one mess's students while another mess loads, and forgets them afterwards", async () => {
    const api = signedIn([membership(), membership({ messId: MESS_B, messName: "Bhojan Mess" })]);
    api.on("GET", LIST_A, ok(listOf([student({ id: "a1", name: "Ravi of Annapurna" })])));
    let releaseB: (() => void) | undefined;
    api.on("GET", LIST_B, () => new Promise((resolve) => (releaseB = () => resolve(ok(listOf([student({ id: "b1", name: "Sita of Bhojan" })]))))));

    const { user, client } = renderApp(`/m/${MESS_A}/students`);
    await screen.findByText("Ravi of Annapurna");

    await user.selectOptions(screen.getByLabelText("Mess"), MESS_B);
    await waitFor(() => expect(currentUrl()).toBe(`/m/${MESS_B}/students`));
    await screen.findByText("Loading students…");
    expect(screen.queryByText("Ravi of Annapurna")).toBeNull(); // not kept as a placeholder

    releaseB?.();
    expect(await screen.findByText("Sita of Bhojan")).toBeTruthy();
    expect(client.getQueryCache().findAll({ queryKey: ["mess", MESS_A] })).toHaveLength(0);
    expect(JSON.stringify(client.getQueryCache().findAll().map((q) => q.state.data))).not.toContain("Ravi of Annapurna");
  });

  it("builds every student request from the address, and never sends a mess id in a query or body", async () => {
    const api = signedIn();
    api.on("GET", LIST_A, ok(listOf([student()])));
    api.on("GET", `${LIST_A}/${S1}`, ok({ ...student(), history: [] }));
    const { user } = renderApp(`/m/${MESS_A}/students?messId=${MESS_B}&mess_id=${MESS_B}`);
    await screen.findByText("Ravi Kumar");
    await user.click(screen.getByRole("link", { name: "Ravi Kumar" }));
    await screen.findByRole("heading", { name: "Ravi Kumar" });

    for (const call of api.calls.filter((c) => c.path.includes("/students"))) {
      expect(call.path.startsWith(`/messes/${MESS_A}/`)).toBe(true);
      expect(JSON.stringify([call.query, call.body])).not.toMatch(/mess/i);
    }
    expect(api.calls.some((c) => c.path.includes(MESS_B))).toBe(false);
  });

  it("shows the current mess in the header as the mess dropdown", async () => {
    signedIn().on("GET", LIST_A, ok(listOf([])));
    renderApp(`/m/${MESS_A}/students`);
    const header = await screen.findByRole("group", { name: "Current mess" });
    const select = within(header).getByLabelText("Mess") as HTMLSelectElement;
    expect(select.value).toBe(MESS_A);
    expect(within(select).getByRole("option", { name: "Annapurna Mess" })).toBeTruthy();
  });
});
