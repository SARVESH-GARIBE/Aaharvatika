import { act, fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const NO_SESSION = { status: 401, body: { error: { code: "UNAUTHENTICATED", message: "x" } } };
const studentUser = { user: { id: "s1", email: null, name: "Student" }, memberships: [] };
const MEAL = "33333333-3333-4333-8333-333333333333";
const portal = {
  "GET /student/messes/m1/plan": { body: { businessDate: "2026-12-25", subscriptions: [{ id: "sub1", memberId: "mm1", studentName: "Asha", plan: { planId: "p", planName: "Full thali", planVersionId: "pv", version: 1, pricePaise: 360000 }, startsOn: "2026-12-01", endsOn: null, status: "ACTIVE", replacesSubscriptionId: null, replacedBySubscriptionId: null, createdAt: "", endedAt: null, itemChanges: [] }] } },
  "GET /student/messes/m1/bill": { body: { messName: "Annapurna Mess", studentName: "Asha", duePaise: 125000, recentPayments: [{ receivedOn: "2026-12-10", amountPaise: 100000, method: "UPI", reversed: false }], payment: { upiId: "an•••@okbank", uri: "upi://pay?pa=x", qr: { size: 21, rows: Array.from({ length: 21 }, (_, i) => (i % 2 ? "101010101010101010101" : "010101010101010101010")) } } } },
};
const studentMe = { memberships: [{ membershipId: "mm1", messId: "m1", messName: "Annapurna Mess", displayName: "Asha" }] };

describe("student", () => {
  it("opens the student home for a signed-in student, with the mess the server returned", async () => {
    installFakeApi({ "GET /auth/me": { body: studentUser }, "GET /student/me": { body: studentMe }, ...portal });
    await renderRouter(tree, { initialUrl: "/" });
    await waitFor(() => expect(screen).toHavePathname("/student-home"));
    await screen.findByText("Annapurna Mess");
    expect(screen.getByText("Namaste, Asha!")).toBeTruthy();
  });

  it("sends a signed-in account with no role anywhere to the no-access screen", async () => {
    installFakeApi({ "GET /auth/me": { body: studentUser }, "GET /student/me": { body: { memberships: [] } } });
    await renderRouter(tree, { initialUrl: "/" });
    await waitFor(() => expect(screen).toHavePathname("/unsupported"));
    await screen.findByText("No access in this app");
  });

  it("signs in with phone and WhatsApp code, then checks the session", async () => {
    let signedIn = false;
    const { calls } = installFakeApi({
      "GET /auth/me": () => (signedIn ? { body: studentUser } : NO_SESSION),
      "GET /student/me": () => (signedIn ? { body: studentMe } : NO_SESSION),
      "POST /auth/student/login": () => ((signedIn = true), { body: studentMe }),
    });
    await renderRouter(tree, { initialUrl: "/login" });
    await fireEvent.press(await screen.findByText("I am a student"));
    await screen.findByText("Student sign-in");
    await fireEvent.changeText(screen.getByLabelText("Phone number"), "98765 43210");
    await fireEvent.changeText(screen.getByLabelText("6-digit code"), "12");
    await fireEvent.press(screen.getByText("Sign in"));
    expect(calls.some((c) => c.key === "POST /auth/student/login")).toBe(false);
    await fireEvent.changeText(screen.getByLabelText("6-digit code"), "123456");
    await fireEvent.press(screen.getByText("Sign in"));
    await waitFor(() => expect(screen).toHavePathname("/student-home"));
    const body = JSON.parse(String(calls.find((c) => c.key === "POST /auth/student/login")?.init.body));
    expect(body.code).toBe("123456");
    expect(body.phone).toMatch(/^\+91/);
  });

  it("explains a wrong or expired code with the server's message", async () => {
    installFakeApi({
      "GET /auth/me": NO_SESSION,
      "GET /student/me": NO_SESSION,
      "POST /auth/student/login": { status: 401, body: { error: { code: "INVALID_CODE", message: "That code is not right or has expired. Send LOGIN to your mess on WhatsApp for a new one", requestId: "req-s" } } },
    });
    await renderRouter(tree, { initialUrl: "/student-login" });
    await fireEvent.changeText(await screen.findByLabelText("Phone number"), "9876543210");
    await fireEvent.changeText(screen.getByLabelText("6-digit code"), "123456");
    await fireEvent.press(screen.getByText("Sign in"));
    await screen.findByText(/That code is not right or has expired/);
    await screen.findByText("Reference: req-s");
  });

  it("reports a session the phone did not keep, instead of a silent bounce", async () => {
    installFakeApi({ "GET /auth/me": NO_SESSION, "GET /student/me": NO_SESSION, "POST /auth/student/login": { body: studentMe } });
    await renderRouter(tree, { initialUrl: "/student-login" });
    await fireEvent.changeText(await screen.findByLabelText("Phone number"), "9876543210");
    await fireEvent.changeText(screen.getByLabelText("6-digit code"), "123456");
    await fireEvent.press(screen.getByText("Sign in"));
    await screen.findByText(/did not keep the sign-in/);
    expect(screen).toHavePathname("/student-login");
  });
});

describe("phone entry", () => {
  const { toInternationalPhone } = require("../lib/format");
  it("adds +91 to a plain Indian mobile and leaves other forms to the server", () => {
    expect(toInternationalPhone("98765 43210")).toBe("+919876543210");
    expect(toInternationalPhone("09876543210")).toBe("+919876543210");
    expect(toInternationalPhone("919876543210")).toBe("+919876543210");
    expect(toInternationalPhone("+91 98765-43210")).toBe("+919876543210");
    expect(toInternationalPhone("+14155550123")).toBe("+14155550123");
    expect(toInternationalPhone("12345")).toBe("12345");
  });
});


const open = (livePass: unknown = null, collected = false) => ({ body: { timeZone: "Asia/Kolkata", eligible: true, meals: [{ date: "2026-12-25", mealTypeId: MEAL, mealName: "Lunch", startsAt: "2026-12-25T06:30:00Z", endsAt: "2026-12-25T08:00:00Z", livePass, collected }] } });
const base = { "GET /auth/me": { body: studentUser }, "GET /student/me": { body: studentMe }, ...portal };
const sent = (calls: { key: string; init: { body?: unknown } }[], key: string) => JSON.parse(String(calls.find((c) => c.key === key)?.init.body));

describe("student home, bill and menu", () => {
  it("shows the real meal plan and what is due", async () => {
    installFakeApi(base);
    await renderRouter(tree, { initialUrl: "/student-home" });
    await screen.findByText("Full thali");
    expect(screen.getByText("₹1,250")).toBeTruthy();
  });
  it("shows the bill with the UPI QR and the payments the owner recorded, and says a scan is not a payment", async () => {
    installFakeApi(base);
    await renderRouter(tree, { initialUrl: "/student-bill" });
    await screen.findByLabelText("UPI QR code to pay ₹1,250");
    expect(screen.getByText("Open my UPI app")).toBeTruthy();
    expect(screen.getByText(/marked paid only when your mess records/)).toBeTruthy();
    expect(screen.getByText(/10 Dec .*UPI|UPI$/)).toBeTruthy();
  });
  it("with nothing due, shows no QR", async () => {
    installFakeApi({ ...base, "GET /student/messes/m1/bill": { body: { messName: "Annapurna Mess", studentName: "Asha", duePaise: 0, recentPayments: [], payment: null } } });
    await renderRouter(tree, { initialUrl: "/student-bill" });
    await screen.findByText("You have nothing to pay.");
    expect(screen.queryByText("Open my UPI app")).toBeNull();
    expect(screen.getByText("No payment has been recorded yet.")).toBeTruthy();
  });
  it("shows the published menu", async () => {
    installFakeApi({ ...base, "GET /student/messes/m1/menu": { body: { mess: { id: "m1", name: "A" }, now: "", businessDate: "2026-12-25", timeZone: "Asia/Kolkata", days: [{ date: "2026-12-25", closure: null, meals: [{ mealTypeId: MEAL, name: "Lunch", note: null, version: 1, service: { phase: "OPEN", startsAt: "2026-12-25T06:30:00Z", endsAt: "2026-12-25T08:00:00Z", locksAt: "" }, items: [{ id: "i1", name: "Dal", description: null, note: null }] }] }] } } });
    await renderRouter(tree, { initialUrl: "/student-menu" });
    await screen.findByText("• Dal");
  });
});

describe("student meal pass", () => {
  it("shows a QR for an open meal and sends replace=false when none is out", async () => {
    const pass = { passId: "p1", token: "AHV1.x", qr: { size: 21, rows: Array.from({ length: 21 }, () => "101010101010101010101") }, studentName: "Asha", date: "2026-12-25", mealTypeId: MEAL, mealName: "Lunch", validFrom: "2026-12-25T06:00:00Z", validUntil: "2026-12-25T08:00:00Z", replaced: 0 };
    const { calls } = installFakeApi({ ...base, "GET /student/messes/m1/meal-passes/open": open(), "POST /student/messes/m1/meal-passes": { status: 201, body: pass } });
    await renderRouter(tree, { initialUrl: "/student-pass" });
    await fireEvent.press(await screen.findByText("Show pass for Lunch"));
    await screen.findByLabelText("Meal pass for Lunch");
    expect(sent(calls, "POST /student/messes/m1/meal-passes")).toEqual({ date: "2026-12-25", mealTypeId: MEAL, replace: false });
  });
  it("requires the replace button when a pass is already out, and offers nothing for a collected meal", async () => {
    installFakeApi({ ...base, "GET /student/messes/m1/meal-passes/open": open({ issuedAt: "", channel: "WHATSAPP" }) });
    await renderRouter(tree, { initialUrl: "/student-pass" });
    await screen.findByText("Replace pass for Lunch");
    expect(screen.queryByText("Show pass for Lunch")).toBeNull();
  });
  it("a collected meal has no pass button", async () => {
    installFakeApi({ ...base, "GET /student/messes/m1/meal-passes/open": open(null, true) });
    await renderRouter(tree, { initialUrl: "/student-pass" });
    await screen.findByText("You have already collected this meal.");
    expect(screen.queryByText("Show pass for Lunch")).toBeNull();
  });
});

describe("student delivery", () => {
  const view = (over: Record<string, unknown> = {}) => ({ body: { delivery: { stopId: "stop1", messName: "A", studentFirstName: "Asha", serviceDate: "2026-12-25", status: "ON_THE_WAY", stopsAhead: 1, partnerLocation: { latitude: 18.5, longitude: 73.8, ageSeconds: 5 }, destination: { latitude: 18.51, longitude: 73.81 }, eta: { minutes: 12, approximate: true, method: "ROAD" }, etaUnavailableReason: null, canConfirm: false, confirmedAt: null, ...over } } });
  it("says when nothing is planned", async () => {
    installFakeApi({ ...base, "GET /student/messes/m1/delivery": { body: { delivery: null } } });
    await renderRouter(tree, { initialUrl: "/student-delivery" });
    await screen.findByText("No delivery is planned for you right now.");
  });
  it("shows an on-the-way delivery with an honest estimate", async () => {
    installFakeApi({ ...base, "GET /student/messes/m1/delivery": view() });
    await renderRouter(tree, { initialUrl: "/student-delivery" });
    await screen.findByText("About 12 min by road (estimate)");
    expect(screen.getByText("1 delivery before yours")).toBeTruthy();
  });
  it("shows when the partner's position was last updated", async () => {
    installFakeApi({ ...base, "GET /student/messes/m1/delivery": view({ partnerLocation: { latitude: 18.5, longitude: 73.8, ageSeconds: 90 } }) });
    await renderRouter(tree, { initialUrl: "/student-delivery" });
    await screen.findByText("Location updated 2 min ago");
  });
  it("draws the road route the server gives for the student's own address, and says so when there is none", async () => {
    installFakeApi({ ...base, "GET /student/messes/m1/delivery": view() });
    await renderRouter(tree, { initialUrl: "/student-delivery" });
    await screen.findByText(/Road route unavailable right now/);
    installFakeApi({ ...base, "GET /student/messes/m1/delivery": view({ route: { coordinates: [[73.8, 18.5], [73.81, 18.51]], distanceM: 2300 } }) });
    await renderRouter(tree, { initialUrl: "/student-delivery" });
    await screen.findByText("Road route about 2.3 km");
  });
  it("says the time is by road when the server worked it out from the road", async () => {
    installFakeApi({ ...base, "GET /student/messes/m1/delivery": view({ eta: { minutes: 9, approximate: true, method: "ROAD" } }) });
    await renderRouter(tree, { initialUrl: "/student-delivery" });
    await screen.findByText("About 9 min by road (estimate)");
  });
  it("keeps the last delivery on screen, and says it is old, when a refresh fails (no signal)", async () => {
    let n = 0;
    installFakeApi({ ...base, "GET /student/messes/m1/delivery": () => (++n === 1 ? view() : { status: 503, body: { error: { code: "X", message: "down" } } }) });
    await renderRouter(tree, { initialUrl: "/student-delivery" });
    await screen.findByText("About 12 min by road (estimate)");
    await act(async () => {
      await jest.advanceTimersByTimeAsync(16_000); // the screen re-reads every 15 s while it is open
    });
    await screen.findByText("Could not refresh. Showing the last data that loaded.");
    expect(screen.getByText("About 12 min by road (estimate)")).toBeTruthy();
  });
  it("explains why there is no estimate instead of inventing one", async () => {
    installFakeApi({ ...base, "GET /student/messes/m1/delivery": view({ eta: null, etaUnavailableReason: "STALE_LOCATION", partnerLocation: null }) });
    await renderRouter(tree, { initialUrl: "/student-delivery" });
    await screen.findByText("The partner's last position is too old to estimate.");
    expect(screen.queryByText(/About \d+ min/)).toBeNull();
  });
  it("lets the student confirm receipt once it is delivered", async () => {
    const { calls } = installFakeApi({ ...base, "GET /student/messes/m1/delivery": view({ status: "DELIVERED", canConfirm: true, partnerLocation: null, eta: null, etaUnavailableReason: "NOT_ON_THE_WAY" }), "POST /student/messes/m1/delivery/stop1/received": { body: { confirmed: true, alreadyConfirmed: false, confirmedAt: "" } } });
    await renderRouter(tree, { initialUrl: "/student-delivery" });
    await fireEvent.press(await screen.findByText("Yes, I received it"));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /student/messes/m1/delivery/stop1/received")).toBe(true));
  });
});

describe("several messes", () => {
  it("asks which mess before showing anything", async () => {
    installFakeApi({ ...base, "GET /student/me": { body: { memberships: [...studentMe.memberships, { membershipId: "mm2", messId: "m2", messName: "Shree Mess", displayName: "Asha" }] } } });
    await renderRouter(tree, { initialUrl: "/student-home" });
    await screen.findByText("Choose your mess");
    await fireEvent.press(screen.getByLabelText("Open Annapurna Mess"));
    await screen.findByText("Full thali");
  });
});

describe("student attendance", () => {
  const att = (days: string) => ({ body: { month: "2026-12", daysInMonth: 31, businessDate: "2026-12-25", days, present: 2, absent: 1, leave: 1, monthsWithRecords: ["2026-12"] } });
  it("shows the month's days and counts, and asks the server for the earlier month", async () => {
    const days = "PPAL" + "-".repeat(27);
    installFakeApi({ ...base, "GET /student/messes/m1/attendance": ({ url }) => (url.includes("month=2026-11") ? { body: { ...att(days).body, month: "2026-11", days: "-".repeat(30), present: 0, absent: 0, leave: 0 } } : att(days)) });
    await renderRouter(tree, { initialUrl: "/student-attendance" });
    await screen.findByText("2 present · 1 absent · 1 on leave");
    expect(screen.getByLabelText("Day 3: Absent")).toBeTruthy();
    expect(screen.getByLabelText("Day 4: On leave")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Earlier month"));
    await screen.findByText("Nothing was recorded this month.");
  });
});

describe("student address and map point", () => {
  const addr = (over: object = {}) => ({ body: { studentId: "mm1", saved: false, updatedAt: null, preference: "MESS_PICKUP", line1: null, area: null, landmark: null, city: null, pinCode: null, latitude: null, longitude: null, instructions: null, ...over } });
  const fill = async () => {
    await fireEvent.press(await screen.findByText("Home delivery"));
    await fireEvent.changeText(screen.getByLabelText("Flat / room / address line"), "Flat 4B");
    await fireEvent.changeText(screen.getByLabelText("Area"), "Kothrud");
    await fireEvent.changeText(screen.getByLabelText("City"), "Pune");
    await fireEvent.changeText(screen.getByLabelText("PIN code"), "411038");
  };
  it("fills the map point from the phone's position and saves it with the address", async () => {
    const { calls } = installFakeApi({ ...base, "GET /student/messes/m1/delivery-address": addr(), "PUT /student/messes/m1/delivery-address": addr({ saved: true }) });
    await renderRouter(tree, { initialUrl: "/student-address" });
    await fill();
    await fireEvent.press(screen.getByText("Use my location here"));
    await screen.findByText("A map point is set for this address.");
    await fireEvent.press(screen.getByText("Save address"));
    await waitFor(() => expect(sent(calls, "PUT /student/messes/m1/delivery-address")).toMatchObject({ preference: "HOME_DELIVERY", city: "Pune", latitude: 18.5074, longitude: 73.8077 }));
  });
  it("explains a refused location permission and still lets the address be saved without a point", async () => {
    const { location } = require("../test/native-mocks");
    location.requestForegroundPermissionsAsync.mockImplementationOnce(async () => ({ granted: false, canAskAgain: true }));
    const { calls } = installFakeApi({ ...base, "GET /student/messes/m1/delivery-address": addr(), "PUT /student/messes/m1/delivery-address": addr({ saved: true }) });
    await renderRouter(tree, { initialUrl: "/student-address" });
    await fill();
    await fireEvent.press(screen.getByText("Use my location here"));
    await screen.findByText(/Location permission was not given/);
    await fireEvent.press(screen.getByText("Save address"));
    await waitFor(() => expect(sent(calls, "PUT /student/messes/m1/delivery-address")).toMatchObject({ latitude: null, longitude: null }));
  });
  it("refuses half a map point and a latitude that is not a number", async () => {
    const { calls } = installFakeApi({ ...base, "GET /student/messes/m1/delivery-address": addr() });
    await renderRouter(tree, { initialUrl: "/student-address" });
    await fill();
    await fireEvent.changeText(screen.getByLabelText("Latitude"), "abc");
    await fireEvent.press(screen.getByText("Save address"));
    await screen.findByText("Latitude and longitude must be numbers");
    await fireEvent.changeText(screen.getByLabelText("Latitude"), "18.5");
    await fireEvent.press(screen.getByText("Save address"));
    await screen.findByText("Give both latitude and longitude, or neither");
    expect(calls.some((c) => c.key.startsWith("PUT"))).toBe(false);
  });
});
