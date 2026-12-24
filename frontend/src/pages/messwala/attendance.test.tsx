import type { AttendanceDayResponse, AttendanceMonthResponse, AttendanceRecordView } from "@aaharvatika/shared";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, membership, MESS_A, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const D = "2026-12-11";
const BASE = `/messes/${MESS_A}/attendance`;
const K1 = "0190cafe-0000-7000-8000-000000000001";
const rec = (o: Partial<AttendanceRecordView> = {}): AttendanceRecordView => ({ id: "r1", memberId: K1, name: "Kiran", date: D, status: "PRESENT", markedByName: "Owner", updatedAt: `${D}T05:00:00.000Z`, corrected: false, ...o });
const day = (record: AttendanceRecordView | null): AttendanceDayResponse => ({ date: D, businessDate: D, staff: [{ memberId: K1, name: "Kiran", active: true, record }] });
const month: AttendanceMonthResponse = { month: "2026-12", summary: [{ memberId: K1, name: "Kiran", present: 1, absent: 0, onLeave: 0 }], records: [rec()] };

describe("staff attendance page", () => {
  it("marks a day, refuses a duplicate with a clear message, and shows the monthly summary and CSV link", async () => {
    const api = signedIn();
    api.on("GET", BASE, ok(day(null)));
    api.on("GET", `${BASE}/month`, ok(month));
    api.on("POST", BASE, fail(409, "ALREADY_MARKED"));
    const { user } = renderApp(`/m/${MESS_A}/attendance`);
    const row = within(await screen.findByRole("list", { name: "Staff" })).getByRole("listitem", { name: "Kiran" });
    await user.click(within(row).getByRole("button", { name: "Present" }));
    expect(api.callsTo("POST", BASE)[0]?.body).toEqual({ date: D, memberId: K1, status: "PRESENT" });
    expect(await screen.findByText("Attendance is already marked for this date. Use Correct to change it.")).toBeTruthy();
    const byPerson = await screen.findByRole("list", { name: "Month by person" });
    expect(within(byPerson).getByRole("listitem", { name: "Kiran" }).textContent).toBe("Kiran1 present · 0 absent · 0 leave");
    expect(screen.getByRole("link", { name: "Download CSV" }).getAttribute("href")).toBe(`/api/v1${BASE}/month.csv?month=2026-12`);
    expect(screen.getByRole("group", { name: "Today" }).textContent).toMatch(/Not marked1/);
  });

  it("corrects only through Correct, with a reason", async () => {
    const api = signedIn();
    api.on("GET", BASE, ok(day(rec())));
    api.on("GET", `${BASE}/month`, ok(month));
    api.on("PUT", `${BASE}/records/r1`, ok(rec({ status: "ON_LEAVE", corrected: true })));
    const { user } = renderApp(`/m/${MESS_A}/attendance`);
    const row = within(await screen.findByRole("list", { name: "Staff" })).getByRole("listitem", { name: "Kiran" });
    expect(within(row).queryByRole("button", { name: "Absent" })).toBeNull(); // no second mark
    await user.click(within(row).getByRole("button", { name: "Correct" }));
    await user.selectOptions(screen.getByLabelText("Status"), "ON_LEAVE");
    await user.click(screen.getByRole("button", { name: "Save correction" }));
    expect(await screen.findByText("Give a reason")).toBeTruthy();
    await user.type(screen.getByLabelText("Reason"), "Leave approved");
    await user.click(screen.getByRole("button", { name: "Save correction" }));
    await waitFor(() => expect(api.callsTo("PUT", `${BASE}/records/r1`)[0]?.body).toEqual({ status: "ON_LEAVE", reason: "Leave approved" }));
  });

  it("kitchen staff have no Attendance link and the page refuses them without asking the server", async () => {
    const api = signedIn([membership({ role: "KITCHEN_STAFF" })]);
    renderApp(`/m/${MESS_A}/attendance`);
    await waitFor(() => expect(api.callsTo("GET", "/auth/me").length).toBeGreaterThan(0));
    expect(screen.queryByRole("link", { name: "Attendance" })).toBeNull();
    expect(api.callsTo("GET", BASE)).toHaveLength(0);
  });
});
