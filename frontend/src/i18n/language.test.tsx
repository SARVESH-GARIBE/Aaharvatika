import type { CurrentUserResponse, Language } from "@aaharvatika/shared";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, me, membership, MESS_A, mockApi, ok } from "../test/fake-api";
import { renderApp } from "../test/render";

const details = { name: "Asha", email: "asha@example.com", phone: null, createdAt: "2026-01-01T00:00:00.000Z" };
const mess = { id: MESS_A, name: "Annapurna Mess", status: "ACTIVE", timeZone: "Asia/Kolkata", city: "Pune", createdAt: "2026-01-01T00:00:00.000Z" };
const PROFILE = `/m/${MESS_A}/profile`;
const DEVANAGARI = /[\u0900-\u097F]/;

/** A server that keeps ONE language per user id, like the real one. */
function server(users: Record<string, Language> = { u1: "en" }, signedInAs = "u1", role: "MESSWALA" | "KITCHEN_STAFF" = "MESSWALA") {
  const stored = { ...users };
  const api = mockApi();
  api.on("GET", "/auth/me", () => {
    const base = me([membership({ role })]);
    return ok({ ...base, user: { ...base.user, id: signedInAs }, language: stored[signedInAs] ?? "en" } satisfies CurrentUserResponse);
  });
  api.on("GET", "/auth/profile", ok(details));
  api.on("GET", `/messes/${MESS_A}`, ok(mess));
  api.on("PUT", "/auth/language", (call) => {
    stored[signedInAs] = (call.body as { language: Language }).language;
    return ok({ language: stored[signedInAs] });
  });
  return { api, stored };
}
const nav = async () => within(await screen.findByRole("navigation", { name: /^(Main|मुख्य)$/ }));

describe("the Messwala screen in each language", () => {
  it("is English by default", async () => {
    server();
    renderApp(PROFILE);
    expect(await screen.findByRole("heading", { name: "Profile & Settings" })).toBeTruthy();
    expect((await nav()).getByRole("link", { name: "Students" })).toBeTruthy();
    expect(document.querySelector("[lang]")?.getAttribute("lang")).toBe("en");
  });

  it("Marathi: the frame, the sidebar, the page and the role are in Devanagari Marathi", async () => {
    server({ u1: "mr" });
    renderApp(PROFILE);
    expect(await screen.findByRole("heading", { name: "प्रोफाइल आणि सेटिंग्ज" })).toBeTruthy();
    const main = await nav();
    expect(main.getByRole("link", { name: "विद्यार्थी" })).toBeTruthy();
    expect(main.getByRole("link", { name: "बिले" })).toBeTruthy();
    expect(main.queryByRole("link", { name: "Students" })).toBeNull();
    expect(screen.getByText("मेसवाला", { selector: "main span" })).toBeTruthy();
    expect(document.querySelector("[lang]")?.getAttribute("lang")).toBe("mr");
    expect(screen.getByLabelText("स्क्रीनची भाषा")).toBeTruthy();
  });

  it("Hindi: the same screens in Devanagari Hindi, including a page with dates and amounts", async () => {
    const { api } = server({ u1: "hi" });
    api.on("GET", `/messes/${MESS_A}/fee-reminders`, ok({
      messName: "Annapurna Mess", month: "2026-12", whatsapp: { connected: true, templateConfigured: true },
      totals: { students: 1, outstandingPaise: 200000, overdueStudents: 0, sendable: 1 },
      items: [{ memberId: "m1", studentName: "Ravi", phone: "+919876500001", month: "2026-12", totalFeePaise: 300000, paidPaise: 100000, outstandingPaise: 200000, carriedOverPaise: 0, status: "PARTIALLY_PAID", dueDate: null, lastPaymentDate: "2026-12-05", canSend: true, blockedBy: null, message: "x", lastReminder: null }],
    }));
    renderApp(`/m/${MESS_A}/fees`);
    expect(await screen.findByRole("heading", { name: "बकाया फीस" })).toBeTruthy();
    expect(await screen.findByText("आधी भरी")).toBeTruthy();
    expect(screen.getByRole("button", { name: "विद्यार्थी को बताएँ" })).toBeTruthy();
    expect(screen.getByLabelText("महीना")).toBeTruthy();
  });

  it("changes at once when a language is chosen: no reload, no sign-out, and the choice is sent to the server", async () => {
    const { api, stored } = server();
    const { user } = renderApp(PROFILE);
    await screen.findByRole("heading", { name: "Profile & Settings" });
    await user.selectOptions(screen.getByLabelText("Interface language"), "mr");
    expect(await screen.findByRole("heading", { name: "प्रोफाइल आणि सेटिंग्ज" })).toBeTruthy();
    expect((await nav()).getByRole("link", { name: "विद्यार्थी" })).toBeTruthy();
    await waitFor(() => expect(api.callsTo("PUT", "/auth/language")).toHaveLength(1));
    expect(api.callsTo("PUT", "/auth/language")[0]!.body).toEqual({ language: "mr" });
    expect(stored["u1"]).toBe("mr");
    await user.selectOptions(screen.getByLabelText("स्क्रीनची भाषा"), "hi");
    expect(await screen.findByRole("heading", { name: "प्रोफ़ाइल और सेटिंग" })).toBeTruthy();
    expect(api.callsTo("POST", "/auth/logout")).toHaveLength(0);
  });

  it("the language names are written in their own script, in every language", async () => {
    server({ u1: "hi" });
    renderApp(PROFILE);
    const select = await screen.findByLabelText("स्क्रीन की भाषा");
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["English", "मराठी", "हिन्दी"]);
  });

  it("is still there after a reload or a new sign-in (the server keeps it)", async () => {
    server();
    const first = renderApp(PROFILE);
    await screen.findByRole("heading", { name: "Profile & Settings" });
    await first.user.selectOptions(screen.getByLabelText("Interface language"), "hi");
    await screen.findByRole("heading", { name: "प्रोफ़ाइल और सेटिंग" });
    cleanup(); // the page is gone, as after a reload or on another device
    renderApp(PROFILE);
    expect(await screen.findByRole("heading", { name: "प्रोफ़ाइल और सेटिंग" })).toBeTruthy();
    expect(localStorage.getItem("language")).toBeNull();
  });

  it("two people of the same mess each see their own language", async () => {
    const shared = { u1: "mr", u2: "hi" } as Record<string, Language>;
    server(shared, "u1");
    renderApp(PROFILE);
    expect(await screen.findByRole("heading", { name: "प्रोफाइल आणि सेटिंग्ज" })).toBeTruthy();
    cleanup();
    server(shared, "u2");
    renderApp(PROFILE);
    expect(await screen.findByRole("heading", { name: "प्रोफ़ाइल और सेटिंग" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "प्रोफाइल आणि सेटिंग्ज" })).toBeNull();
  });

  it("an unknown language from the server is shown in English instead of breaking", async () => {
    const { api } = server();
    api.on("GET", "/auth/me", () => ok({ ...me(), language: "fr" }));
    renderApp(PROFILE);
    expect(await screen.findByRole("heading", { name: "Profile & Settings" })).toBeTruthy();
  });

  it("if the server cannot save it, the screen still changes and the person is told", async () => {
    const { api } = server();
    api.on("PUT", "/auth/language", fail(500, "INTERNAL_ERROR"));
    const { user } = renderApp(PROFILE);
    await screen.findByRole("heading", { name: "Profile & Settings" });
    await user.selectOptions(screen.getByLabelText("Interface language"), "mr");
    expect(await screen.findByRole("heading", { name: "प्रोफाइल आणि सेटिंग्ज" })).toBeTruthy();
    expect(await screen.findByText(/भाषा सर्व्हरवर जतन होऊ शकली नाही/)).toBeTruthy();
  });
});

describe("other screens do not inherit a Messwala's language", () => {
  it("kitchen staff stay in English even if their account's language is Marathi", async () => {
    const { api } = server({ u1: "mr" }, "u1", "KITCHEN_STAFF");
    api.on("GET", "/kitchen/published-menus", fail(500, "INTERNAL_ERROR"));
    renderApp("/kitchen/menu");
    expect(await screen.findByRole("link", { name: /today/i })).toBeTruthy(); // the kitchen frame has loaded, in English
    expect(DEVANAGARI.test(document.body.textContent ?? "")).toBe(false);
  });

  it("the old student sign-in address goes to the one sign-in page, in English", async () => {
    server({ u1: "hi" });
    renderApp("/student/sign-in");
    expect(await screen.findByRole("heading", { name: "Welcome Back!" })).toBeTruthy();
    expect(DEVANAGARI.test(document.body.textContent ?? "")).toBe(false);
  });
});
