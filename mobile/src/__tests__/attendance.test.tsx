import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { shiftDate } from "../attendance/AttendanceScreen";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});

const M1 = "11111111-1111-4111-8111-111111111111";
const M2 = "22222222-2222-4222-8222-222222222222";
const record = { id: "r1", memberId: M2, name: "Sunita", date: "2026-12-25", status: "ABSENT", markedByName: "Owner", updatedAt: "2026-12-25T05:00:00Z", corrected: false };
const day = (staff: unknown[]) => ({ body: { date: "2026-12-25", businessDate: "2026-12-25", staff } });
const me = { "GET /auth/me": { body: messwalaMe } };
const month = { "GET /messes/m1/attendance/month": { body: { month: "2026-12", summary: [{ memberId: M1, name: "Ramesh", present: 3, absent: 1, onLeave: 0 }], records: [] } } };

describe("attendance", () => {
  it("shifts a calendar date without time-zone surprises", () => {
    expect(shiftDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftDate("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("marks an unmarked staff member present for the shown day", async () => {
    const { calls } = installFakeApi({
      ...me,
      ...month,
      "GET /messes/m1/attendance": day([{ memberId: M1, name: "Ramesh", active: true, record: null }]),
      "POST /messes/m1/attendance": { status: 201, body: {} },
    });
    await renderRouter(tree, { initialUrl: "/attendance" });
    await screen.findByText("Ramesh");
    expect(screen.getByText("Ramesh: 3 present · 1 absent · 0 on leave")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("Mark Ramesh Present"));
    await waitFor(() => expect(calls.some((c) => c.key === "POST /messes/m1/attendance")).toBe(true));
    expect(JSON.parse(String(calls.find((c) => c.key === "POST /messes/m1/attendance")?.init.body))).toEqual({ date: "2026-12-25", memberId: M1, status: "PRESENT" });
  });

  it("will not correct a mark without a reason, then sends the correction", async () => {
    const { calls } = installFakeApi({
      ...me,
      ...month,
      "GET /messes/m1/attendance": day([{ memberId: M2, name: "Sunita", active: true, record }]),
      "PUT /messes/m1/attendance/records/r1": { body: {} },
    });
    await renderRouter(tree, { initialUrl: "/attendance" });
    await screen.findByText("Absent");
    await fireEvent.press(screen.getByText("Correct"));
    await fireEvent.press(screen.getByLabelText("Set Present"));
    await fireEvent.press(screen.getByText("Save correction"));
    expect(calls.some((c) => c.key.startsWith("PUT"))).toBe(false);
    await fireEvent.changeText(screen.getByLabelText("Reason for the correction"), "Marked wrongly");
    await fireEvent.press(screen.getByText("Save correction"));
    await waitFor(() => expect(calls.some((c) => c.key === "PUT /messes/m1/attendance/records/r1")).toBe(true));
    expect(JSON.parse(String(calls.find((c) => c.key.startsWith("PUT"))?.init.body))).toEqual({ status: "PRESENT", reason: "Marked wrongly" });
  });

  it("goes to the previous day and asks the server for it", async () => {
    const { calls } = installFakeApi({ ...me, ...month, "GET /messes/m1/attendance": ({ url }) => (url.includes("date=2026-12-24") ? { body: { date: "2026-12-24", businessDate: "2026-12-25", staff: [] } } : day([])) });
    await renderRouter(tree, { initialUrl: "/attendance" });
    await screen.findByText(/25 Dec 2026/);
    await fireEvent.press(screen.getByLabelText("Previous day"));
    await screen.findByText(/24 Dec 2026/);
    expect(calls.some((c) => c.key === "GET /messes/m1/attendance")).toBe(true);
  });
});
