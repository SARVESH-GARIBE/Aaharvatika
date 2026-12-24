import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { detail, fail, me, membership, MESS_A, mockApi, ok, S1, signedIn } from "../../test/fake-api";
import { allMealTypes, MEAL_TYPES_ALL, TEMPLATES_API } from "../../test/publishing-fixtures";
import { currentUrl, renderApp, openSection } from "../../test/render";

const NEW_MESS = "0190aaaa-0000-7000-8000-0000000000ff";
const pending = membership({ messId: NEW_MESS, messName: "Sai Tiffins", messStatus: "ACTIVE" });

describe("signup and a new mess", () => {
  it("creates an account (validated first), then a mess that is active at once, with its setup open", async () => {
    let user: ReturnType<typeof me> | null = null;
    const api = mockApi([{ method: "GET", path: "/auth/me", respond: () => (user ? ok(user) : fail(401, "UNAUTHENTICATED")) }]);
    const sent = { email: "sita@example.com", expiresAt: "2099-01-01T00:10:00.000Z", resendAvailableAt: "2000-01-01T00:00:00.000Z" };
    api.on("GET", "/auth/config", ok({ emailVerificationRequired: true }));
    api.on("POST", "/auth/register/start", ok(sent, 202));
    api.on("POST", "/auth/register/resend", ok(sent, 202));
    api.on("POST", "/auth/register/verify", (call) => {
      if ((call.body as { code: string }).code !== "123456") return fail(400, "OTP_INVALID");
      user = { user: { id: "u9", email: (call.body as { email: string }).email, name: "Sita" }, memberships: [] };
      return ok(user, 201);
    });
    api.on("POST", "/messes", () => {
      user = { ...(user as ReturnType<typeof me>), memberships: [pending] };
      return ok({ id: NEW_MESS, name: "Sai Tiffins", status: "ACTIVE", timeZone: "Asia/Kolkata", createdAt: "2026-12-09T00:00:00.000Z" }, 201);
    });
    api.on("GET", `/messes/${NEW_MESS}/meal-types`, ok(allMealTypes()));
    api.on("GET", `/messes/${NEW_MESS}/menu-settings`, ok({ defaultTemplateId: null, updatedAt: null }));
    api.on("GET", `/messes/${NEW_MESS}/menu-templates`, ok({ defaultTemplateId: null, items: [] }));
    const { user: u } = renderApp("/login");
    const panel = () => document.querySelector("form")!.className;
    const loginPanel = (await screen.findByRole("button", { name: "Sign In" }), panel());
    expect(screen.queryByText(/Run your mess kitchen/)).toBeNull(); // the info box is gone
    const photo = document.querySelector("main img");
    await u.click(await screen.findByRole("link", { name: "Create an account" }));
    expect(currentUrl()).toBe("/signup");
    expect(panel()).toBe(loginPanel); // the same fixed panel on both pages
    expect(document.querySelector("main img")).toBe(photo); // the background stays mounted (no reload flash)
    await u.click(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByText("Password must be at least 10 characters")).toBeTruthy();
    expect(api.callsTo("POST", "/auth/register/start")).toHaveLength(0);
    await u.type(screen.getByLabelText("Your name"), "Sita");
    await u.type(screen.getByLabelText("Email"), "sita@example.com");
    await u.type(screen.getByLabelText("Password"), "a long enough password");
    // Show/Hide password.
    expect(screen.getByLabelText("Password").getAttribute("type")).toBe("password");
    await u.click(screen.getByRole("button", { name: "Show password" }));
    expect(screen.getByLabelText("Password").getAttribute("type")).toBe("text");
    await u.click(screen.getByRole("button", { name: "Hide password" }));
    expect(screen.getByLabelText("Password").getAttribute("type")).toBe("password");
    await u.click(screen.getByRole("button", { name: "Create account" }));
    // The code step: no account until the emailed code is verified.
    expect(await screen.findByText("Check your email")).toBeTruthy();
    expect(panel()).toBe(loginPanel);
    expect(api.callsTo("POST", "/auth/register/start")[0]?.body).toEqual({ name: "Sita", email: "sita@example.com", password: "a long enough password" });
    await u.type(screen.getByLabelText("Verification code"), "000000");
    await u.click(screen.getByRole("button", { name: "Verify and create account" }));
    expect(await screen.findByText("That code is not right. Check the email and try again.")).toBeTruthy();
    await u.click(screen.getByRole("button", { name: "Resend code" }));
    await waitFor(() => expect(api.callsTo("POST", "/auth/register/resend")[0]?.body).toEqual({ email: "sita@example.com" }));
    await u.clear(screen.getByLabelText("Verification code"));
    await u.type(screen.getByLabelText("Verification code"), "123456");
    await u.click(screen.getByRole("button", { name: "Verify and create account" }));
    expect(await screen.findByText("No mess yet")).toBeTruthy();
    await u.click(screen.getByRole("link", { name: "Create your mess" }));
    await u.type(await screen.findByLabelText("Mess name"), "Sai Tiffins");
    await u.click(screen.getByRole("button", { name: "Create mess" }));
    expect(screen.getByText("Choose the city")).toBeTruthy(); // required, and only Maharashtra cities are offered
    expect(api.callsTo("POST", "/messes")).toHaveLength(0);
    await u.click(screen.getByLabelText("City"));
    expect(screen.queryByRole("option", { name: "Bengaluru" })).toBeNull(); // only Maharashtra cities are offered
    await u.type(screen.getByLabelText("City"), "pun");
    await u.click(screen.getByRole("option", { name: "Pune" }));
    await u.click(screen.getByRole("button", { name: "Create mess" }));
    await waitFor(() => expect(currentUrl()).toBe(`/m/${NEW_MESS}/setup`));
    expect(await screen.findByText("Mess setup")).toBeTruthy();
    expect(screen.queryByText(/approval|approved/i)).toBeNull(); // no approval step anywhere
    expect(api.callsTo("POST", "/messes")[0]?.body).toEqual({ name: "Sai Tiffins", city: "Pune" });
  });

  it("signs up directly, with no email code, when the server does not require verification; then creates a mess and opens it", async () => {
    let user: ReturnType<typeof me> | null = null;
    const api = mockApi([{ method: "GET", path: "/auth/me", respond: () => (user ? ok(user) : fail(401, "UNAUTHENTICATED")) }]);
    api.on("GET", "/auth/config", ok({ emailVerificationRequired: false }));
    api.on("POST", "/auth/register", (call) => {
      user = { user: { id: "u9", email: (call.body as { email: string }).email, name: "Sita" }, memberships: [] };
      return ok(user, 201);
    });
    api.on("POST", "/messes", () => {
      user = { ...(user as ReturnType<typeof me>), memberships: [pending] };
      return ok({ id: NEW_MESS, name: "Sai Tiffins", status: "ACTIVE", city: "Pune", timeZone: "Asia/Kolkata", createdAt: "2026-12-09T00:00:00.000Z" }, 201);
    });
    api.on("GET", `/messes/${NEW_MESS}/meal-types`, ok(allMealTypes()));
    api.on("GET", `/messes/${NEW_MESS}/menu-settings`, ok({ defaultTemplateId: null, updatedAt: null }));
    api.on("GET", `/messes/${NEW_MESS}/menu-templates`, ok({ defaultTemplateId: null, items: [] }));
    const { user: u } = renderApp("/signup");
    await u.type(await screen.findByLabelText("Your name"), "Sita");
    await u.type(screen.getByLabelText("Email"), "sita@example.com");
    await u.type(screen.getByLabelText("Password"), "a long enough password");
    await u.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText("No mess yet")).toBeTruthy(); // signed in, no code step
    expect(screen.queryByText("Check your email")).toBeNull();
    expect(api.callsTo("POST", "/auth/register")[0]?.body).toEqual({ name: "Sita", email: "sita@example.com", password: "a long enough password" });
    expect(api.callsTo("POST", "/auth/register/start")).toHaveLength(0);

    await u.click(screen.getByRole("link", { name: "Create your mess" }));
    await u.type(await screen.findByLabelText("Mess name"), "Sai Tiffins");
    await u.click(screen.getByLabelText("City"));
    await u.type(screen.getByLabelText("City"), "pun");
    await u.click(screen.getByRole("option", { name: "Pune" }));
    await u.click(screen.getByRole("button", { name: "Create mess" }));
    await waitFor(() => expect(currentUrl()).toBe(`/m/${NEW_MESS}/setup`));
    expect(api.callsTo("POST", "/messes")[0]?.body).toEqual({ name: "Sai Tiffins", city: "Pune" }); // the chosen city is sent
    expect(screen.queryByText(/approval|approved/i)).toBeNull();
  });

  it("falls back to the emailed-code flow when the server cannot say how sign-up works", async () => {
    const api = mockApi([{ method: "GET", path: "/auth/me", respond: () => fail(401, "UNAUTHENTICATED") }]);
    api.on("GET", "/auth/config", fail(404, "NOT_FOUND"));
    api.on("POST", "/auth/register/start", ok({ email: "sita@example.com", expiresAt: "2099-01-01T00:10:00.000Z", resendAvailableAt: "2000-01-01T00:00:00.000Z" }, 202));
    const { user } = renderApp("/signup");
    await user.type(await screen.findByLabelText("Your name"), "Sita");
    await user.type(screen.getByLabelText("Email"), "sita@example.com");
    await user.type(screen.getByLabelText("Password"), "a long enough password");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText("Check your email")).toBeTruthy();
    expect(api.callsTo("POST", "/auth/register")).toHaveLength(0);
  });

  it("explains a taken email on direct sign-up and creates nothing", async () => {
    const api = mockApi([{ method: "GET", path: "/auth/me", respond: () => fail(401, "UNAUTHENTICATED") }]);
    api.on("GET", "/auth/config", ok({ emailVerificationRequired: false }));
    api.on("POST", "/auth/register", fail(409, "EMAIL_TAKEN"));
    const { user } = renderApp("/signup");
    await user.type(await screen.findByLabelText("Your name"), "Sita");
    await user.type(screen.getByLabelText("Email"), "sita@example.com");
    await user.type(screen.getByLabelText("Password"), "a long enough password");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText("An account with this email already exists. Sign in instead.")).toBeTruthy();
  });

  it("create mess: a failed request is shown and keeps the form (name and city) for another try", async () => {
    const api = signedIn([]);
    api.on("POST", "/messes", fail(500, "INTERNAL_ERROR"));
    const { user } = renderApp("/new-mess");
    await user.type(await screen.findByLabelText("Mess name"), "Sai Tiffins");
    await user.click(screen.getByLabelText("City"));
    await user.type(screen.getByLabelText("City"), "nag");
    await user.click(screen.getByRole("option", { name: "Nagpur" }));
    await user.click(screen.getByRole("button", { name: "Create mess" }));
    await waitFor(() => expect(api.callsTo("POST", "/messes")).toHaveLength(1));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect((screen.getByLabelText("Mess name") as HTMLInputElement).value).toBe("Sai Tiffins");
    expect((screen.getByLabelText("City") as HTMLInputElement).value).toBe("Nagpur");
  });

  it("an email already registered is explained, not raw server text", async () => {
    const api = mockApi([{ method: "GET", path: "/auth/me", respond: () => fail(401, "UNAUTHENTICATED") }]);
    api.on("POST", "/auth/register/start", fail(409, "EMAIL_TAKEN"));
    const { user } = renderApp("/signup");
    await user.type(await screen.findByLabelText("Your name"), "Sita");
    await user.type(screen.getByLabelText("Email"), "sita@example.com");
    await user.type(screen.getByLabelText("Password"), "a long enough password");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText("An account with this email already exists. Sign in instead.")).toBeTruthy();
  });

  it("a messwala of a legacy not-active mess lands on its setup; student screens say it is not active (no approval wording)", async () => {
    const api = signedIn([membership({ messId: NEW_MESS, messName: "Old Mess", messStatus: "PENDING" })]);
    api.on("GET", `/messes/${NEW_MESS}/meal-types`, ok(allMealTypes()));
    api.on("GET", `/messes/${NEW_MESS}/menu-settings`, ok({ defaultTemplateId: null, updatedAt: null }));
    api.on("GET", `/messes/${NEW_MESS}/menu-templates`, ok({ defaultTemplateId: null, items: [] }));
    api.on("GET", `/messes/${NEW_MESS}/students`, ok({ items: [], total: 0, limit: 25, offset: 0 }));
    const { user } = renderApp("/");
    await waitFor(() => expect(currentUrl()).toBe(`/m/${NEW_MESS}/setup`));
    const nav = await screen.findByRole("navigation", { name: "Main" });
    await openSection(user, "Mess management");
    await user.click(within(nav).getByRole("link", { name: "Students" }));
    expect(await screen.findByText("This mess is not active")).toBeTruthy();
  });
});

describe("mess setup", () => {
  const types = () => {
    const t = allMealTypes();
    return { ...t, items: t.items.map((i, n) => (n === 1 ? { ...i, currentWindow: { id: "w1", startsAt: "12:00", endsAt: "14:30", effectiveFrom: "2026-12-01", createdAt: "x", createdByName: "Asha" } } : i)) };
  };
  function setup() {
    const api = signedIn();
    api.on("GET", MEAL_TYPES_ALL, ok(types()));
    api.on("GET", `/messes/${MESS_A}/menu-settings`, ok({ defaultTemplateId: null, updatedAt: null }));
    api.on("GET", TEMPLATES_API, ok({ defaultTemplateId: null, items: [] }));
    return api;
  }

  it("shows meals with their times; sets service times and explains refusals", async () => {
    const api = setup();
    api.on("PUT", /\/meal-types\/.*\/service-window$/, fail(409, "SERVICE_WINDOW_EFFECTIVE_DATE"));
    const { user } = renderApp(`/m/${MESS_A}/setup`);
    const list = await screen.findByRole("list", { name: "Meal types" });
    expect(list.textContent).toMatch(/Lunch12:00–14:30/);
    expect(list.textContent).toMatch(/BreakfastNo service time/);
    expect(list.textContent).not.toContain("Dinner");
    expect(screen.getByRole("list", { name: "Archived meals" }).textContent).toMatch(/Dinner.*Archived/);
    expect(screen.queryByLabelText(/time zone/i)).toBeNull(); // the city replaces the time zone
    expect(screen.getByText(/Set the service times of Breakfast/)).toBeTruthy();

    await user.click(within(list).getAllByRole("button", { name: "Set times…" })[0] as HTMLElement);
    const dialog = await screen.findByRole("dialog", { name: "Service times — Breakfast" });
    await user.type(within(dialog).getByLabelText("Starts at"), "08:00");
    await user.type(within(dialog).getByLabelText("Ends at"), "07:00");
    await user.click(within(dialog).getByRole("button", { name: "Save times" }));
    expect(within(dialog).getByText("Service must end after it starts, on the same day")).toBeTruthy();
    await user.clear(within(dialog).getByLabelText("Ends at"));
    await user.type(within(dialog).getByLabelText("Ends at"), "09:30");
    await user.click(within(dialog).getByRole("button", { name: "Save times" }));
    expect(await within(dialog).findByText(/would affect a meal whose menu is already locked/)).toBeTruthy();
    expect(api.calls.find((c) => c.method === "PUT")?.body).toEqual({ startsAt: "08:00", endsAt: "09:30", effectiveFrom: "2026-12-08" });
  });

  it("saves the mess's Maharashtra city", async () => {
    const api = setup();
    api.on("PUT", `/messes/${MESS_A}/city`, (call) => ok({ id: MESS_A, name: "Annapurna Mess", status: "ACTIVE", timeZone: "Asia/Kolkata", city: (call.body as { city: string }).city, createdAt: "x" }));
    const { user } = renderApp(`/m/${MESS_A}/setup`);
    const city = (await screen.findByLabelText("City")) as HTMLInputElement;
    expect(city.value).toBe("");
    expect((screen.getByRole("button", { name: "Save city" }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(city);
    await user.click(screen.getByRole("option", { name: "Nagpur" }));
    await user.click(screen.getByRole("button", { name: "Save city" }));
    expect(await screen.findByText("City set to Nagpur.")).toBeTruthy();
    expect(api.callsTo("PUT", `/messes/${MESS_A}/city`)[0]?.body).toEqual({ city: "Nagpur" });
  });

  it("adds and archives meal types", async () => {
    const api = setup();
    api.on("POST", `/messes/${MESS_A}/meal-types`, ok({}, 201));
    api.on("POST", /\/meal-types\/.*\/archive$/, ok({}));
    const { user } = renderApp(`/m/${MESS_A}/setup`);
    await user.type(await screen.findByLabelText("Add a meal type"), "Evening snacks");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByText("Meal type added. Set its service times next.")).toBeTruthy();
    expect(api.callsTo("POST", `/messes/${MESS_A}/meal-types`)[0]?.body).toEqual({ name: "Evening snacks" });
    await user.click(within(screen.getByRole("list", { name: "Meal types" })).getAllByRole("button", { name: "Archive" })[0] as HTMLElement);
    expect(await screen.findByText("Breakfast archived.")).toBeTruthy();
  });

  it("reorders active meal types, sending the whole active order", async () => {
    const api = setup();
    api.on("PUT", `/messes/${MESS_A}/meal-types/order`, ok({}));
    const { user } = renderApp(`/m/${MESS_A}/setup`);
    const list = await screen.findByRole("list", { name: "Meal types" });
    const breakfastUp = (await within(list).findByRole("button", { name: "Move Breakfast up" })) as HTMLButtonElement;
    expect(breakfastUp.disabled).toBe(true);
    expect(within(list).queryByRole("button", { name: "Move Dinner up" })).toBeNull(); // archived
    const types = allMealTypes().items;
    await user.click(within(list).getByRole("button", { name: "Move Lunch up" }));
    await waitFor(() => expect(api.callsTo("PUT", `/messes/${MESS_A}/meal-types/order`)).toHaveLength(1));
    expect(api.callsTo("PUT", `/messes/${MESS_A}/meal-types/order`)[0]?.body).toEqual({ ids: [types[1]?.id, types[0]?.id] });
  });
});

describe("staff", () => {
  const members = [
    { id: "m1", name: "Asha", email: "asha@example.com", phone: null, role: "MESSWALA", createdAt: "x", deactivatedAt: null, wrongNumberAt: null, replacesMemberId: null },
    { id: "m2", name: "Kiran", email: "kiran@example.com", phone: null, role: "KITCHEN_STAFF", createdAt: "x", deactivatedAt: null, wrongNumberAt: null, replacesMemberId: null },
    { id: "m3", name: "Ravi", email: null, phone: "+919876500001", role: "STUDENT", createdAt: "x", deactivatedAt: null, wrongNumberAt: null, replacesMemberId: null },
  ];

  it("lists staff only (never students or their phones), adds by email, explains refusals, deactivates with confirmation", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/members`, ok(members));
    api.on("POST", `/messes/${MESS_A}/members`, fail(404, "USER_NOT_FOUND"));
    api.on("POST", `/messes/${MESS_A}/members/m2/deactivate`, ok({ ...members[1], deactivatedAt: "y" }));
    const { user } = renderApp(`/m/${MESS_A}/staff`);
    const list = await screen.findByRole("list", { name: "Staff" });
    expect(list.textContent).toMatch(/Ashaasha@example\.comMesswala/);
    expect(list.textContent).toMatch(/Kirankiran@example\.comKitchen staff/);
    expect(list.textContent).not.toMatch(/Ravi|\+91/);
    expect(api.callsTo("GET", `/messes/${MESS_A}/members`)[0]?.query).toEqual({ includeInactive: "true" });

    await user.click(screen.getByRole("button", { name: "Add by email" }));
    const add = await screen.findByRole("dialog", { name: "Add staff" });
    await user.type(within(add).getByLabelText("Email"), "Cook@Example.com");
    await user.click(within(add).getByRole("button", { name: "Add" }));
    expect(await within(add).findByText(/No account exists with this email/)).toBeTruthy();
    expect(api.callsTo("POST", `/messes/${MESS_A}/members`)[0]?.body).toEqual({ email: "cook@example.com", role: "KITCHEN_STAFF" });
    await user.click(within(add).getByRole("button", { name: "Cancel" }));

    await user.click(within(list).getAllByRole("button", { name: "Disable" })[1] as HTMLElement);
    const confirm = await screen.findByRole("dialog", { name: "Disable Kiran?" });
    expect(confirm.textContent).toContain("The membership and its history are kept");
    await user.click(within(confirm).getByRole("button", { name: "Disable" }));
    expect(await screen.findByText("Staff member disabled.")).toBeTruthy();
  });

  it("is not offered to kitchen staff", async () => {
    const api = signedIn([membership({ role: "KITCHEN_STAFF" })]);
    api.on("GET", "/kitchen/published-menus", fail(500, "INTERNAL_ERROR"));
    renderApp(`/m/${MESS_A}/staff`);
    await waitFor(() => expect(currentUrl()).toBe("/kitchen/menu"));
    expect(api.calls.some((c) => c.path.includes("/members"))).toBe(false);
  });
});

describe("students: name correction and CSV import", () => {
  it("corrects a student's name, and the history shows the old and new name", async () => {
    const api = signedIn();
    const renamed = detail({ name: "Ravi Kumar Singh", history: [...detail().history, { action: "renamed", at: "2026-12-09T05:00:00.000Z", by: "Asha", previousName: "Ravi Kumar", newName: "Ravi Kumar Singh" }] });
    let done = false;
    api.on("GET", `/messes/${MESS_A}/students/${S1}`, () => ok(done ? renamed : detail()));
    api.on("POST", `/messes/${MESS_A}/students/${S1}/name`, () => {
      done = true;
      return ok(renamed);
    });
    const { user } = renderApp(`/m/${MESS_A}/students/${S1}`);
    await user.click(await screen.findByRole("button", { name: "Correct name" }));
    const dialog = await screen.findByRole("dialog", { name: "Correct Ravi Kumar's name" });
    await user.clear(within(dialog).getByLabelText("Name"));
    await user.click(within(dialog).getByRole("button", { name: "Save name" }));
    expect(within(dialog).getByText("Name is required")).toBeTruthy();
    await user.type(within(dialog).getByLabelText("Name"), "Ravi Kumar Singh");
    await user.click(within(dialog).getByRole("button", { name: "Save name" }));
    expect(await screen.findByText("Name corrected.")).toBeTruthy();
    expect(api.callsTo("POST", `/messes/${MESS_A}/students/${S1}/name`)[0]?.body).toEqual({ name: "Ravi Kumar Singh" });
    expect(await screen.findByText("“Ravi Kumar” → “Ravi Kumar Singh”")).toBeTruthy();
  });

  it("imports a CSV: offers the template, sends parsed rows, shows enrolled, skipped and failed rows with reasons", async () => {
    const api = signedIn();
    api.on("GET", `/messes/${MESS_A}/students`, ok({ items: [], total: 0, limit: 25, offset: 0 }));
    api.on(
      "POST",
      `/messes/${MESS_A}/students/import`,
      ok({
        results: [
          { line: 2, status: "ENROLLED", code: "ENROLLED", message: "Enrolled", studentId: S1 },
          { line: 3, status: "SKIPPED", code: "DUPLICATE_IN_FILE", message: "Same number as line 2", studentId: null },
          { line: 4, status: "FAILED", code: "INVALID_PHONE", message: "Enter a 10-digit Indian mobile number", studentId: null },
        ],
        totals: { enrolled: 1, skipped: 1, failed: 1 },
      }),
    );
    const { user } = renderApp(`/m/${MESS_A}/students`);
    await user.click(await screen.findByRole("link", { name: "Import CSV" }));
    expect((await screen.findByRole("link", { name: "Download the CSV template" })).getAttribute("download")).toBe("aaharvatika-students-template.csv");
    const file = new File(["name,phone\nRavi,98765 43210\nRavi again,9876543210\nBad,12345\nonly-one-field\n"], "students.csv", { type: "text/csv" });
    await user.upload(screen.getByLabelText("CSV file"), file);
    expect(await screen.findByText("students.csv: 3 student rows to import, 1 unreadable.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Import students" }));
    const results = await screen.findByRole("region", { name: "Import results" });
    expect(results.textContent).toMatch(/1 enrolled · 1 skipped · 2 failed/);
    const rows = within(results).getAllByRole("listitem").map((li) => li.textContent);
    expect(rows).toEqual([
      expect.stringMatching(/Line 2.*Enrolled.*View student/),
      expect.stringMatching(/Line 3.*Skipped.*Same number as line 2/),
      expect.stringMatching(/Line 4.*Failed.*10-digit/),
      expect.stringMatching(/Line 5.*Failed.*Needs a name and a phone number/),
    ]);
    expect(api.callsTo("POST", `/messes/${MESS_A}/students/import`)[0]?.body).toEqual({
      rows: [
        { line: 2, name: "Ravi", phone: "98765 43210" },
        { line: 3, name: "Ravi again", phone: "9876543210" },
        { line: 4, name: "Bad", phone: "12345" },
      ],
    });
    await user.selectOptions(within(results).getByLabelText("Show rows"), "FAILED");
    expect(within(results).getAllByRole("listitem")).toHaveLength(2);
  });

  it("import waits in a not-active mess, without calling the server", async () => {
    const api = signedIn([membership({ messStatus: "PENDING" })]);
    renderApp(`/m/${MESS_A}/students/import`);
    expect(await screen.findByText("Students can be added once this mess is active.")).toBeTruthy();
    expect(api.calls.some((c) => c.path.includes("/students"))).toBe(false);
  });
});
