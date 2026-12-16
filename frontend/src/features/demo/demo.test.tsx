import { screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, buildUrl } from "../../lib/api-client";
import { currentUrl, renderApp } from "../../test/render";
import { buildDemo } from "./demo-data";
import { MESS_ID, startDemo, stopDemo } from "./demo-mode";
import { cancelSkip, demoState, resetDemo, skipMeal, studentBalance } from "./demo-server";

/** Demo Mode must never touch the network: any fetch at all fails the test. */
const network = vi.fn(() => Promise.reject(new Error("the demo called the server")));
const m = `/m/${MESS_ID}`;

beforeEach(() => vi.stubGlobal("fetch", network));
afterEach(() => {
  expect(network).not.toHaveBeenCalled();
  stopDemo();
  resetDemo();
  vi.unstubAllGlobals();
  network.mockClear();
});

async function settled() {
  await waitFor(() => expect(screen.queryAllByRole("status", { name: /loading/i })).toHaveLength(0));
  await new Promise((r) => setTimeout(r, 60));
  await waitFor(() => expect(document.body.textContent).not.toMatch(/Loading/));
}
const problems = () => document.body.textContent?.match(/Could not load[^.]*|Something went wrong|does not exist|switched off in the demo|Page not found/g) ?? [];

describe("demo data", () => {
  it("is fictional, complete and the same every time", () => {
    const a = buildDemo();
    const b = buildDemo();
    expect(a.students).toEqual(b.students);
    expect(a.students).toHaveLength(40);
    expect(a.students.every((s) => s.phone.startsWith("+9100000"))).toBe(true);
    expect(a.staff.filter((s) => s.role === "KITCHEN_STAFF")).toHaveLength(3);
    expect(a.cycles).toHaveLength(3);
    expect(a.items.length).toBeGreaterThanOrEqual(15);
    expect(new Set(a.attendance.map((r) => r.date)).size).toBe(14);
    expect(a.items.every((i) => a.movements.filter((mv) => mv.itemId === i.id).at(-1)?.balanceAfter === i.balance)).toBe(true);
  });
});

describe("demo mode screens", () => {
  it("offers the server's demo account with its credentials, and signs in to it for real", async () => {
    const calls: [string, unknown][] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      calls.push([url, init?.body ? JSON.parse(String(init.body)) : null]);
      const body = url.endsWith("/auth/demo") ? { enabled: true, email: "messwala@demo.aaharvatika.invalid", password: "public demo password" } : { error: { code: "INVALID_CREDENTIALS", message: "x" } };
      return Promise.resolve(new Response(JSON.stringify(body), { status: url.endsWith("/auth/demo") ? 200 : 401 }));
    });
    const { user } = renderApp("/demo");
    expect(await screen.findByText("public demo password")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Sign in to the demo account" }));
    await waitFor(() => expect(calls.find(([url]) => url.endsWith("/auth/login"))?.[1]).toEqual({ email: "messwala@demo.aaharvatika.invalid", password: "public demo password" }));
  });

  it.each([
    "today", "students", "students?subscription=none", "setup", "staff", "closures", "whatsapp", "menu", "attendance", "inventory", "menus", "menus/publications",
    "menus/share", "menus/templates", "collections", "shortages", "activity", "reports", "analytics", "notifications", "billing", "billing/accounts",
    "profile", "expenses", "billing/subscriptions", "billing/adjustments", "billing/cycles", "billing/plans", "billing/items", "billing/policy",
  ])("messwala: %s loads", async (path) => {
    startDemo("MESSWALA");
    renderApp(`${m}/${path}`);
    await screen.findByRole("complementary", { name: "Demo mode" });
    await settled();
    expect(problems()).toEqual([]);
  });

  it("messwala: lists are filled, not merely free of errors", async () => {
    startDemo("MESSWALA");
    renderApp(`${m}/billing/subscriptions`);
    await settled();
    expect(screen.queryByText("No subscriptions")).toBeNull();
    expect((await screen.findAllByText(/Full Meals/)).length).toBeGreaterThan(10);
  });

  it("messwala: detail screens load", async () => {
    startDemo("MESSWALA");
    const s = demoState();
    for (const path of [`students/${s.students[0]!.id}`, `inventory/${s.items[0]!.id}`, `billing/accounts/${s.students[0]!.id}`, `billing/cycles/${s.cycles[0]!.id}`, `billing/plans/${s.plans[0]!.planId}`, `menus/days/${s.today}`, `collections/${s.collections[0]!.id}`]) {
      const view = renderApp(`${m}/${path}`);
      await settled();
      expect([path, problems()]).toEqual([path, []]);
      view.client.clear();
      document.body.innerHTML = "";
    }
  });

  it.each(["today", "menu", "collect", "notifications"])("kitchen: %s loads", async (path) => {
    startDemo("KITCHEN_STAFF");
    renderApp(`/kitchen/${path}`);
    await screen.findByRole("complementary", { name: "Demo mode" });
    await settled();
    expect(problems()).toEqual([]);
  });

  it("is entered from the sign-in page and left again", async () => {
    // Before the demo starts, two real requests are expected: "who am I" and "is there a demo account".
    const server = vi.fn((url: string) =>
      Promise.resolve(
        url.endsWith("/auth/demo")
          ? new Response(JSON.stringify({ enabled: false }), { status: 200 })
          : new Response(JSON.stringify({ error: { code: "UNAUTHENTICATED", message: "x" } }), { status: 401 }),
      ),
    );
    vi.stubGlobal("fetch", server);
    const { user } = renderApp("/login");
    await user.click(await screen.findByRole("link", { name: "Try Demo" }));
    const enter = await screen.findByRole("button", { name: "Enter as Kitchen staff" });
    await waitFor(() => expect(server.mock.calls.some(([url]) => url.endsWith("/auth/demo"))).toBe(true));
    vi.stubGlobal("fetch", network);
    await user.click(enter);
    await waitFor(() => expect(currentUrl()).toBe("/kitchen/today"));
    await user.click(screen.getByRole("button", { name: /DEMO MODE/ }));
    await user.click(screen.getByRole("link", { name: "Student WhatsApp preview" }));
    await user.click(await screen.findByRole("button", { name: "Get meal pass" }));
    expect(screen.getByRole("log").textContent).toMatch(/simulated/);
  });

  it("answers every quick reply in the student chat and clears it for another student", async () => {
    startDemo("MESSWALA");
    const { user } = renderApp("/demo/student");
    const chat = await screen.findByRole("log", { name: "Simulated chat" });
    for (const name of [/Today's menu/, /Get meal pass/, /^Skip /, /Cancel skip/, /Billing message/]) await user.click(screen.getByRole("button", { name }));
    for (const text of ["Breakfast", "Lunch", "Dinner", "Today", "Fictional amount."]) expect(chat.textContent).toContain(text);
    await user.selectOptions(screen.getByLabelText("Fictional student"), screen.getAllByRole("option")[1]!);
    expect(chat.textContent).not.toContain("Breakfast");
    expect(screen.getByRole("link", { name: "Back to the dashboard" })).toBeTruthy();
  });

  it("simulates a scan at the counter", async () => {
    startDemo("KITCHEN_STAFF");
    const { user } = renderApp("/kitchen/collect");
    await user.click(await screen.findByRole("button", { name: "Simulate a scan (demo)" }));
    expect(await screen.findByText("Meal collected")).toBeTruthy();
  });

  it("keeps roles apart, refuses unknown actions and turns downloads off", async () => {
    startDemo("KITCHEN_STAFF");
    await expect(api(`/messes/${MESS_ID}/students`)).rejects.toMatchObject({ code: "FORBIDDEN" });
    startDemo("MESSWALA");
    await expect(api("/kitchen/today")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(api("/messes/11111111-1111-4111-8111-111111111111/students")).rejects.toMatchObject({ code: "DEMO_UNAVAILABLE" });
    await expect(api(`/messes/${MESS_ID}/billing/cycles/open`, { method: "POST", body: {} })).rejects.toMatchObject({ code: "DEMO_UNAVAILABLE" });
    expect(buildUrl("/x.csv", {}).startsWith("data:")).toBe(true);
  });

  it("applies each simulated action, and reset puts the data back", async () => {
    const M = `/messes/${MESS_ID}`;
    const post = (path: string, body: unknown, method: "POST" | "PUT" = "POST") => api<Record<string, unknown>>(path, { method, body });
    startDemo("KITCHEN_STAFF");
    const lunch = "de000000-0002-4000-8000-000000000002";
    await post("/kitchen/cooking", { mealTypeId: lunch, status: "COOKING" });
    const shortage = await post("/kitchen/shortages", { mealTypeId: lunch, itemNames: ["Dal"] });

    startDemo("MESSWALA");
    const s = demoState();
    const today = await api<{ meals: { cooking: { status: string } }[] }>(`${M}/today`);
    expect(today.meals[1]!.cooking.status).toBe("COOKING"); // set in the kitchen, seen by the messwala
    expect(await post(`${M}/shortages/${String(shortage["id"])}/authorize`, {})).toMatchObject({ status: "AUTHORIZED" });

    const item = s.items[0]!;
    const before = item.balance;
    await post(`${M}/inventory/items/${item.id}/movements`, { kind: "USAGE", quantity: 2 });
    expect(item.balance).toBe(before - 2);

    const kitchen3 = s.staff[3]!.id;
    const record = await post(`${M}/attendance`, { memberId: kitchen3, date: s.today, status: "PRESENT" });
    expect(await post(`${M}/attendance/records/${String(record["id"])}`, { status: "ABSENT", reason: "demo" }, "PUT")).toMatchObject({ status: "ABSENT", corrected: true });

    const student = s.students[0]!;
    const owed = studentBalance(student.id);
    await post(`${M}/billing/accounts/${student.id}/payments`, { amountPaise: 50_000, method: "CASH", receivedOn: s.today });
    expect(studentBalance(student.id)).toBe(owed - 50_000);
    expect(await post(`${M}/notifications/read`, { all: true })).toEqual({ unread: 0 });

    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${s.today}T08:00:00+05:30`) }); // before the lunch cutoff
    expect(skipMeal(student.id, lunch)).toBe(true);
    cancelSkip(student.id, lunch);
    expect(s.skips.at(-1)!.cancellation).not.toBeNull();
    vi.useRealTimers();

    resetDemo();
    expect(demoState().items[0]!.balance).toBe(before);
    expect(studentBalance(student.id)).toBe(owed);
  });
});
