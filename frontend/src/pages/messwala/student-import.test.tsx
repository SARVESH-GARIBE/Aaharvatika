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
    expect((screen.getByRole("button", { name: /^Review \d+ student/ }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByRole("button", { name: "Review 2 students to import" })).toBeTruthy();
    expect(api.callsTo("POST", `${BASE}/check`)[0]?.body).toMatchObject({ rows: [{ row: 2 }, { row: 3, phone: "9123456799" }, { row: 4 }, { row: 5 }] });
    expect(api.callsTo("POST", `${BASE}/confirm`)).toHaveLength(0); // nothing is written before the person confirms

    await user.click(screen.getByRole("button", { name: "Review 2 students to import" }));
    await user.click(await screen.findByRole("button", { name: "Yes, import 2 students" }));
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

  it("edits every field of one row without touching the others, and keeps the edits when a re-check fails", async () => {
    const api = setup();
    const full = (n: number) => row(n, { name: `Student ${n}`, phone: `+9198765432${n}0`, email: `s${n}@example.com`, guardianName: `Guardian ${n}`, guardianPhone: `+9199887766${n}0`, joiningDate: "2027-01-01", mealPlan: "Lunch + Dinner", monthlyFee: "3000", room: `A-${n}` });
    api.on("POST", `${BASE}/preview`, ok(preview([full(2), full(3)])));
    api.on("POST", `${BASE}/check`, fail(500, "INTERNAL_ERROR", undefined));
    const { user } = await upload();
    const edits: Record<string, string> = {
      "Full name": "New Name",
      "Mobile number": "9123456799",
      Email: "new@example.com",
      "Parent/guardian name": "New Guardian",
      "Parent/guardian mobile": "9000000001",
      "Joining date": "05/01/2027",
      "Meal plan": "Dinner",
      "Monthly fee": "3500",
      "Room / hostel": "B-9",
    };
    for (const [label, value] of Object.entries(edits)) {
      const input = await screen.findByLabelText(`${label}, row 2`);
      await user.clear(input);
      await user.type(input, value);
      expect((screen.getByLabelText(`${label}, row 2`) as HTMLInputElement).value).toBe(value);
    }
    expect((screen.getByLabelText("Full name, row 3") as HTMLInputElement).value).toBe("Student 3");
    expect((screen.getByLabelText("Room / hostel, row 3") as HTMLInputElement).value).toBe("A-3");
    expect(api.callsTo("POST", `${BASE}/check`)).toHaveLength(0); // typing sends nothing

    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Something went wrong on the server/);
    expect((screen.getByLabelText("Monthly fee, row 2") as HTMLInputElement).value).toBe("3500");
    expect((screen.getByLabelText("Full name, row 3") as HTMLInputElement).value).toBe("Student 3");
    expect((screen.getByRole("button", { name: "Check again" }) as HTMLButtonElement).disabled).toBe(false);
    expect(api.callsTo("POST", `${BASE}/check`)[0]?.body).toMatchObject({ rows: [{ row: 2, name: "New Name", phone: "9123456799", email: "new@example.com", guardianName: "New Guardian", guardianPhone: "9000000001", joiningDate: "05/01/2027", mealPlan: "Dinner", monthlyFee: "3500", room: "B-9" }, { row: 3, name: "Student 3" }] });
    expect(api.callsTo("POST", `${BASE}/confirm`)).toHaveLength(0);
  });

  it("explains importer errors instead of a generic message", async () => {
    const api = setup();
    api.on("POST", `${BASE}/preview`, fail(422, "OCR_FAILED", undefined));
    await upload("scan.png");
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not be read/);
  });
});

describe("student import: mapping, summary, formats", () => {
  it("lets the messwala match an unrecognised column, reading the file again with that choice", async () => {
    const api = setup();
    const columns = [{ header: "Contact", field: null }, { header: "Student", field: "name" }];
    api.on("POST", `${BASE}/preview`, ok(preview([], { columns, counts: { total: 0, ready: 0, needsFix: 0, duplicateInFile: 0, alreadyEnrolled: 0 } })));
    const { user } = await upload("list.csv");
    const select = await screen.findByLabelText("Column Contact");
    api.on("POST", `${BASE}/preview`, ok(preview([row(1, { name: "Asha Rao", phone: "+919876543210" })], { columns: [{ header: "Contact", field: "phone" }, columns[1]], counts: { total: 1, ready: 1, needsFix: 0, duplicateInFile: 0, alreadyEnrolled: 0 } })));
    await user.selectOptions(select, "phone");
    expect(await screen.findByRole("button", { name: "Review 1 student to import" })).toBeTruthy();
    expect(api.callsTo("POST", `${BASE}/preview`).at(-1)?.body).toMatchObject({ mapping: { Contact: "phone" } });
  });

  it("asks for a final confirmation and sends nothing until it is given", async () => {
    const api = setup();
    api.on("POST", `${BASE}/preview`, ok(preview([row(1, { name: "Asha Rao", phone: "+919876543210" })], { counts: { total: 1, ready: 1, needsFix: 0, duplicateInFile: 0, alreadyEnrolled: 0 } })));
    api.on("POST", `${BASE}/confirm`, ok({ results: [{ row: 1, name: "Asha Rao", outcome: "ENROLLED", code: "ENROLLED", message: "Enrolled", notStored: [] }], totals: { enrolled: 1, skipped: 0, failed: 0 }, notStored: [] }));
    const { user } = await upload();
    await user.click(await screen.findByRole("button", { name: "Review 1 student to import" }));
    const summary = await screen.findByRole("region", { name: "Confirm import" });
    expect(summary.textContent).toMatch(/No login or password is created/);
    expect(api.callsTo("POST", `${BASE}/confirm`)).toHaveLength(0);
    await user.click(within(summary).getByRole("button", { name: "Go back" }));
    expect(api.callsTo("POST", `${BASE}/confirm`)).toHaveLength(0);
  });

  it("shows the server's message for an old .xls file", async () => {
    const api = setup();
    api.on("POST", `${BASE}/preview`, fail(422, "XLS_NOT_SUPPORTED"));
    await upload("old.xls");
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});
