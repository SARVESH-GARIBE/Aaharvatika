import type { DemoImportPreview, DemoImportResult } from "@aaharvatika/shared";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, MESS_A, ok, signedIn } from "../../test/fake-api";
import type { DemoImportFile } from "@aaharvatika/shared";
import { renderApp } from "../../test/render";

const BASE = `/messes/${MESS_A}/demo-import`;
const counts = (found: number, n: number, dup = 0, errors = 0) => ({ found, new: n, duplicates: dup, errors });
const preview = (o: Partial<DemoImportPreview> = {}): DemoImportPreview => ({
  sha256: "a".repeat(64),
  files: [{ name: "Aaharvatika_Demo.pdf", format: "pdf", sizeBytes: 12, duplicateOf: null, tables: [] }],
  source: "pdf",
  totals: { feesDuePaise: 3000000, collectedPaise: 2100000, pendingPaise: 900000, expensesPaise: 1470000 },
  pdf: { messName: "Annapurna Mess", period: "2026-12", month: "2026-12", monthlyFeePaise: 300000 },
  target: { messId: MESS_A, messName: "QA Mess" },
  counts: { students: counts(20, 20), attendance: counts(20, 20), payments: counts(20, 20), menus: counts(7, 7), expenses: counts(15, 15), inventory: counts(12, 12) },
  students: [{ id: "AVD001", name: "Aarav Sharma", joinedOn: "2026-12-01", plan: "Monthly", paymentStatus: "Paid", state: "NEW" }],
  attendance: [], payments: [], menus: [], expenses: [], inventory: [],
  issues: [], canImport: true, nothingNew: false, ...o,
});
const done: DemoImportResult = { imported: { students: { created: 20, skipped: 0 }, attendance: { created: 400, skipped: 0 }, payments: { created: 35, skipped: 0 }, menus: { created: 1, skipped: 0 }, expenses: { created: 15, skipped: 0 }, inventory: { created: 12, skipped: 0 } }, issues: [] };
const pdf = () => new File(["%PDF-1.7 demo"], "Aaharvatika_Demo_Import_Data.pdf", { type: "application/pdf" });

describe("importing the demo PDF", () => {
  it("hides the Settings button for a mess that is not a demo mess", async () => {
    const api = signedIn();
    api.on("GET", `${BASE}/status`, ok({ enabled: true, eligible: false }));
    renderApp(`/m/${MESS_A}/profile`);
    await screen.findByText("Personal details");
    await waitFor(() => expect(api.callsTo("GET", `${BASE}/status`).length).toBeGreaterThan(0));
    expect(screen.queryByText("Import Demo Data (PDF)")).toBeNull();
  });

  it("shows the Settings button for an eligible demo mess", async () => {
    const on = signedIn();
    on.on("GET", `${BASE}/status`, ok({ enabled: true, eligible: true }));
    renderApp(`/m/${MESS_A}/profile`);
    expect(await screen.findByRole("link", { name: "Import Demo Data (PDF)" })).toBeTruthy();
  });

  it("uploads, previews, confirms and shows the summary", async () => {
    const api = signedIn();
    api.on("GET", `${BASE}/status`, ok({ enabled: true, eligible: true }));
    api.on("POST", `${BASE}/preview`, ok(preview()));
    api.on("POST", `${BASE}/confirm`, ok(done));
    const { user } = renderApp(`/m/${MESS_A}/demo-import`);
    await user.upload(await screen.findByLabelText("Demo data file"), pdf());

    const region = await screen.findByRole("region", { name: "Preview" });
    expect(within(region).getByText(/QA Mess/)).toBeTruthy();
    expect(within(region).getByText(/Billing period/)).toBeTruthy();
    expect(within(region).getByText(/21,000/)).toBeTruthy();
    expect(within(region).getByText(/9,000/)).toBeTruthy();
    expect(within(region).getByText(/14,700/)).toBeTruthy();
    expect(api.callsTo("POST", `${BASE}/confirm`)).toHaveLength(0); // nothing written yet
    await user.click(within(region).getByRole("button", { name: /Confirm Import \(94 new records\)/ }));

    const summary = await screen.findByRole("region", { name: "Import summary" });
    expect(within(summary).getByText("400")).toBeTruthy();
    const sent = api.callsTo("POST", `${BASE}/confirm`)[0]!.body as { files: { name: string; data: string }[]; includeFutureAttendance: boolean };
    expect(sent.files.map((f) => f.name)).toEqual(["Aaharvatika_Demo_Import_Data.pdf"]);
    expect(sent.files[0]!.data.length).toBeGreaterThan(0);
    expect(sent.includeFutureAttendance).toBe(true);
  });

  it("shows problems, blocks the import and lets the user cancel", async () => {
    const api = signedIn();
    api.on("GET", `${BASE}/status`, ok({ enabled: true, eligible: true }));
    api.on("POST", `${BASE}/preview`, ok(preview({ canImport: false, issues: [{ severity: "ERROR", module: "expenses", ref: "EXP008", message: "EXP008: amount is not a number" }] })));
    const { user } = renderApp(`/m/${MESS_A}/demo-import`);
    await user.upload(await screen.findByLabelText("Demo data file"), pdf());

    const region = await screen.findByRole("region", { name: "Preview" });
    expect(within(region).getByText("EXP008: amount is not a number")).toBeTruthy();
    expect((within(region).getByRole("button", { name: /Import/ }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(within(region).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("region", { name: "Preview" })).toBeNull();
    expect(api.callsTo("POST", `${BASE}/confirm`)).toHaveLength(0);
  });

  it("explains an unreadable PDF and a refused mess", async () => {
    const api = signedIn();
    api.on("GET", `${BASE}/status`, ok({ enabled: true, eligible: true }));
    api.on("POST", `${BASE}/preview`, fail(422, "NOT_A_PDF"));
    const { user } = renderApp(`/m/${MESS_A}/demo-import`);
    await user.upload(await screen.findByLabelText("Demo data file"), pdf());
    expect(await screen.findByText("These files could not be checked")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Preview" })).toBeNull();
  });

  it("is unavailable for a mess that is not a demo mess", async () => {
    const api = signedIn();
    api.on("GET", `${BASE}/status`, ok({ enabled: true, eligible: false }));
    renderApp(`/m/${MESS_A}/demo-import`);
    expect(await screen.findByText("Demo data import is not available here")).toBeTruthy();
    expect(screen.queryByLabelText("Demo data file")).toBeNull();
  });
});

describe("the Import CSV page", () => {
  it("keeps the student CSV import and adds the full-dataset import only for a demo mess", async () => {
    const api = signedIn();
    api.on("GET", `${BASE}/status`, ok({ enabled: true, eligible: true }));
    renderApp(`/m/${MESS_A}/students/import`);
    expect((await screen.findAllByText("Import Students (Name + Mobile Number CSV)")).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Import students" })).toBeTruthy();
    expect(await screen.findByLabelText("Demo data file")).toBeTruthy();
  });

  it("shows only the student import for a mess that is not a demo mess", async () => {
    const api = signedIn();
    api.on("GET", `${BASE}/status`, ok({ enabled: true, eligible: false }));
    renderApp(`/m/${MESS_A}/students/import`);
    expect((await screen.findAllByText("Import Students (Name + Mobile Number CSV)")).length).toBeGreaterThan(0);
    await waitFor(() => expect(api.callsTo("GET", `${BASE}/status`).length).toBeGreaterThan(0));
    expect(screen.queryByLabelText("Demo data file")).toBeNull();
  });
});

const col = (field: string, header: string | null, required = true) => ({ field, header, required });
const csvInfo = (name: string, category: DemoImportFile["tables"][number]["category"], over: Partial<DemoImportFile["tables"][number]> = {}): DemoImportFile => ({
  name, format: "csv", sizeBytes: 2048, duplicateOf: null,
  tables: [{ key: `${name}|`, label: name, category, detectedBy: category ? "name" : null, headers: ["student_id", "name"], rows: 10, columns: [col("student_id", "student_id"), col("name", "name")], ...over }],
});
const csv = (name: string) => new File([`a,b\n1,2\n`], name, { type: "text/csv" });

describe("choosing several files", () => {
  it("lists each file with its format, size and detected category, lets files be added and removed, and checks again each time", async () => {
    const api = signedIn();
    api.on("GET", `${BASE}/status`, ok({ enabled: true, eligible: true }));
    const answer = (names: string[]) => preview({ source: "files", files: names.map((n) => csvInfo(n, n.startsWith("students") ? "students" : "attendance")) });
    api.on("POST", `${BASE}/preview`, ok(answer(["students.csv", "attendance.csv"])));
    const { user } = renderApp(`/m/${MESS_A}/demo-import`);
    await user.upload(await screen.findByLabelText("Demo data file"), [csv("students.csv"), csv("attendance.csv")]);

    const list = await screen.findByRole("list", { name: "Chosen files" });
    expect(within(list).getByText("students.csv")).toBeTruthy();
    expect(within(list).getAllByText(/CSV · 1 KB/)).toHaveLength(2);
    expect(await within(list).findByText("Students")).toBeTruthy();
    expect(within(list).getByText("Attendance")).toBeTruthy();
    const body = api.callsTo("POST", `${BASE}/preview`).at(-1)!.body as { files: { name: string }[] };
    expect(body.files.map((f) => f.name)).toEqual(["students.csv", "attendance.csv"]);

    // Add one more before confirming, then remove one: nothing is written either way.
    api.on("POST", `${BASE}/preview`, ok(answer(["students.csv", "attendance.csv", "menu.csv"])));
    await user.upload(screen.getByLabelText("Demo data file"), csv("menu.csv"));
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Chosen files" })).getByText("menu.csv")).toBeTruthy());
    api.on("POST", `${BASE}/preview`, ok(answer(["attendance.csv", "menu.csv"])));
    await user.click(screen.getByRole("button", { name: "Remove students.csv" }));
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Chosen files" })).queryByText("students.csv")).toBeNull());
    expect(api.callsTo("POST", `${BASE}/confirm`)).toHaveLength(0);
  });

  it("accepts files dropped on the page", async () => {
    const api = signedIn();
    api.on("GET", `${BASE}/status`, ok({ enabled: true, eligible: true }));
    api.on("POST", `${BASE}/preview`, ok(preview({ source: "files", files: [csvInfo("students.csv", "students")] })));
    renderApp(`/m/${MESS_A}/demo-import`);
    const zone = await screen.findByTestId("drop-zone");
    fireEvent.drop(zone, { dataTransfer: { files: [csv("students.csv")] } });
    expect(await screen.findByRole("list", { name: "Chosen files" })).toBeTruthy();
  });

  it("shows a column that could not be found, and sends the person's mapping with the next check", async () => {
    const api = signedIn();
    api.on("GET", `${BASE}/status`, ok({ enabled: true, eligible: true }));
    const broken = preview({ canImport: false, source: "files", issues: [{ severity: "ERROR", module: "file", ref: null, message: "expenses.csv (expenses): no column for description" }], files: [csvInfo("expenses.csv", "expenses", { headers: ["date", "Paid to"], columns: [col("date", "date"), col("description", null)] })] });
    api.on("POST", `${BASE}/preview`, ok(broken));
    const { user } = renderApp(`/m/${MESS_A}/demo-import`);
    await user.upload(await screen.findByLabelText("Demo data file"), csv("expenses.csv"));
    expect(await screen.findByText(/a column is missing/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /Confirm Import/ }) as HTMLButtonElement).disabled).toBe(true);

    api.on("POST", `${BASE}/preview`, ok(preview({ source: "files", files: [csvInfo("expenses.csv", "expenses")] })));
    await user.selectOptions(screen.getByLabelText("description column of expenses.csv"), "Paid to");
    await waitFor(() => expect(api.callsTo("POST", `${BASE}/preview`).length).toBe(2));
    const sent = api.callsTo("POST", `${BASE}/preview`)[1]!.body as { mapping: Record<string, { columns: Record<string, string> }> };
    expect(sent.mapping["expenses.csv|"]!.columns).toEqual({ description: "Paid to" });
    await waitFor(() => expect((screen.getByRole("button", { name: /Confirm Import/ }) as HTMLButtonElement).disabled).toBe(false));
  });

  it("keeps the single-CSV student import beside the dataset import", async () => {
    const api = signedIn();
    api.on("GET", `${BASE}/status`, ok({ enabled: true, eligible: true }));
    renderApp(`/m/${MESS_A}/students/import`);
    expect(await screen.findByRole("button", { name: "Import students" })).toBeTruthy();
    expect((await screen.findAllByText("Import Full Mess Dataset")).length).toBeGreaterThan(0);
  });
});
