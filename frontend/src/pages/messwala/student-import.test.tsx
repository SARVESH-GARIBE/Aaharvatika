import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, MESS_A, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const BASE = `/messes/${MESS_A}/student-import`;
const row = (n: number, over: Record<string, unknown> = {}) => ({ row: n, name: "", phone: "", email: "", guardianName: "", guardianPhone: "", joiningDate: "", mealPlan: "", monthlyFee: "", room: "", status: "READY", flags: [], matches: null, ...over });
const preview = (rows: object[], over: object = {}) => ({ format: "xlsx", method: "table", fileName: "list.xlsx", rows, notes: [], counts: { total: rows.length, ready: 0, needsFix: 0, duplicateInFile: 0, alreadyEnrolled: 0 }, notStored: [], ...over });
const setup = () => {
  const api = signedIn();
  api.on("GET", `/messes/${MESS_A}/students`, ok({ items: [], total: 0, limit: 25, offset: 0 }));
  return api;
};
const upload = async (name = "list.xlsx") => {
  const view = renderApp(`/m/${MESS_A}/students/import`);
  await view.user.upload(await screen.findByLabelText("Student file"), new File(["x"], name));
  return view;
};

describe("student import workflow", () => {
  it("marks bad values, sets duplicates aside, and re-checks edits before the import is allowed", async () => {
    const api = setup();
    api.on(
      "POST",
      `${BASE}/preview`,
      ok(
        preview([
          row(2, { name: "Asha Rao", phone: "+919876543210", monthlyFee: "3000" }),
          row(3, { name: "Meera", phone: "123", status: "NEEDS_FIX", flags: [{ field: "phone", level: "INVALID", message: "Not a valid 10-digit Indian mobile number" }] }),
          row(4, { name: "Asha Again", phone: "+919876543210", status: "DUPLICATE_IN_FILE", matches: "row 2", flags: [{ field: "phone", level: "CHECK", message: "Same mobile number as row 2. Only the first is imported" }] }),
          row(5, { name: "Old Student", phone: "+919123456780", status: "ALREADY_ENROLLED", matches: "Old Student", flags: [{ field: "phone", level: "CHECK", message: "This number is already a student here. Nothing is changed" }] }),
        ]),
      ),
    );
    api.on("POST", `${BASE}/check`, ok({ rows: [row(2, { name: "Asha Rao", phone: "+919876543210" }), row(3, { name: "Meera", phone: "+919123456799" })], counts: {} }));
    api.on("POST", `${BASE}/confirm`, ok({ results: [], totals: { enrolled: 2, skipped: 0, failed: 0 }, notStored: ["monthlyFee"] }));
    const { user } = await upload();
    expect(await screen.findByText("1 ready")).toBeTruthy();
    expect(screen.getByText("1 need fixing")).toBeTruthy();
    expect(screen.getByText("2 set aside")).toBeTruthy();
    // The invalid cell is marked, and the duplicates are in their own list, not in the editable table.
    expect(screen.getByLabelText("Mobile number, row 3").getAttribute("aria-invalid")).toBe("true");
    const aside = screen.getByRole("region", { name: "Duplicates" });
    expect(within(aside).getByText("Duplicate in file")).toBeTruthy();
    expect(within(aside).getByText("Already a student")).toBeTruthy();
    expect(screen.queryByLabelText("Full name, row 4")).toBeNull();

    // Fixing a number: import stays blocked until the change is checked.
    const phone = screen.getByLabelText("Mobile number, row 3");
    await user.clear(phone);
    await user.type(phone, "9123456799");
    expect((screen.getByRole("button", { name: /^Import \d+ student/ }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByRole("button", { name: "Import 2 students" })).toBeTruthy();
    expect(api.callsTo("POST", `${BASE}/check`)[0]?.body).toMatchObject({ rows: [{ row: 2 }, { row: 3, phone: "9123456799" }, { row: 4 }, { row: 5 }] });
    expect(api.callsTo("POST", `${BASE}/confirm`)).toHaveLength(0); // nothing is written before the person confirms

    await user.click(screen.getByRole("button", { name: "Import 2 students" }));
    const report = await screen.findByRole("region", { name: "Import results" });
    expect(report.textContent).toMatch(/2 enrolled/);
    expect(report.textContent).toMatch(/not saved.*monthly fee/);
    expect((api.callsTo("POST", `${BASE}/confirm`)[0]?.body as { rows: unknown[] }).rows).toHaveLength(2); // only the ready rows are sent
  });

  it("shows the server's reason when a file cannot be read, and no table", async () => {
    const api = setup();
    api.on("POST", `${BASE}/preview`, fail(422, "NO_STUDENTS_FOUND", undefined));
    await upload("empty.pdf");
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(api.callsTo("POST", `${BASE}/confirm`)).toHaveLength(0);
  });

  it("refuses a file over 6 MB without sending it", async () => {
    const api = setup();
    const view = renderApp(`/m/${MESS_A}/students/import`);
    await view.user.upload(await screen.findByLabelText("Student file"), new File([new Uint8Array(6 * 1024 * 1024 + 1)], "big.csv"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/larger than 6 MB/);
    expect(api.callsTo("POST", `${BASE}/preview`)).toHaveLength(0);
  });
});
