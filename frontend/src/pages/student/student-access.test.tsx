import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, MESS_A, mockApi, ok } from "../../test/fake-api";
import { currentUrl, renderApp } from "../../test/render";

const QR = "AbCdEfGhIjKlMnOpQrStUv";
const LINK = `dl_${"A".repeat(43)}`;
const noSession = { method: "GET", path: "/student/me", respond: () => fail(401, "UNAUTHENTICATED") } as const;
const mine = { memberships: [{ membershipId: "m1", messId: MESS_A, messName: "Annapurna Mess", displayName: "Ravi Kumar" }] };

describe("Kitchen QR entry page", () => {
  it("asks for the student's own number, then a code, and opens the dashboard only after the code is proven", async () => {
    let signedIn = false;
    const api = mockApi([{ method: "GET", path: "/student/me", respond: () => (signedIn ? ok(mine) : fail(401, "UNAUTHENTICATED")) }]);
    api.on("GET", `/public/kitchen-qr/${QR}`, ok({ messName: "Annapurna Mess", otpAvailable: true }));
    api.on("POST", "/student-access/request-code", ok({ sent: true }));
    api.on("POST", "/student-access/verify", () => ((signedIn = true), ok({ messId: MESS_A, messName: "Annapurna Mess" })));
    api.on("GET", new RegExp(`/student/messes/${MESS_A}/.*`), ok({}));
    const { user } = renderApp(`/k/${QR}`);

    expect(await screen.findByText("Annapurna Mess")).toBeTruthy();
    await user.type(screen.getByLabelText("Your mobile number"), "98765 00001");
    await user.click(screen.getByRole("button", { name: "Send me a code" }));
    await screen.findByText(/If this number is registered/);
    // Said the same for any number: nothing on the page tells whether it is a student.
    expect(api.callsTo("POST", "/student-access/request-code")[0]?.body).toEqual({ token: QR, phone: "+919876500001" });

    await user.type(screen.getByLabelText("6-digit code"), "123456");
    await user.click(screen.getByRole("button", { name: "Open my dashboard" }));
    await waitFor(() => expect(currentUrl()).toBe("/student"));
    expect(api.callsTo("POST", "/student-access/verify")[0]?.body).toEqual({ token: QR, phone: "+919876500001", code: "123456", remember: true });
  });

  it("refuses a bad number before calling the server", async () => {
    const api = mockApi([noSession]);
    api.on("GET", `/public/kitchen-qr/${QR}`, ok({ messName: "Annapurna Mess", otpAvailable: true }));
    const { user } = renderApp(`/k/${QR}`);
    await user.type(await screen.findByLabelText("Your mobile number"), "12345");
    await user.click(screen.getByRole("button", { name: "Send me a code" }));
    expect(await screen.findByText(/10-digit Indian mobile number/)).toBeTruthy();
    expect(api.callsTo("POST", "/student-access/request-code")).toHaveLength(0);
  });

  it("says plainly when the QR is not active, and when codes cannot be sent", async () => {
    const api = mockApi([noSession]);
    api.on("GET", `/public/kitchen-qr/${QR}`, fail(404, "NOT_FOUND"));
    renderApp(`/k/${QR}`);
    expect(await screen.findByText("This QR code is not active")).toBeTruthy();

    const off = mockApi([noSession]);
    off.on("GET", `/public/kitchen-qr/${QR}`, ok({ messName: "Annapurna Mess", otpAvailable: false }));
    renderApp(`/k/${QR}`);
    expect(await screen.findByText("Codes cannot be sent yet")).toBeTruthy();
  });

  it("shows a wrong code as an error and stays on the page", async () => {
    const api = mockApi([noSession]);
    api.on("GET", `/public/kitchen-qr/${QR}`, ok({ messName: "Annapurna Mess", otpAvailable: true }));
    api.on("POST", "/student-access/request-code", ok({ sent: true }));
    api.on("POST", "/student-access/verify", fail(401, "INVALID_CODE"));
    const { user } = renderApp(`/k/${QR}`);
    await user.type(await screen.findByLabelText("Your mobile number"), "9876500001");
    await user.click(screen.getByRole("button", { name: "Send me a code" }));
    await user.type(await screen.findByLabelText("6-digit code"), "000000");
    await user.click(screen.getByRole("button", { name: "Open my dashboard" }));
    await waitFor(() => expect(api.callsTo("POST", "/student-access/verify")).toHaveLength(1));
    expect(currentUrl()).toBe(`/k/${QR}`);
  });
});

describe("personal WhatsApp link page", () => {
  it("removes the token from the address bar, exchanges it once, and opens the dashboard", async () => {
    window.history.replaceState(null, "", `/s#${LINK}`);
    let signedIn = false;
    const api = mockApi([{ method: "GET", path: "/student/me", respond: () => (signedIn ? ok(mine) : fail(401, "UNAUTHENTICATED")) }]);
    api.on("POST", "/student-access/link", () => ((signedIn = true), ok({ messId: MESS_A, messName: "Annapurna Mess" })));
    api.on("GET", new RegExp(`/student/messes/${MESS_A}/.*`), ok({}));
    renderApp("/s");
    await waitFor(() => expect(currentUrl()).toBe("/student"));
    expect(window.location.hash).toBe(""); // the token is no longer in the address
    expect(api.callsTo("POST", "/student-access/link")).toHaveLength(1);
    expect(api.callsTo("POST", "/student-access/link")[0]?.body).toEqual({ token: LINK });
  });

  it("reads the same for a used, expired or malformed link, and never calls the server for a malformed one", async () => {
    window.history.replaceState(null, "", "/s#not-a-link");
    const api = mockApi([noSession]);
    renderApp("/s");
    expect(await screen.findByText("This link cannot be used")).toBeTruthy();
    expect(api.callsTo("POST", "/student-access/link")).toHaveLength(0);

    window.history.replaceState(null, "", `/s#${LINK}`);
    const used = mockApi([noSession]);
    used.on("POST", "/student-access/link", fail(401, "INVALID_LINK"));
    renderApp("/s");
    expect(await screen.findByText("This link cannot be used")).toBeTruthy();
    expect(used.callsTo("POST", "/student-access/link")).toHaveLength(1);
  });
});

describe("student dashboard", () => {
  it("has no sign-in form: without a session it explains how to get in", async () => {
    mockApi([noSession]);
    renderApp("/student");
    expect(await screen.findByText("Open your dashboard")).toBeTruthy();
    expect(screen.queryByLabelText(/password/i)).toBeNull();
    expect(currentUrl()).toBe("/student");
  });

  it("an old student sign-in bookmark goes to the one sign-in page", async () => {
    mockApi([noSession, { method: "GET", path: "/auth/me", respond: () => fail(401, "UNAUTHENTICATED") }]);
    renderApp("/student/sign-in");
    await waitFor(() => expect(currentUrl()).toBe("/login"));
  });

  it("shows the student's own meals, menu, delivery, bill and attendance, and signs the phone out", async () => {
    let signedIn = true;
    const api = mockApi([{ method: "GET", path: "/student/me", respond: () => (signedIn ? ok(mine) : fail(401, "UNAUTHENTICATED")) }]);
    const base = `/student/messes/${MESS_A}`;
    api.on("GET", `${base}/meal-passes/open`, ok({ timeZone: "UTC", eligible: true, meals: [{ date: "2026-12-07", mealTypeId: "t1", mealName: "Lunch", startsAt: "a", endsAt: "b", livePass: null, collected: false }] }));
    api.on("GET", `${base}/menu`, ok({ mess: { id: MESS_A, name: "Annapurna Mess" }, now: "", businessDate: "2026-12-07", timeZone: "UTC", days: [{ date: "2026-12-07", closure: null, meals: [{ mealTypeId: "t1", name: "Lunch", key: null, version: 1, publishedAt: "", note: null, items: [{ id: "i", name: "Dal", description: null, note: null }], service: { phase: "OPEN", startsAt: "", endsAt: "", locksAt: "" } }] }] }));
    api.on("GET", `${base}/delivery`, ok({ delivery: null }));
    api.on("GET", `${base}/bill`, ok({ messName: "Annapurna Mess", studentName: "Ravi", duePaise: 250_000, recentPayments: [], payment: null }));
    api.on("GET", `${base}/attendance`, ok({ month: "2026-12", daysInMonth: 31, businessDate: "2026-12-07", days: "", present: 5, absent: 1, leave: 0, monthsWithRecords: [] }));
    api.on("POST", "/student-access/logout", () => ((signedIn = false), ok(undefined, 204)));
    const { user } = renderApp("/student");

    expect(await screen.findByText("Namaste, Ravi Kumar!")).toBeTruthy();
    expect(await screen.findByText("Lunch", { selector: "p.font-medium" })).toBeTruthy();
    expect(await screen.findByText("Dal")).toBeTruthy();
    expect(await screen.findByText(/Amount due/)).toBeTruthy();
    expect(await screen.findByText(/5 present/)).toBeTruthy();
    expect(await screen.findByText("No delivery is planned for you today.")).toBeTruthy();
    // Nothing identifies a student in a request: only the mess in the path.
    for (const c of api.calls.filter((c) => c.path.startsWith("/student/messes"))) expect(JSON.stringify([c.query, c.body])).not.toMatch(/m1|membership/i);

    await user.click(screen.getByRole("button", { name: "Sign out of this phone" }));
    expect(await screen.findByText("Open your dashboard")).toBeTruthy();
    expect(api.callsTo("POST", "/student-access/logout")).toHaveLength(1);
  });
});
