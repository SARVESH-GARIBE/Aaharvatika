import type { TodayMealView, TodayResponse } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fail, membership, MESS_A, MESS_K, ok, signedIn, type FakeApi } from "../../test/fake-api";
import { BREAKFAST, collected, COLLECT_API, kitchenSummary, LUNCH, SUMMARY_API, TODAY, TOKEN_A, TOKEN_B, TZ } from "../../test/meal-fixtures";
import { currentUrl, renderApp } from "../../test/render";

const kitchenOnly = () => [membership({ messId: MESS_K, messName: "Kitchen Mess", role: "KITCHEN_STAFF" })];

const TODAY_API = "/kitchen/today";
const todayMeal = (mealTypeId: string, name: string, phase: "ENDED" | "IN_SERVICE", expectedTotal: number): TodayMealView => ({
  mealTypeId,
  name,
  closed: false,
  closure: null,
  menu: null,
  service: { phase, startsAt: `${TODAY}T06:30:00.000Z`, endsAt: `${TODAY}T09:00:00.000Z`, locksAt: `${TODAY}T06:00:00.000Z` },
  counts: { basis: "CUTOFF_PASSED", cutoffAt: null, scheduled: expectedTotal, skipped: 0, extraMeals: 0, guests: 0, expectedStudents: expectedTotal, expectedTotal, collected: 0, remaining: expectedTotal },
  items: [],
  cooking: { status: "READY", updatedAt: null, updatedByName: null },
});
const kitchenToday = (): TodayResponse => ({
  mess: { id: MESS_K, name: "Kitchen Mess" },
  now: `${TODAY}T07:00:00.000Z`,
  businessDate: TODAY,
  timeZone: TZ,
  date: TODAY,
  plansInUse: true,
  meals: [todayMeal(BREAKFAST, "Breakfast", "ENDED", 45), todayMeal(LUNCH, "Lunch", "IN_SERVICE", 60)],
  attention: [],
});

function setup(o: { summary?: Parameters<FakeApi["on"]>[2]; collect?: Parameters<FakeApi["on"]>[2] } = {}): FakeApi {
  const api = signedIn(kitchenOnly());
  api.on("GET", TODAY_API, ok(kitchenToday()));
  api.on("GET", SUMMARY_API, o.summary ?? ok(kitchenSummary()));
  api.on("POST", COLLECT_API, o.collect ?? ok(collected(), 201));
  return api;
}

const field = () => screen.getByLabelText("Meal pass code") as HTMLInputElement;
const result = () => screen.getByRole("status", { name: "Scan result" });

async function scan(user: ReturnType<typeof renderApp>["user"], text: string) {
  await user.type(field(), `${text}{Enter}`);
}

describe("kitchen meal collection: scanning", () => {
  it("records a scanned pass: sends only the token to the kitchen route, shows the display name and meal, and is ready again", async () => {
    const api = setup();
    const { user } = renderApp("/kitchen/collect");
    expect(await screen.findByRole("heading", { name: "Collect meals", level: 1 })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(field()));

    await scan(user, ` ${TOKEN_A} `);
    await waitFor(() => expect(within(result()).getByText("Ravi K.")).toBeTruthy());
    expect(result().textContent).toContain("Meal collected");
    expect(result().textContent).toContain("Lunch · recorded at 12:41");

    const posts = api.callsTo("POST", COLLECT_API);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toEqual({ token: TOKEN_A }); // trimmed; no mess id, no student, no meal
    expect(field().value).toBe("");
    await waitFor(() => expect(document.activeElement).toBe(field()));
    // Only kitchen routes; no mess id anywhere; never a student or member list.
    expect(new Set(api.calls.map((c) => c.path))).toEqual(new Set(["/auth/me", SUMMARY_API, TODAY_API, COLLECT_API, "/kitchen/notifications", "/kitchen/assistant"]));
    expect(JSON.stringify(api.calls)).not.toContain(MESS_K);
  });

  it("a recorded collection refreshes today's counts at once", async () => {
    const api = setup();
    const { user } = renderApp("/kitchen/collect");
    expect(await screen.findByRole("listitem", { name: "Lunch: 12 collected" })).toBeTruthy();
    api.on("GET", SUMMARY_API, ok(kitchenSummary({ meals: [{ mealTypeId: "b", name: "Breakfast", collected: 41, closed: false }, { mealTypeId: "l", name: "Lunch", collected: 13, closed: false }] })));
    await scan(user, TOKEN_A);
    expect(await screen.findByRole("listitem", { name: "Lunch: 13 collected" })).toBeTruthy();
    expect(screen.getByText("54")).toBeTruthy(); // total
    expect(api.callsTo("GET", SUMMARY_API).length).toBe(2);
  });

  it("an empty field asks for a pass; a code that is not a pass is refused without a request", async () => {
    const api = setup();
    const { user } = renderApp("/kitchen/collect");
    await screen.findByRole("heading", { name: "Collect meals" });
    await user.click(screen.getByRole("button", { name: "Record" }));
    expect(screen.getByText("Scan the student's meal pass, or type its code.")).toBeTruthy();
    expect(field().getAttribute("aria-invalid")).toBe("true");

    await scan(user, "+919876500001");
    expect(result().textContent).toContain("Not a meal pass");
    expect(api.callsTo("POST", COLLECT_API)).toHaveLength(0);
  });

  it("never sends twice: a second Enter while checking is ignored, and the same pass again a moment later is not re-sent", async () => {
    let release!: () => void;
    const api = setup({ collect: () => new Promise((resolve) => (release = () => resolve(ok(collected(), 201)))) });
    const { user } = renderApp("/kitchen/collect");
    await screen.findByRole("heading", { name: "Collect meals" });
    await scan(user, TOKEN_A);
    expect(await screen.findByText("Checking the pass…")).toBeTruthy();
    expect((screen.getByRole("button", { name: /Checking/ }) as HTMLButtonElement).disabled).toBe(true);
    await user.type(field(), `${TOKEN_B}{Enter}`); // the next student's code waits in the field
    expect(api.callsTo("POST", COLLECT_API)).toHaveLength(1);
    expect(field().value).toBe(TOKEN_B);
    release();
    await waitFor(() => expect(result().textContent).toContain("Ravi K."));

    await user.clear(field());
    await scan(user, TOKEN_A); // the scanner read the same pass again
    expect(api.callsTo("POST", COLLECT_API)).toHaveLength(1);
    expect(result().textContent).toContain("was just scanned again, so it was not sent twice");
  });

  it.each([
    ["PASS_USED", 409, undefined, "Pass already used", "The student needs a new pass."],
    ["PASS_INVALID", 404, undefined, "Pass not valid", "Ask the student for a new pass."],
    ["PASS_EXPIRED", 409, undefined, "Pass expired", "The collection time for this meal is over."],
    ["PASS_NOT_YET_VALID", 409, { validFrom: "2026-12-07T06:00:00.000Z" }, "Too early", "This pass can be used from 11:30."],
    ["ALREADY_COLLECTED", 409, { collectedAt: "2026-12-07T07:11:00.000Z", studentName: "Ravi K." }, "Already collected", "Ravi K. already collected this meal at 12:41."],
    ["MEAL_NOT_AVAILABLE", 409, { reason: "CLOSED" }, "Meal not available", "The mess is closed for this meal."],
    ["TOO_MANY_REQUESTS", 429, undefined, "Too many scans", "Wait a moment, then scan again."],
  ])("explains %s", async (code, status, details, title, text) => {
    setup({ collect: fail(status, code, details) });
    const { user } = renderApp("/kitchen/collect");
    await screen.findByRole("heading", { name: "Collect meals" });
    await scan(user, TOKEN_A);
    await waitFor(() => expect(result().textContent).toContain(title));
    expect(result().textContent).toContain(text);
    expect(result().textContent).not.toContain("server says");
    await waitFor(() => expect(document.activeElement).toBe(field()));
  });

  it("a lost answer says the collection may or may not be recorded, and the pass can be scanned again", async () => {
    const api = setup({ collect: () => Promise.reject(new TypeError("offline")) });
    const { user } = renderApp("/kitchen/collect");
    await screen.findByRole("heading", { name: "Collect meals" });
    await scan(user, TOKEN_A);
    await waitFor(() => expect(result().textContent).toContain("No answer from the server"));
    expect(result().textContent).toContain("may not have been recorded");
    // Scanning the same pass straight away is allowed (not treated as a repeat) and shows the real outcome.
    api.on("POST", COLLECT_API, fail(409, "PASS_USED"));
    await scan(user, TOKEN_A);
    await waitFor(() => expect(result().textContent).toContain("Pass already used"));
    expect(api.callsTo("POST", COLLECT_API)).toHaveLength(2);
  });

  it("a session that ended returns to sign-in", async () => {
    setup({ collect: fail(401, "UNAUTHENTICATED") });
    const { user } = renderApp("/kitchen/collect");
    await screen.findByRole("heading", { name: "Collect meals" });
    await scan(user, TOKEN_A);
    await waitFor(() => expect(currentUrl()).toBe("/login"));
  });
});

describe("kitchen meal collection: today's counts and access", () => {
  it("shows counts only, per published meal, with a total; never names who collected", async () => {
    setup();
    renderApp("/kitchen/collect");
    const list = await screen.findByRole("list", { name: "Collections per meal" });
    expect(within(list).getAllByRole("listitem").map((li) => li.getAttribute("aria-label"))).toEqual(["Breakfast: 41 collected", "Lunch: 12 collected"]);
    expect(screen.getByText("53")).toBeTruthy();
    expect(screen.getByText(/Mon, 7 Dec, 2026 · updates every 30 seconds/)).toBeTruthy();
  });

  it("shows the meal being served, how many of its plates are collected, and this counter's last scans", async () => {
    setup();
    const { user } = renderApp("/kitchen/collect");
    expect(await screen.findByText("Serving now · Lunch")).toBeTruthy();
    const soFar = screen.getByRole("region", { name: "Lunch so far" });
    expect(soFar.textContent).toContain("12 of 60 plates");
    expect(soFar.textContent).toContain("48 still to come");
    expect(screen.getByText("Scans from this screen show here.")).toBeTruthy();
    await scan(user, TOKEN_A);
    const last = await screen.findByRole("list", { name: "Last scans" });
    expect(within(last).getAllByRole("listitem").map((li) => li.textContent)).toEqual([expect.stringContaining("Ravi K.")]);
  });

  it("says so when nothing is published today, and offers a retry when the counts fail (scanning still works)", async () => {
    const api = setup({ summary: fail(500, "INTERNAL_ERROR") });
    const { user } = renderApp("/kitchen/collect");
    expect((await screen.findByRole("alert")).textContent).toContain("Could not load the counts");
    expect(screen.getByLabelText("Meal pass code")).toBeTruthy();
    api.on("GET", SUMMARY_API, ok(kitchenSummary({ meals: [] })));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No meals are published for today.")).toBeTruthy();
  });

  it("an account with no kitchen sees why, instead of a scanner", async () => {
    setup({ summary: fail(404, "NOT_FOUND") });
    renderApp("/kitchen/collect");
    expect(await screen.findByText("No kitchen is linked to this account")).toBeTruthy();
    expect(screen.queryByLabelText("Meal pass code")).toBeNull();
  });

  it("a suspended mess is explained", async () => {
    setup({ summary: fail(403, "MESS_SUSPENDED") });
    renderApp("/kitchen/collect");
    expect(await screen.findByText("This mess is suspended")).toBeTruthy();
  });

  it("the kitchen tabs switch between today, collecting and menus, and link to nothing in the Messwala Panel", async () => {
    const api = setup();
    api.on("GET", "/kitchen/published-menus", fail(500, "INTERNAL_ERROR"));
    const { user } = renderApp("/kitchen/collect");
    const nav = await screen.findByRole("navigation", { name: "Kitchen" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/kitchen/today", "/kitchen/collect", "/kitchen/menu"]);
    expect(within(nav).getByRole("link", { name: "Collect meals" }).getAttribute("aria-current")).toBe("page");
    await user.click(within(nav).getByRole("link", { name: "Published menus" }));
    await waitFor(() => expect(currentUrl()).toBe("/kitchen/menu"));
    expect(document.body.innerHTML).not.toContain(`/m/${MESS_A}`);
  });
});

describe("kitchen meal collection: camera", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "mediaDevices");
  });

  function camera(getUserMedia: () => Promise<unknown>) {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn(getUserMedia) } });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  }

  it("records a pass read by the camera once, even while it stays in view, and stops the camera when closed", async () => {
    const stop = vi.fn();
    camera(async () => ({ getTracks: () => [{ stop }] }));
    vi.stubGlobal(
      "BarcodeDetector",
      class {
        static getSupportedFormats = async () => ["qr_code"];
        detect = async () => [{ rawValue: TOKEN_A }];
      },
    );
    const api = setup();
    const { user } = renderApp("/kitchen/collect");
    await user.click(await screen.findByRole("button", { name: "Scan with camera" }));
    expect(await within(result()).findByText("Ravi K.")).toBeTruthy();
    await new Promise((r) => setTimeout(r, 700)); // several more frames with the same code in view
    expect(api.callsTo("POST", COLLECT_API)).toHaveLength(1);
    expect(api.callsTo("POST", COLLECT_API)[0]?.body).toEqual({ token: TOKEN_A });
    expect(document.activeElement).not.toBe(field()); // no keyboard popping up over the camera
    await user.click(screen.getByRole("button", { name: "Stop camera" }));
    expect(stop).toHaveBeenCalled();
  });

  it("does not send the same pass again after a slow answer while it is still in view", async () => {
    camera(async () => ({ getTracks: () => [{ stop: vi.fn() }] }));
    vi.stubGlobal(
      "BarcodeDetector",
      class {
        static getSupportedFormats = async () => ["qr_code"];
        detect = async () => [{ rawValue: TOKEN_A }];
      },
    );
    const api = setup({ collect: () => new Promise((r) => setTimeout(() => r(ok(collected(), 201)), 3_000)) });
    const { user } = renderApp("/kitchen/collect");
    await user.click(await screen.findByRole("button", { name: "Scan with camera" }));
    expect(await within(result()).findByText("Ravi K.", {}, { timeout: 5_000 })).toBeTruthy();
    await new Promise((r) => setTimeout(r, 600));
    expect(api.callsTo("POST", COLLECT_API)).toHaveLength(1);
  });

  it("releases a camera granted only after it was closed", async () => {
    const stop = vi.fn();
    let grant: (v: unknown) => void = () => undefined;
    camera(() => new Promise((r) => (grant = r)));
    setup();
    const { user } = renderApp("/kitchen/collect");
    await user.click(await screen.findByRole("button", { name: "Scan with camera" }));
    await user.click(screen.getByRole("button", { name: "Stop camera" }));
    grant({ getTracks: () => [{ stop }] });
    await waitFor(() => expect(stop).toHaveBeenCalled());
  });

  it("explains a refused camera and keeps typed codes working", async () => {
    camera(async () => {
      throw new DOMException("denied", "NotAllowedError");
    });
    const api = setup();
    const { user } = renderApp("/kitchen/collect");
    await user.click(await screen.findByRole("button", { name: "Scan with camera" }));
    expect(await screen.findByText(/Camera access was refused/)).toBeTruthy();
    await scan(user, TOKEN_A);
    await waitFor(() => expect(api.callsTo("POST", COLLECT_API)).toHaveLength(1));
  });
});
