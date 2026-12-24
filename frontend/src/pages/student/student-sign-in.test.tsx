import type { StudentSessionResponse } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { fail, mockApi, ok } from "../../test/fake-api";
import { currentUrl, renderApp } from "../../test/render";

const RAVI: StudentSessionResponse = { memberships: [{ membershipId: "m1", messId: "a1", messName: "Annapurna Mess", displayName: "Ravi K" }] };
const TWO: StudentSessionResponse = { memberships: [...RAVI.memberships, { membershipId: "m2", messId: "b1", messName: "Bhojan Mess", displayName: "Ravi Kumar" }] };

/** No session until the login succeeds, then the session answers /student/me. */
function world(session: StudentSessionResponse = RAVI, login: Parameters<ReturnType<typeof mockApi>["on"]>[2] = () => ok(session)) {
  let signedIn = false;
  const api = mockApi();
  api.on("GET", "/student/me", () => (signedIn ? ok(session) : fail(401, "UNAUTHENTICATED")));
  api.on("POST", "/auth/student/login", async (call) => {
    const reply = typeof login === "function" ? await login(call) : login;
    if ((reply.status ?? 200) < 300) signedIn = true;
    return reply;
  });
  api.on("POST", "/auth/logout", () => {
    signedIn = false;
    return { status: 204 };
  });
  return api;
}
const type = async (user: ReturnType<typeof renderApp>["user"], phone: string, code: string) => {
  const p = screen.getByLabelText("Registered mobile number");
  const c = screen.getByLabelText("6-digit code");
  await user.clear(p);
  if (phone) await user.type(p, phone);
  await user.clear(c);
  if (code) await user.type(c, code);
};

describe("student sign-in page", () => {
  it("shows the branding, the three steps and both fields, and asks for no password", async () => {
    world();
    renderApp("/student/sign-in");
    expect(await screen.findByRole("heading", { name: "Student sign in" })).toBeTruthy();
    expect(screen.getByText("Aaharvatika")).toBeTruthy();
    const steps = within(screen.getByRole("list", { name: "How to sign in" }));
    expect(steps.getAllByRole("listitem")).toHaveLength(3);
    expect(steps.getByText("LOGIN")).toBeTruthy();
    expect(screen.queryByLabelText(/password/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy();
  });

  it("rejects a bad phone number or a code that is not six digits, without calling the server", async () => {
    const api = world();
    const { user } = renderApp("/student/sign-in");
    await screen.findByRole("heading", { name: "Student sign in" });
    await type(user, "12345", "123456");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText(/Enter your registered mobile number/)).toBeTruthy();
    await type(user, "9876543210", "12");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText(/Enter the 6-digit code/)).toBeTruthy();
    expect(api.callsTo("POST", "/auth/student/login")).toHaveLength(0);
  });

  it("only digits can be typed in the code field, at most six", async () => {
    world();
    const { user } = renderApp("/student/sign-in");
    await screen.findByRole("heading", { name: "Student sign in" });
    await user.type(screen.getByLabelText("6-digit code"), "12ab34567");
    expect((screen.getByLabelText("6-digit code") as HTMLInputElement).value).toBe("123456");
  });

  it("signs in with the number as typed on a phone (+91 added) and lands on the student page", async () => {
    const api = world();
    const { user } = renderApp("/student/sign-in");
    await screen.findByRole("heading", { name: "Student sign in" });
    await type(user, "98765 43210", "123456");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Welcome to Annapurna Mess")).toBeTruthy();
    expect(currentUrl()).toBe("/student");
    expect(api.callsTo("POST", "/auth/student/login")[0]!.body).toEqual({ phone: "+919876543210", code: "123456" });
  });

  it("keeps the code out of browser storage and the console", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    world();
    const { user } = renderApp("/student/sign-in");
    await screen.findByRole("heading", { name: "Student sign in" });
    await type(user, "+919876543210", "654321");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByText("Welcome to Annapurna Mess");
    const stored = JSON.stringify([{ ...localStorage }, { ...sessionStorage }]);
    expect(stored).not.toContain("654321");
    for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain("654321");
    spies.forEach((s) => s.mockRestore());
  });

  it.each([
    ["an incorrect, expired, used or replaced code", () => fail(401, "INVALID_CODE")],
    ["too many attempts", () => fail(429, "TOO_MANY_REQUESTS")],
  ])("shows a clear message for %s, clears the code, and keeps the number", async (_name, reply) => {
    world(RAVI, reply);
    const { user } = renderApp("/student/sign-in");
    await screen.findByRole("heading", { name: "Student sign in" });
    await type(user, "9876543210", "111111");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/LOGIN|Too many attempts/);
    expect(currentUrl()).toBe("/student/sign-in");
    expect((screen.getByLabelText("6-digit code") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Registered mobile number") as HTMLInputElement).value).toBe("9876543210");
  });

  it("says so when the server cannot be reached, and lets the student try again", async () => {
    const api = mockApi();
    api.on("GET", "/student/me", () => fail(401, "UNAUTHENTICATED"));
    api.on("POST", "/auth/student/login", () => {
      throw new TypeError("offline");
    });
    const { user } = renderApp("/student/sign-in");
    await screen.findByRole("heading", { name: "Student sign in" });
    await type(user, "9876543210", "123456");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Something went wrong|Cannot reach/);
    expect((screen.getByRole("button", { name: "Sign in" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a double click sends one request", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const api = world(RAVI, async () => {
      await gate;
      return ok(RAVI);
    });
    const { user } = renderApp("/student/sign-in");
    await screen.findByRole("heading", { name: "Student sign in" });
    await type(user, "9876543210", "123456");
    const button = screen.getByRole("button", { name: "Sign in" });
    await user.dblClick(button);
    release();
    await screen.findByText("Welcome to Annapurna Mess");
    expect(api.callsTo("POST", "/auth/student/login")).toHaveLength(1);
  });
});

describe("student session", () => {
  it("a refresh with a valid session goes straight to the student page", async () => {
    const api = mockApi();
    api.on("GET", "/student/me", () => ok(RAVI));
    renderApp("/student");
    expect(await screen.findByText("Welcome to Annapurna Mess")).toBeTruthy();
    expect(api.callsTo("POST", "/auth/student/login")).toHaveLength(0);
  });

  it("the sign-in page sends a signed-in student on to their page", async () => {
    const api = mockApi();
    api.on("GET", "/student/me", () => ok(RAVI));
    renderApp("/student/sign-in");
    expect(await screen.findByText("Welcome to Annapurna Mess")).toBeTruthy();
  });

  it("without a session, the student page and any path under it go to sign-in", async () => {
    const api = mockApi();
    api.on("GET", "/student/me", () => fail(401, "UNAUTHENTICATED"));
    renderApp("/student/attendance");
    expect(await screen.findByRole("heading", { name: "Student sign in" })).toBeTruthy();
    expect(currentUrl()).toBe("/student/sign-in");
  });

  it("a session that ends meanwhile sends the student back to sign-in", async () => {
    let live = true;
    const api = mockApi();
    api.on("GET", "/student/me", () => (live ? ok(RAVI) : fail(401, "UNAUTHENTICATED")));
    const { client } = renderApp("/student");
    await screen.findByText("Welcome to Annapurna Mess");
    live = false;
    await client.invalidateQueries({ queryKey: ["student", "me"] });
    await waitFor(() => expect(currentUrl()).toBe("/student/sign-in"));
  });

  it("signing out ends the session, clears the page, and blocks the student page afterwards", async () => {
    const api = world();
    const { user } = renderApp("/student/sign-in");
    await screen.findByRole("heading", { name: "Student sign in" });
    await type(user, "9876543210", "123456");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByText("Welcome to Annapurna Mess");
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(api.callsTo("POST", "/auth/logout")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText("Welcome to Annapurna Mess")).toBeNull());
    expect(await screen.findByRole("heading", { name: "Student sign in" })).toBeTruthy();
    expect(currentUrl()).toBe("/student/sign-in");
  });

  it("a student session does not open the mess owner's screens", async () => {
    const api = mockApi();
    api.on("GET", "/auth/me", () => fail(401, "UNAUTHENTICATED"));
    api.on("GET", "/student/me", () => ok(RAVI));
    renderApp("/m/a1/students");
    expect(await screen.findByRole("button", { name: /sign in/i })).toBeTruthy();
    expect(currentUrl()).toBe("/login");
    expect(api.callsTo("GET", /\/messes\/a1\/students/)).toHaveLength(0);
  });
});

describe("a student of several messes", () => {
  it("chooses from the memberships the server returned, and can switch", async () => {
    const api = mockApi();
    api.on("GET", "/student/me", () => ok(TWO));
    const { user } = renderApp("/student");
    expect(await screen.findByRole("heading", { name: "Choose your mess" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Bhojan Mess/ }));
    expect(await screen.findByText("Welcome to Bhojan Mess")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Switch mess" }));
    expect(await screen.findByRole("heading", { name: "Choose your mess" })).toBeTruthy();
  });

  it("ignores a membership id in the address that the server did not return", async () => {
    const api = mockApi();
    api.on("GET", "/student/me", () => ok(TWO));
    renderApp("/student?m=someone-elses-membership");
    expect(await screen.findByRole("heading", { name: "Choose your mess" })).toBeTruthy();
    expect(screen.queryByText(/Welcome to/)).toBeNull();
  });

  it("a student with no active membership is told so", async () => {
    const api = mockApi();
    api.on("GET", "/student/me", () => ok({ memberships: [] }));
    renderApp("/student");
    expect(await screen.findByText("No active mess")).toBeTruthy();
  });
});
