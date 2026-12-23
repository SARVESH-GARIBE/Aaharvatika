import type { OwnAttendanceResponse } from "@aaharvatika/shared";
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { membership, MESS_K, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const mine = (today: OwnAttendanceResponse["today"]): OwnAttendanceResponse => ({
  date: "2026-12-20",
  today,
  month: { month: "2026-12", present: today === "PRESENT" ? 4 : 3, absent: 1, onLeave: 0, records: [] },
});

describe("a staff member's own attendance on the kitchen screen", () => {
  it("marks themselves present once and offers the WhatsApp link", async () => {
    const api = signedIn([membership({ messId: MESS_K, messName: "Kitchen Mess", role: "KITCHEN_STAFF" })]);
    api.on("GET", "/kitchen/attendance", ok(mine(null)));
    api.on("POST", "/kitchen/attendance", ok(mine("PRESENT"), 201));
    api.on("GET", "/whatsapp/owner-link", ok({ linked: false, phoneMasked: null, linkedAt: null, lastUsedAt: null, deliveryEnabled: true }));
    const { user } = renderApp("/kitchen/today");
    const card = await screen.findByRole("region", { name: "My attendance" });
    expect(await within(card).findByText("Today: not marked")).toBeTruthy();
    await user.click(within(card).getByRole("button", { name: "Mark me present" }));
    expect(await within(card).findByText("Today: Present")).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Mark me present" })).toBeNull();
    expect(within(card).getByText("This month: present 4, absent 1, on leave 0")).toBeTruthy();
    expect(api.callsTo("POST", "/kitchen/attendance").map((c) => c.body)).toEqual([{}]);
    const link = await screen.findByRole("region", { name: "Attendance on WhatsApp" });
    expect(await within(link).findByText(/send PRESENT to mark yourself present/)).toBeTruthy();
    expect(link.textContent).not.toMatch(/dues|shortage/i);
  });

  it("checks out once after checking in, showing both times", async () => {
    const api = signedIn([membership({ messId: MESS_K, messName: "Kitchen Mess", role: "KITCHEN_STAFF" })]);
    const checkedIn = { ...mine("PRESENT"), checkInAt: "2026-12-20T03:30:00.000Z", checkOutAt: null };
    api.on("GET", "/kitchen/attendance", ok(checkedIn));
    api.on("POST", "/kitchen/attendance/checkout", ok({ ...checkedIn, checkOutAt: "2026-12-20T11:30:00.000Z" }));
    api.on("GET", "/whatsapp/owner-link", ok({ linked: false, phoneMasked: null, linkedAt: null, lastUsedAt: null, deliveryEnabled: true }));
    const { user } = renderApp("/kitchen/today");
    const card = await screen.findByRole("region", { name: "My attendance" });
    expect(await within(card).findByText(/^Checked in /)).toBeTruthy();
    await user.click(within(card).getByRole("button", { name: "Check out" }));
    expect(await within(card).findByText(/, out /)).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Check out" })).toBeNull();
    expect(api.callsTo("POST", "/kitchen/attendance/checkout").map((c) => c.body)).toEqual([{}]);
  });
});
