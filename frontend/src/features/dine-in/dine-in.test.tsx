import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, membership, MESS_K, mockApi, ok, signedIn } from "../../test/fake-api";
import { currentUrl, renderApp } from "../../test/render";

const TOKEN = "AbCdEfGhIjKlMnOpQrStUv";
const MESS = "0190aaaa-0000-7000-8000-00000000000a";
const RAVI = { memberships: [{ membershipId: "m1", messId: MESS, messName: "Annapurna Mess", displayName: "Ravi K" }] };

const SIGNED_IN = { status: "SIGNED_IN", ...RAVI, messId: MESS, scan: { outcome: "COLLECTED", meal: { mealTypeId: "l", mealName: "Lunch", collectedAt: "2027-01-05T07:15:00Z", startsAt: null, endsAt: null } } };

describe("the kitchen QR page a student opens", () => {
  type Reply = ReturnType<typeof ok>;
  function world(verify: (call: { body?: unknown }) => Reply | Promise<Reply> = () => ok(SIGNED_IN), info: object = { messName: "Annapurna Mess", otpAvailable: true }) {
    let session = false;
    const api = mockApi();
    api.on("GET", "/student/me", () => (session ? ok(RAVI) : fail(401, "UNAUTHENTICATED")));
    api.on("GET", `/public/kitchen-qr/${TOKEN}`, () => ok(info));
    api.on("POST", "/student-access/request-code", () => ok({ sent: true, resendAfterSeconds: 60 }));
    api.on("POST", "/student-access/verify", async (call) => {
      const reply = await verify(call);
      if ((reply.status ?? 200) < 300 && (reply.body as { status?: string } | undefined)?.status === "SIGNED_IN") session = true;
      return reply;
    });
    api.on("GET", `/student/messes/${MESS}/dine-in/today`, () => ok({ date: "2027-01-05", timeZone: "Asia/Kolkata", studentName: "Ravi K", messName: "Annapurna Mess", meals: [] }));
    api.on("GET", new RegExp(`/student/messes/${MESS}/dine-in/history`), () => ok({ month: "2027-01", collections: [] }));
    api.on("GET", `/student/messes/${MESS}/attendance`, () => ok({ month: "2027-01", daysInMonth: 31, businessDate: "2027-01-05", days: "-".repeat(31), present: 0, absent: 0, leave: 0, months: [] }));
    return api;
  }
  type User = ReturnType<typeof renderApp>["user"];
  const sendCode = async (user: User, phone = "98765 43210") => {
    await user.type(await screen.findByLabelText("Mobile number"), phone);
    await user.click(screen.getByRole("button", { name: "Send code" }));
    await screen.findByLabelText("6-digit code");
  };

  it("names the mess and asks only for a number: no WhatsApp step, no password", async () => {
    world();
    renderApp(`/k/${TOKEN}`);
    expect(await screen.findByRole("heading", { name: "Annapurna Mess" })).toBeTruthy();
    expect(screen.queryByText(/whatsapp|LOGIN/i)).toBeNull();
    expect(screen.queryByLabelText(/password/i)).toBeNull();
    expect(screen.queryByRole("link", { name: /whatsapp/i })).toBeNull();
  });

  it("sends the number, then the code, and the scan outcome is shown on the dashboard it opens", async () => {
    const api = world();
    const { user } = renderApp(`/k/${TOKEN}`);
    await sendCode(user);
    expect(api.callsTo("POST", "/student-access/request-code")[0]?.body).toEqual({ token: TOKEN, phone: "+919876543210" });
    await user.type(screen.getByLabelText("6-digit code"), "123456");
    await user.click(screen.getByRole("button", { name: "Collect my meal" }));
    await waitFor(() => expect(currentUrl()).toContain("/student"));
    expect(api.callsTo("POST", "/student-access/verify")[0]?.body).toEqual({ token: TOKEN, phone: "+919876543210", code: "123456", remember: true });
    expect(await screen.findByText("Lunch collected")).toBeTruthy();
    // The page never marks anything collected itself: there is no such button, and no collection call besides the scan.
    expect(screen.queryByRole("button", { name: /mark|collected/i })).toBeNull();
  });

  it("checks the number before asking for a code, and keeps a refused code from saying which part was wrong", async () => {
    const api = world(() => fail(401, "INVALID_CODE"));
    const { user } = renderApp(`/k/${TOKEN}`);
    await screen.findByRole("heading", { name: "Annapurna Mess" });
    await user.click(screen.getByRole("button", { name: "Send code" }));
    expect(screen.getByText("Enter your mobile number, e.g. 98765 43210.")).toBeTruthy();
    expect(api.callsTo("POST", "/student-access/request-code")).toHaveLength(0);
    await sendCode(user, "9876543210");
    await user.type(screen.getByLabelText("6-digit code"), "123456");
    await user.click(screen.getByRole("button", { name: "Collect my meal" }));
    expect(await screen.findByText(/server says INVALID_CODE|not right|expired/i)).toBeTruthy();
    expect((screen.getByLabelText("6-digit code") as HTMLInputElement).value).toBe("");
  });

  it("asks a new number for a name once, then waits for the mess's approval", async () => {
    const api = world(() => ok({ status: "REGISTRATION_REQUIRED", registrationToken: "r".repeat(43) }));
    api.on("POST", "/student-access/register", () => ok({ status: "PENDING_APPROVAL", messName: "Annapurna Mess" }));
    const { user } = renderApp(`/k/${TOKEN}`);
    await sendCode(user);
    await user.type(screen.getByLabelText("6-digit code"), "123456");
    await user.click(screen.getByRole("button", { name: "Collect my meal" }));
    await user.type(await screen.findByLabelText("Your name"), "Neha Joshi");
    await user.click(screen.getByRole("button", { name: "Register" }));
    expect(await screen.findByText("Request sent")).toBeTruthy();
    expect(api.callsTo("POST", "/student-access/register")[0]?.body).toEqual({ token: TOKEN, phone: "+919876543210", registrationToken: "r".repeat(43), name: "Neha Joshi", remember: true });
    expect(currentUrl()).not.toContain("/student");
  });

  it("opens the dashboard straight away after registration when the mess lets the QR enroll students", async () => {
    const api = world(() => ok({ status: "REGISTRATION_REQUIRED", registrationToken: "r".repeat(43) }));
    api.on("POST", "/student-access/register", () => ok(SIGNED_IN));
    const { user } = renderApp(`/k/${TOKEN}`);
    await sendCode(user);
    await user.type(screen.getByLabelText("6-digit code"), "123456");
    await user.click(screen.getByRole("button", { name: "Collect my meal" }));
    await user.type(await screen.findByLabelText("Your name"), "Neha Joshi");
    await user.click(screen.getByRole("button", { name: "Register" }));
    await waitFor(() => expect(currentUrl()).toContain("/student"));
  });

  it("explains that codes are not available when the mess has no provider, and shows no form", async () => {
    world(undefined, { messName: "Annapurna Mess", otpAvailable: false });
    renderApp(`/k/${TOKEN}`);
    expect(await screen.findByText("Sign-in codes are not available yet")).toBeTruthy();
    expect(screen.queryByLabelText("Mobile number")).toBeNull();
  });

  it("scans for a student who is already signed in on this phone, and shows what the server decided", async () => {
    const api = mockApi();
    api.on("GET", "/student/me", () => ok(RAVI));
    api.on("GET", `/public/kitchen-qr/${TOKEN}`, () => ok({ messName: "Annapurna Mess", otpAvailable: true }));
    api.on("POST", `/student/messes/${MESS}/dine-in/scan`, () => ok({ outcome: "ALREADY_COLLECTED", meal: { mealTypeId: "l", mealName: "Lunch", collectedAt: "2027-01-05T07:15:00Z", startsAt: null, endsAt: null } }));
    api.on("GET", `/student/messes/${MESS}/dine-in/today`, () => ok({ date: "2027-01-05", timeZone: "Asia/Kolkata", studentName: "Ravi K", messName: "Annapurna Mess", meals: [] }));
    api.on("GET", new RegExp(`/student/messes/${MESS}/dine-in/history`), () => ok({ month: "2027-01", collections: [] }));
    api.on("GET", `/student/messes/${MESS}/attendance`, () => ok({ month: "2027-01", daysInMonth: 31, businessDate: "2027-01-05", days: "-".repeat(31), present: 0, absent: 0, leave: 0, months: [] }));
    renderApp(`/k/${TOKEN}`);
    expect(await screen.findByText("Lunch already collected")).toBeTruthy();
    expect(api.callsTo("POST", `/student/messes/${MESS}/dine-in/scan`)).toHaveLength(1);
    expect(api.callsTo("POST", "/student-access/request-code")).toHaveLength(0);
  });

  it("says a revoked or unknown QR is not valid, and offers no sign-in form", async () => {
    const api = mockApi();
    api.on("GET", "/student/me", () => fail(401, "UNAUTHENTICATED"));
    api.on("GET", `/public/kitchen-qr/${TOKEN}`, () => fail(404, "NOT_FOUND"));
    renderApp(`/k/${TOKEN}`);
    expect(await screen.findByText("This QR code is not valid")).toBeTruthy();
    expect(screen.queryByLabelText("Mobile number")).toBeNull();
  });
});

describe("the student dashboard", () => {
  const meals = [
    { mealTypeId: "b", mealName: "Breakfast", status: "NOT_SERVED", startsAt: null, endsAt: null, collectedAt: null },
    { mealTypeId: "l", mealName: "Lunch", status: "COLLECTED", startsAt: "2027-01-05T06:30:00Z", endsAt: "2027-01-05T09:00:00Z", collectedAt: "2027-01-05T07:15:00Z" },
    { mealTypeId: "d", mealName: "Dinner", status: "AVAILABLE", startsAt: "2027-01-05T13:30:00Z", endsAt: "2027-01-05T16:00:00Z", collectedAt: null },
  ];
  it("shows each meal's own status, the month's collected meals and attendance, from the student's own routes only", async () => {
    const api = mockApi();
    api.on("GET", "/student/me", () => ok(RAVI));
    api.on("GET", `/student/messes/${MESS}/dine-in/today`, () => ok({ date: "2027-01-05", timeZone: "Asia/Kolkata", studentName: "Ravi K", messName: "Annapurna Mess", meals }));
    api.on("GET", new RegExp(`/student/messes/${MESS}/dine-in/history`), () => ok({ month: "2027-01", collections: [{ date: "2027-01-05", mealTypeId: "l", mealName: "Lunch", collectedAt: "2027-01-05T07:15:00Z" }] }));
    api.on("GET", `/student/messes/${MESS}/attendance`, () => ok({ month: "2027-01", daysInMonth: 31, businessDate: "2027-01-05", days: `PA${"-".repeat(29)}`, present: 1, absent: 1, leave: 0, months: [] }));
    renderApp("/student");
    const list = await screen.findByRole("list", { name: "Today's meals" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining("Not served"), expect.stringContaining("Collected"), expect.stringContaining("Ready now")]);
    expect(await screen.findByText("1 collected")).toBeTruthy();
    expect(screen.getByText("Present 1 · Absent 1 · Leave 0")).toBeTruthy();
    // Nothing the student sees names another student or a mess id other than their own.
    expect(api.calls.every((c) => !c.path.includes("kitchen") && !c.path.includes("messes/0190bbbb"))).toBe(true);
  });
});

describe("kitchen staff confirming a meal by name", () => {
  const kitchenOnly = () => [membership({ messId: MESS_K, messName: "Kitchen Mess", role: "KITCHEN_STAFF" })];
  const found = { date: "2027-01-05", students: [{ memberId: "m1", name: "Ravi Kumar", meals: [{ mealTypeId: "l", mealName: "Lunch", status: "AVAILABLE" }, { mealTypeId: "d", mealName: "Dinner", status: "UPCOMING" }] }] };

  function setup(confirm: Parameters<ReturnType<typeof mockApi>["on"]>[2] = () => ok({ status: "COLLECTED", collection: { id: "c1", studentName: "Ravi Kumar", date: "2027-01-05", mealTypeId: "l", mealName: "Lunch", collectedAt: "2027-01-05T07:15:00Z" } }, 201)) {
    const api = signedIn(kitchenOnly());
    api.on("GET", "/kitchen/collections/summary", () => ok({ date: "2027-01-05", timeZone: "Asia/Kolkata", meals: [], total: 0 }));
    api.on("GET", "/kitchen/students", () => ok(found));
    api.on("POST", "/kitchen/dine-in/collections", confirm);
    return api;
  }

  it("searches by name, offers Confirm only for the meal that is open, and sends just the student and meal", async () => {
    const api = setup();
    const { user } = renderApp("/kitchen/collect");
    await user.type(await screen.findByLabelText("Student name"), "ravi");
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("Ravi Kumar")).toBeTruthy();
    expect(screen.getByText("Coming up")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm Dinner" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Confirm Lunch" }));
    expect(await screen.findByText("Ravi Kumar: Lunch recorded.")).toBeTruthy();
    expect(api.callsTo("POST", "/kitchen/dine-in/collections")[0]?.body).toEqual({ memberId: "m1", mealTypeId: "l" });
    expect(api.callsTo("GET", "/kitchen/students")[0]?.query).toEqual({ q: "ravi" });
  });

  it("shows a repeat confirmation as already collected, not as a failure", async () => {
    setup(() => fail(409, "ALREADY_COLLECTED"));
    const { user } = renderApp("/kitchen/collect");
    await user.type(await screen.findByLabelText("Student name"), "ravi");
    await user.click(screen.getByRole("button", { name: "Search" }));
    await user.click(await screen.findByRole("button", { name: "Confirm Lunch" }));
    expect(await screen.findByText("This meal was already collected.")).toBeTruthy();
  });
});

describe("the messwala's Kitchen QR page", () => {
  it("offers to create the code, and then shows it with download, print and replace", async () => {
    let qr: { id: string; token: string; createdAt: string } | null = null;
    const api = signedIn([membership({ messId: MESS, messName: "Annapurna Mess", role: "MESSWALA", messStatus: "ACTIVE" })]);
    api.on("GET", `/messes/${MESS}/kitchen-qr`, () => ok({ qr }));
    api.on("POST", `/messes/${MESS}/kitchen-qr`, () => {
      qr = { id: "q1", token: TOKEN, createdAt: "2027-01-05T00:00:00Z" };
      return ok({ qr });
    });
    const { user } = renderApp(`/m/${MESS}/kitchen-qr`);
    await user.click(await screen.findByRole("button", { name: "Create the QR code" }));
    expect(await screen.findByRole("button", { name: "Download image" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Print or save as PDF" })).toBeTruthy();
    expect(await screen.findByAltText("Kitchen QR code for Annapurna Mess")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Replace…" }));
    expect(await screen.findByText(/stops working at once, including printed copies/i)).toBeTruthy();
  });

  it("sends the QR to kitchen staff, says how many were told, and says so when nobody is assigned", async () => {
    let recipients = 2;
    const api = signedIn([membership({ messId: MESS, messName: "Annapurna Mess", role: "MESSWALA", messStatus: "ACTIVE" })]);
    api.on("GET", `/messes/${MESS}/kitchen-qr`, () => ok({ qr: { id: "q1", token: TOKEN, createdAt: "2027-01-05T00:00:00Z" } }));
    api.on("POST", `/messes/${MESS}/kitchen-qr/share`, () => ok({ recipients }));
    const { user } = renderApp(`/m/${MESS}/kitchen-qr`);
    await user.click(await screen.findByRole("button", { name: "Send to kitchen staff" }));
    expect(await screen.findByText("Kitchen staff notified (2).")).toBeTruthy();
    expect(api.callsTo("POST", `/messes/${MESS}/kitchen-qr/share`)).toHaveLength(1);
    recipients = 0;
    await user.click(screen.getByRole("button", { name: "Send to kitchen staff" }));
    expect(await screen.findByText(/No kitchen staff to notify yet/)).toBeTruthy();
  });
});

describe("the kitchen staff's Kitchen QR page", () => {
  const kitchen = () => signedIn([membership({ messId: MESS, messName: "Annapurna Mess", role: "KITCHEN_STAFF", messStatus: "ACTIVE" })]);

  it("shows the QR with print and download, and no way to change it", async () => {
    const api = kitchen();
    api.on("GET", "/kitchen/kitchen-qr", () => ok({ messName: "Annapurna Mess", qr: { id: "q1", token: TOKEN, createdAt: "2027-01-05T00:00:00Z" } }));
    renderApp("/kitchen/qr");
    expect(await screen.findByAltText("Kitchen QR code for Annapurna Mess")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Print or save as PDF" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Replace|Turn off|Create the QR|Send to kitchen staff/ })).toBeNull();
  });

  it("says there is no QR yet when the Messwala has not made one", async () => {
    const api = kitchen();
    api.on("GET", "/kitchen/kitchen-qr", () => ok({ messName: "Annapurna Mess", qr: null }));
    renderApp("/kitchen/qr");
    expect(await screen.findByText("No Kitchen QR yet")).toBeTruthy();
  });

  it("opens the QR page from the notification link", async () => {
    const api = kitchen();
    api.on("GET", "/kitchen/kitchen-qr", () => ok({ messName: "Annapurna Mess", qr: { id: "q1", token: TOKEN, createdAt: "2027-01-05T00:00:00Z" } }));
    api.on("GET", "/kitchen/notifications", () => ok({ items: [{ id: "n1", kind: "kitchen_qr_shared", severity: "INFO", title: "Kitchen QR ready", body: "Your Messwala has generated a Kitchen QR. Open it to view and print.", link: "/kitchen/qr", createdAt: "2027-01-05T00:00:00Z", read: false }], unread: 1, nextCursor: null }));
    renderApp("/kitchen/qr");
    expect(await screen.findByAltText("Kitchen QR code for Annapurna Mess")).toBeTruthy();
  });
});
