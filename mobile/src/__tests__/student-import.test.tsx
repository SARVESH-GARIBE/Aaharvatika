import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";
import { files, imagePicker, resetCameraMocks, sharing } from "../test/native-mocks";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});
beforeEach(() => {
  resetCameraMocks();
  files.clear();
  sharing.shareAsync.mockClear();
  imagePicker.launchImageLibraryAsync.mockReset();
});

const row = (n: number, over: Record<string, unknown> = {}) => ({
  row: n, name: `Student ${n}`, phone: `+9198765000${n}0`, email: "", guardianName: "", guardianPhone: "", joiningDate: "", mealPlan: "", monthlyFee: "", room: "", rollNumber: "",
  status: "READY", flags: [], matches: null, ...over,
});
const preview = (rows: unknown[], over: Record<string, unknown> = {}) => ({
  status: 200,
  body: { format: "jpeg", method: "ocr", fileName: "register.jpg", rows, notes: ["Read with text recognition: check every row."], counts: { total: rows.length, ready: 0, needsFix: 0, needsReview: 0, duplicateInFile: 0, alreadyEnrolled: 0 }, notStored: [], ...over },
});
const me = { "GET /auth/me": { body: messwalaMe } };
const students = { "GET /messes/m1/students": { body: { items: [], total: 0, limit: 25, offset: 0 } } };
const body = (calls: { key: string; init: RequestInit }[], key: string, n = 0) => JSON.parse(String(calls.filter((c) => c.key === key)[n]?.init.body));
const count = (calls: { key: string }[], key: string) => calls.filter((c) => c.key === key).length;

async function scanPage(routes: Record<string, unknown>) {
  const api = installFakeApi({ ...me, ...students, ...routes } as never);
  await renderRouter(tree, { initialUrl: "/students/import" });
  await fireEvent.press(await screen.findByText("Take a photo"));
  await fireEvent.press(await screen.findByText("Take picture"));
  return api;
}

describe("scan a student register page", () => {
  it("sends the photo, shows what was read for editing, and adds nobody until confirmed", async () => {
    const { calls } = await scanPage({
      "POST /messes/m1/student-import/preview": preview([row(1), row(2, { status: "NEEDS_REVIEW", flags: [{ field: "phone", level: "CHECK", message: "The number was hard to read" }] })]),
      "POST /messes/m1/student-import/confirm": { status: 201, body: { results: [{ row: 1, name: "Student 1", outcome: "ENROLLED", code: "ENROLLED", message: "Added", notStored: [] }], totals: { enrolled: 1, skipped: 1, failed: 0 }, notStored: [] } },
    });
    await screen.findByText("Check the students");
    expect(body(calls, "POST /messes/m1/student-import/preview")).toEqual({ fileName: "register.jpg", data: "AAAA" });
    expect(screen.getByText("The number was hard to read")).toBeTruthy();
    expect(screen.getByText("Check against the page")).toBeTruthy();
    expect(count(calls, "POST /messes/m1/student-import/confirm")).toBe(0);
    await fireEvent.press(screen.getByText("Add the ready students (1)"));
    await screen.findByText("Add these students?");
    expect(count(calls, "POST /messes/m1/student-import/confirm")).toBe(0); // still nothing created
    await fireEvent.press(screen.getByText("Add students"));
    await screen.findByText("1 added, 1 skipped, 0 failed.");
    expect(body(calls, "POST /messes/m1/student-import/confirm").rows.map((r: { row: number }) => r.row)).toEqual([1, 2]);
    expect(body(calls, "POST /messes/m1/student-import/confirm").rows[0]).not.toHaveProperty("status");
  });

  it("sends the person's corrections back to be checked before asking to confirm", async () => {
    const { calls } = await scanPage({
      "POST /messes/m1/student-import/preview": preview([row(1, { status: "NEEDS_FIX", flags: [{ field: "phone", level: "INVALID", message: "Not a valid mobile number" }], phone: "98765" })]),
      "POST /messes/m1/student-import/check": { body: { rows: [row(1, { phone: "+919876500010" })], counts: { total: 1, ready: 1, needsFix: 0, needsReview: 0, duplicateInFile: 0, alreadyEnrolled: 0 } } },
    });
    await screen.findByText("Not a valid mobile number");
    await fireEvent.press(screen.getByText("Add the ready students (0)"));
    await screen.findByText(/No row is ready to add yet/);
    expect(count(calls, "POST /messes/m1/student-import/check")).toBe(0);
    await fireEvent.changeText(screen.getByLabelText("Mobile number, row 1"), "9876500010");
    await screen.findByText("Edited: not checked yet");
    await fireEvent.press(screen.getByText("Check my changes and add"));
    await screen.findByText("Add these students?");
    expect(body(calls, "POST /messes/m1/student-import/check").rows[0]).toMatchObject({ row: 1, phone: "9876500010" });
    expect(count(calls, "POST /messes/m1/student-import/confirm")).toBe(0);
  });

  it("lets the person say a doubtful row is right, and sends that with the row", async () => {
    const { calls } = await scanPage({
      "POST /messes/m1/student-import/preview": preview([row(1, { status: "NEEDS_REVIEW", flags: [], ocr: { name: { text: "Studnt 1", confidence: 60 } } })]),
      "POST /messes/m1/student-import/check": { body: { rows: [row(1, { reviewed: true })], counts: { total: 1, ready: 1, needsFix: 0, needsReview: 0, duplicateInFile: 0, alreadyEnrolled: 0 } } },
    });
    await fireEvent.press(await screen.findByLabelText("Row 1 is right"));
    await fireEvent.press(screen.getByText("Check my changes and add"));
    await screen.findByText("Add these students?");
    expect(body(calls, "POST /messes/m1/student-import/check").rows[0]).toMatchObject({ reviewed: true, ocr: { name: { text: "Studnt 1", confidence: 60 } } });
  });

  it("shows duplicates and existing students as such, and never adds them", async () => {
    const { calls } = await scanPage({
      "POST /messes/m1/student-import/preview": preview([row(1), row(2, { status: "ALREADY_ENROLLED", matches: "Ravi Kumar" }), row(3, { status: "DUPLICATE_IN_FILE", matches: "Row 1" })]),
      "POST /messes/m1/student-import/confirm": { status: 201, body: { results: [], totals: { enrolled: 1, skipped: 2, failed: 0 }, notStored: [] } },
    });
    await screen.findByText("Already a student");
    expect(screen.getByText("Repeated on this page")).toBeTruthy();
    await fireEvent.press(screen.getByText("Add the ready students (1)"));
    await screen.findByText(/1 student will be added to Annapurna. 2 other rows will be skipped/);
    await fireEvent.press(screen.getByText("Add students"));
    await waitFor(() => expect(count(calls, "POST /messes/m1/student-import/confirm")).toBe(1));
  });

  it("says plainly which fields were read but are not stored", async () => {
    await scanPage({ "POST /messes/m1/student-import/preview": preview([row(1, { guardianName: "Mr Rao", room: "B-12" })], { notStored: ["guardianName", "room"] }) });
    await screen.findByText("Not stored: Parent/guardian name: Mr Rao · Room / hostel: B-12");
  });

  it("removes a row from the list so it is not sent", async () => {
    const { calls } = await scanPage({
      "POST /messes/m1/student-import/preview": preview([row(1), row(2)]),
      "POST /messes/m1/student-import/confirm": { status: 201, body: { results: [], totals: { enrolled: 1, skipped: 0, failed: 0 }, notStored: [] } },
    });
    await fireEvent.press(await screen.findByLabelText("Remove row 2"));
    await fireEvent.press(screen.getByText("Add the ready students (1)"));
    await fireEvent.press(await screen.findByText("Add students"));
    await waitFor(() => expect(count(calls, "POST /messes/m1/student-import/confirm")).toBe(1));
    expect(body(calls, "POST /messes/m1/student-import/confirm").rows.map((r: { row: number }) => r.row)).toEqual([1]);
  });

  it("offers a retry of the same photo when it could not be sent, and handles an unreadable page", async () => {
    let n = 0;
    const { calls } = await scanPage({ "POST /messes/m1/student-import/preview": () => (++n === 1 ? { status: 503, body: { error: { code: "INTERNAL_ERROR", message: "x" } } } : preview([])) });
    await screen.findByText("The page was not read");
    await fireEvent.press(screen.getByText("Send the same photo again"));
    await screen.findByText(/No students were found on this page/);
    expect(count(calls, "POST /messes/m1/student-import/preview")).toBe(2);
    expect(screen.getByText("Add the ready students (0)").props.accessibilityState?.disabled ?? true).toBeTruthy();
  });

  it("works from the gallery", async () => {
    imagePicker.launchImageLibraryAsync.mockResolvedValue({ canceled: false, assets: [{ base64: "R0FMTEVSWQ==" }] });
    const api = installFakeApi({ ...me, ...students, "POST /messes/m1/student-import/preview": preview([row(1)]) } as never);
    await renderRouter(tree, { initialUrl: "/students/import" });
    await fireEvent.press(await screen.findByText("Choose from gallery"));
    await screen.findByText("Check the students");
    expect(body(api.calls, "POST /messes/m1/student-import/preview").data).toBe("R0FMTEVSWQ==");
  });

  it("is reachable from the Students screen", async () => {
    installFakeApi({ ...me, ...students } as never);
    await renderRouter(tree, { initialUrl: "/students" });
    await fireEvent.press(await screen.findByText("Scan register"));
    await screen.findByText("Add a photo");
  });
});

describe("exporting students", () => {
  const csv = new Uint8Array([0xef, 0xbb, 0xbf, 0x4e]);
  it("exports the filter on screen, with a warning about the phone numbers", async () => {
    const { calls } = installFakeApi({
      ...me,
      ...students,
      "GET /messes/m1/students/export": { body: csv, headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="students_2026-12-28.csv"' } },
    } as never);
    await renderRouter(tree, { initialUrl: "/students" });
    await fireEvent.press(await screen.findByLabelText("Show All"));
    await fireEvent.press(screen.getByText("Export"));
    await screen.findByText(/Anyone who opens the file can see these numbers/);
    await fireEvent.press(screen.getByLabelText("Export as CSV"));
    await fireEvent.press(screen.getAllByText("Export").slice(-1)[0]!);
    await screen.findByText(/students_2026-12-28.csv is ready/);
    const url = calls.find((c) => c.key === "GET /messes/m1/students/export")!.url;
    expect(url).toContain("format=csv");
    expect(url).toContain("status=all");
    expect(sharing.shareAsync).toHaveBeenCalledWith("file:///cache/students_2026-12-28.csv", expect.objectContaining({ mimeType: "text/csv" }));
  });

  it("tells the person when the server refuses (for example the server has not been updated yet)", async () => {
    installFakeApi({ ...me, ...students, "GET /messes/m1/students/export": { status: 404, body: { error: { code: "NOT_FOUND", message: "Route not found" } } } } as never);
    await renderRouter(tree, { initialUrl: "/students" });
    await fireEvent.press(await screen.findByText("Export"));
    await fireEvent.press(screen.getAllByText("Export").slice(-1)[0]!);
    await screen.findByText(/not available on the server yet/);
    expect(sharing.shareAsync).not.toHaveBeenCalled();
  });
});
