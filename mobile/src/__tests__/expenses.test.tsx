import { Linking } from "react-native";
import { fireEvent, waitFor } from "@testing-library/react-native";
import { renderRouter, screen } from "expo-router/testing-library";
import { tree } from "../test/tree";
import { installFakeApi, messwalaMe } from "../test/fake-api";
import { files, imagePicker, manipulator, picked, resetCameraMocks, sharing, shot, camera } from "../test/native-mocks";

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = "http://t.local/api/v1";
});
beforeEach(() => {
  resetCameraMocks();
  files.clear();
  sharing.shareAsync.mockClear();
  sharing.isAvailableAsync.mockImplementation(async () => true);
  imagePicker.launchImageLibraryAsync.mockReset();
});

const E1 = "11111111-1111-4111-8111-111111111111";
const E2 = "22222222-2222-4222-8222-222222222222";
const expense = (over: Record<string, unknown> = {}) => ({
  id: E1, vendor: "Shree Ganesh Traders", spentOn: "2026-12-20", category: "GROCERY", paymentMethod: "UPI", currency: "INR", totalPaise: 320000, taxPaise: 0,
  notes: null, invoiceNumber: null, gstin: null, hasReceipt: false, voided: false, version: 1, createdAt: "2026-12-20T10:00:00.000Z", ...over,
});
const list = (items: unknown[], over: Record<string, unknown> = {}) => ({ body: { items, totalPaise: 320000, foreign: [], truncated: false, ...over } });
const summary = { body: { month: "2026-12", totalPaise: 450000, count: 3, byCategory: [{ category: "GROCERY", totalPaise: 320000, count: 2 }, { category: "DAIRY", totalPaise: 130000, count: 1 }], foreign: [] } };
const detail = (over: Record<string, unknown> = {}) => ({
  body: {
    ...expense(), receiptId: null, voidReason: null,
    lines: [{ id: "l1", name: "Basmati Rice", quantity: "25", unitPricePaise: 7200, amountPaise: 180000, stock: null }, { id: "l2", name: "Toor Dal", quantity: "10", unitPricePaise: 14000, amountPaise: 140000, stock: null }],
    history: [{ version: 1, action: "CREATED", at: "2026-12-20T10:00:00.000Z", by: "Owner", changes: [] }], ...over,
  },
});
const me = { "GET /auth/me": { body: messwalaMe } };
const base = { ...me, "GET /messes/m1/expenses/summary": summary };
const body = (calls: { key: string; init: RequestInit }[], key: string) => JSON.parse(String(calls.find((c) => c.key === key)?.init.body));
const called = (calls: { key: string }[], key: string) => calls.filter((c) => c.key === key).length;

describe("expense list", () => {
  it("shows the month's summary, the listed total and each expense", async () => {
    installFakeApi({ ...base, "GET /messes/m1/expenses": list([expense(), expense({ id: E2, vendor: "Amul Dairy", category: "DAIRY", totalPaise: 130000 })]) });
    await renderRouter(tree, { initialUrl: "/expenses" });
    await screen.findByText("Shree Ganesh Traders");
    expect(screen.getByText("Amul Dairy")).toBeTruthy();
    expect(screen.getByText("₹4,500")).toBeTruthy(); // the month
    expect(screen.getAllByText("Groceries").length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Open expense Amul Dairy, ₹1,300")).toBeTruthy();
  });

  it("asks the server for the chosen category and period, and shows deleted expenses as deleted", async () => {
    const { calls } = installFakeApi({ ...base, "GET /messes/m1/expenses": list([expense({ voided: true })]) });
    await renderRouter(tree, { initialUrl: "/expenses" });
    await screen.findByText("Deleted");
    await fireEvent.press(screen.getByLabelText("Show Dairy"));
    await fireEvent.press(screen.getByLabelText("Show All dates"));
    await waitFor(() => {
      const last = calls.filter((c) => c.key === "GET /messes/m1/expenses").at(-1)!;
      expect(last.url).toContain("category=DAIRY");
      expect(last.url).not.toContain("from=");
    });
  });

  it("says so when there are no expenses", async () => {
    installFakeApi({ ...base, "GET /messes/m1/expenses": list([], { totalPaise: 0 }) });
    await renderRouter(tree, { initialUrl: "/expenses" });
    await screen.findByText(/No expenses for these filters/);
  });

  it("shows an error with a retry when the server cannot be reached, and recovers", async () => {
    let up = false;
    installFakeApi({ ...base, "GET /messes/m1/expenses": () => (up ? list([expense()]).body && { body: list([expense()]).body } : { status: 500, body: { error: { code: "INTERNAL_ERROR", message: "x" } } }) });
    await renderRouter(tree, { initialUrl: "/expenses" });
    await screen.findByText("Could not load expenses");
    up = true;
    await fireEvent.press(screen.getByText("Try again"));
    await screen.findByText("Shree Ganesh Traders");
  });

  it("offline: a failed new filter never passes the earlier period's list off as its own", async () => {
    let up = true;
    installFakeApi({ ...base, "GET /messes/m1/expenses": () => (up ? { body: list([expense()]).body } : { status: 500, body: { error: { code: "INTERNAL_ERROR", message: "x" } } }) });
    await renderRouter(tree, { initialUrl: "/expenses" });
    await screen.findByText("Shree Ganesh Traders");
    up = false;
    await fireEvent.press(screen.getByLabelText("Show Last month"));
    await screen.findByText("Could not load expenses");
    expect(screen.queryByText("Shree Ganesh Traders")).toBeNull();
  });
});

describe("adding an expense by hand", () => {
  const routes = (extra: Record<string, unknown> = {}) => ({ ...base, "GET /messes/m1/expenses": list([]), [`GET /messes/m1/expenses/${E1}`]: detail(), ...extra });

  it("checks the form first, then saves exactly what was typed", async () => {
    const { calls } = installFakeApi(routes({ "POST /messes/m1/expenses": { status: 201, body: expense() } }) as never);
    await renderRouter(tree, { initialUrl: "/expenses/new" });
    await fireEvent.press(await screen.findByText("Save expense"));
    expect(await screen.findByText("Who was paid?")).toBeTruthy();
    expect(called(calls, "POST /messes/m1/expenses")).toBe(0);
    await fireEvent.changeText(screen.getByLabelText("Paid to"), "Shree Ganesh Traders");
    await fireEvent.changeText(screen.getByLabelText("Date (YYYY-MM-DD)"), "2026-12-20");
    await fireEvent.changeText(screen.getByLabelText("Total amount"), "3200");
    await fireEvent.press(screen.getByLabelText("Paid by UPI"));
    await fireEvent.press(screen.getByText("Save expense"));
    await waitFor(() => expect(called(calls, "POST /messes/m1/expenses")).toBe(1));
    expect(body(calls, "POST /messes/m1/expenses")).toMatchObject({ vendor: "Shree Ganesh Traders", spentOn: "2026-12-20", totalPaise: 320000, paymentMethod: "UPI", receiptId: null, allowDuplicate: false });
    await screen.findByText("Receipt photo", {}, { timeout: 100 }).catch(() => undefined);
    await screen.findByText("Basmati Rice"); // lands on the saved expense
  });

  it("asks before saving a possible duplicate, and only the answer sends it again", async () => {
    let n = 0;
    const { calls } = installFakeApi(
      routes({ "POST /messes/m1/expenses": () => (++n === 1 ? { status: 409, body: { error: { code: "POSSIBLE_DUPLICATE", message: "dup", details: { expenseId: E2 } } } } : { status: 201, body: expense() }) }) as never,
    );
    await renderRouter(tree, { initialUrl: "/expenses/new" });
    await fireEvent.changeText(await screen.findByLabelText("Paid to"), "Shree Ganesh Traders");
    await fireEvent.changeText(screen.getByLabelText("Date (YYYY-MM-DD)"), "2026-12-20");
    await fireEvent.changeText(screen.getByLabelText("Total amount"), "3200");
    await fireEvent.press(screen.getByText("Save expense"));
    await screen.findByText("This may already be saved");
    expect(called(calls, "POST /messes/m1/expenses")).toBe(1);
    await fireEvent.press(screen.getByText("Save anyway"));
    await waitFor(() => expect(called(calls, "POST /messes/m1/expenses")).toBe(2));
    expect(JSON.parse(String(calls.filter((c) => c.key === "POST /messes/m1/expenses")[1]!.init.body)).allowDuplicate).toBe(true);
  });

  it("makes the person confirm a total that the items do not add up to", async () => {
    const { calls } = installFakeApi(routes({ "POST /messes/m1/expenses": { status: 201, body: expense() } }) as never);
    await renderRouter(tree, { initialUrl: "/expenses/new" });
    await fireEvent.changeText(await screen.findByLabelText("Paid to"), "Vendor");
    await fireEvent.changeText(screen.getByLabelText("Date (YYYY-MM-DD)"), "2026-12-20");
    await fireEvent.changeText(screen.getByLabelText("Total amount"), "2000");
    await fireEvent.press(screen.getByText("Add an item"));
    await fireEvent.changeText(screen.getByLabelText("Item 1"), "Rice");
    await fireEvent.changeText(screen.getByLabelText("Item 1 amount"), "1000");
    await screen.findByText("The items do not add up");
    await fireEvent.press(screen.getByText("Save expense"));
    await screen.findByText(/Fix them, or confirm the total is right/);
    expect(called(calls, "POST /messes/m1/expenses")).toBe(0);
    await fireEvent.press(screen.getByLabelText("The total on the bill is right"));
    await fireEvent.press(screen.getByText("Save expense"));
    await waitFor(() => expect(called(calls, "POST /messes/m1/expenses")).toBe(1));
    expect(body(calls, "POST /messes/m1/expenses").acknowledgeTotalMismatch).toBe(true);
  });

  it("keeps what was typed and says so when the connection fails", async () => {
    installFakeApi(routes({ "POST /messes/m1/expenses": { status: 503, body: { error: { code: "INTERNAL_ERROR", message: "x" } } } }) as never);
    await renderRouter(tree, { initialUrl: "/expenses/new" });
    await fireEvent.changeText(await screen.findByLabelText("Paid to"), "Vendor");
    await fireEvent.changeText(screen.getByLabelText("Date (YYYY-MM-DD)"), "2026-12-20");
    await fireEvent.changeText(screen.getByLabelText("Total amount"), "100");
    await fireEvent.press(screen.getByText("Save expense"));
    await screen.findByText("Something went wrong on the server. Please try again.");
    expect((screen.getByLabelText("Paid to") as unknown as { props: { value: string } }).props.value).toBe("Vendor");
  });
});

describe("an expense's page", () => {
  it("shows the items, the history and the receipt photo", async () => {
    installFakeApi({ ...base, "GET /messes/m1/expenses": list([expense()]), [`GET /messes/m1/expenses/${E1}`]: detail({ receiptId: "r1" }), "GET /messes/m1/expenses/receipts/r1/image": { body: new Uint8Array([1, 2, 3]), headers: { "Content-Type": "image/jpeg" } } } as never);
    await renderRouter(tree, { initialUrl: `/expenses/${E1}` });
    await screen.findByText("Basmati Rice");
    expect(screen.getByText("Toor Dal")).toBeTruthy();
    expect(screen.getByText("Added by Owner")).toBeTruthy();
    const image = (await screen.findAllByLabelText("Receipt photo")).find((n) => n.props.source);
    expect(image?.props.source.uri).toBe("data:image/jpeg;base64,AQID");
  });

  it("corrects an expense with the version it was loaded at", async () => {
    const { calls } = installFakeApi({ ...base, "GET /messes/m1/expenses": list([expense()]), [`GET /messes/m1/expenses/${E1}`]: detail(), [`PUT /messes/m1/expenses/${E1}`]: detail() } as never);
    await renderRouter(tree, { initialUrl: `/expenses/edit?expenseId=${E1}` });
    await fireEvent.changeText(await screen.findByLabelText("Paid to"), "Ganesh Traders Pvt");
    await fireEvent.press(screen.getByText("Save changes"));
    await waitFor(() => expect(called(calls, `PUT /messes/m1/expenses/${E1}`)).toBe(1));
    expect(body(calls, `PUT /messes/m1/expenses/${E1}`)).toMatchObject({ vendor: "Ganesh Traders Pvt", expectedVersion: 1 });
    expect(body(calls, `PUT /messes/m1/expenses/${E1}`)).not.toHaveProperty("receiptId");
  });

  it("deletes only with a reason, and keeps it on record", async () => {
    const { calls } = installFakeApi({ ...base, "GET /messes/m1/expenses": list([expense()]), [`GET /messes/m1/expenses/${E1}`]: detail(), [`POST /messes/m1/expenses/${E1}/void`]: detail({ voided: true }) } as never);
    await renderRouter(tree, { initialUrl: `/expenses/${E1}` });
    await fireEvent.press(await screen.findByText("Delete expense"));
    await fireEvent.press(screen.getAllByText("Delete expense").slice(-1)[0]!);
    await screen.findByText("Give a reason, at least 3 characters.");
    expect(called(calls, `POST /messes/m1/expenses/${E1}/void`)).toBe(0);
    await fireEvent.changeText(screen.getByLabelText("Why is it being deleted?"), "Entered twice");
    await fireEvent.press(screen.getAllByText("Delete expense").slice(-1)[0]!);
    await waitFor(() => expect(called(calls, `POST /messes/m1/expenses/${E1}/void`)).toBe(1));
    expect(body(calls, `POST /messes/m1/expenses/${E1}/void`)).toEqual({ reason: "Entered twice" });
  });

  it("offers no edit or delete for an expense that was already deleted", async () => {
    installFakeApi({ ...base, [`GET /messes/m1/expenses/${E1}`]: detail({ voided: true, voidReason: "Entered twice" }) } as never);
    await renderRouter(tree, { initialUrl: `/expenses/${E1}` });
    await screen.findByText("Deleted because: Entered twice");
    expect(screen.queryByText("Edit expense")).toBeNull();
    expect(screen.queryByText("Delete expense")).toBeNull();
  });
});

describe("exporting expenses", () => {
  const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
  it("asks the server for the chosen file with the current filters, saves it and opens the share sheet", async () => {
    const { calls } = installFakeApi({
      ...base,
      "GET /messes/m1/expenses": list([expense()]),
      "GET /messes/m1/expenses/export": { body: pdf, headers: { "Content-Type": "application/pdf", "Content-Disposition": 'attachment; filename="expenses_2026-12-01_to_2026-12-28.pdf"' } },
    } as never);
    await renderRouter(tree, { initialUrl: "/expenses" });
    await screen.findByText("Shree Ganesh Traders");
    await fireEvent.press(screen.getByLabelText("Show Dairy"));
    await fireEvent.press(screen.getByText("Export"));
    await fireEvent.press(await screen.findByLabelText("Export as PDF"));
    await fireEvent.press(screen.getAllByText("Export").slice(-1)[0]!);
    await screen.findByText(/expenses_2026-12-01_to_2026-12-28.pdf is ready/);
    const url = calls.find((c) => c.key === "GET /messes/m1/expenses/export")!.url;
    expect(url).toContain("format=pdf");
    expect(url).toContain("category=DAIRY");
    expect(sharing.shareAsync).toHaveBeenCalledWith("file:///cache/expenses_2026-12-01_to_2026-12-28.pdf", expect.objectContaining({ mimeType: "application/pdf" }));
    expect([...files.get("file:///cache/expenses_2026-12-01_to_2026-12-28.pdf")!]).toEqual([...pdf]);
  });

  it("offers CSV and Excel too, and reports a refusal in words", async () => {
    installFakeApi({ ...base, "GET /messes/m1/expenses": list([expense()]), "GET /messes/m1/expenses/export": { status: 413, body: { error: { code: "EXPORT_TOO_LARGE", message: "That is more than 5000 expenses. Choose a shorter period" } } } } as never);
    await renderRouter(tree, { initialUrl: "/expenses" });
    await fireEvent.press(await screen.findByText("Export"));
    expect(await screen.findByLabelText("Export as CSV")).toBeTruthy();
    expect(screen.getByLabelText("Export as Excel")).toBeTruthy();
    await fireEvent.press(screen.getAllByText("Export").slice(-1)[0]!);
    await screen.findByText(/Choose a shorter period/);
    expect(sharing.shareAsync).not.toHaveBeenCalled();
  });

  it("says when the phone cannot share files", async () => {
    sharing.isAvailableAsync.mockImplementation(async () => false);
    installFakeApi({ ...base, "GET /messes/m1/expenses": list([expense()]), "GET /messes/m1/expenses/export": { body: pdf, headers: { "Content-Type": "application/pdf" } } } as never);
    await renderRouter(tree, { initialUrl: "/expenses" });
    await fireEvent.press(await screen.findByText("Export"));
    await fireEvent.press(screen.getAllByText("Export").slice(-1)[0]!);
    await screen.findByText(/this phone cannot share files/);
  });
});

describe("receipt OCR", () => {
  const draft = (over: Record<string, unknown> = {}) => ({ vendor: "Ganesh Stores", spentOn: "2026-12-19", currency: "INR", taxPaise: null, totalPaise: 52000, lines: [{ name: "Oil", quantity: "2", unitPricePaise: 26000, amountPaise: 52000 }], invoiceNumber: null, gstin: null, paymentMethod: null, category: "GROCERY", check: ["totalPaise"], unread: [], ...over });
  const scan = (over: Record<string, unknown> = {}) => ({ status: 201, body: { receiptId: "r1", status: "OK", draft: draft(), fields: {}, warnings: [], duplicateExpenseId: null, ...over } });

  it("reads a camera photo into an editable form and saves nothing until Save is pressed", async () => {
    const { calls } = installFakeApi({ ...base, "GET /messes/m1/expenses": list([]), "POST /messes/m1/expenses/receipts": scan(), "POST /messes/m1/expenses": { status: 201, body: expense() }, [`GET /messes/m1/expenses/${E1}`]: detail() } as never);
    await renderRouter(tree, { initialUrl: "/expenses/scan" });
    await fireEvent.press(await screen.findByText("Take a photo"));
    await fireEvent.press(await screen.findByText("Take picture"));
    await screen.findByText("Check what was read");
    expect(body(calls, "POST /messes/m1/expenses/receipts")).toEqual({ mimeType: "image/jpeg", data: "AAAA" });
    expect((screen.getByLabelText("Paid to") as unknown as { props: { value: string } }).props.value).toBe("Ganesh Stores");
    expect((screen.getByLabelText("Total amount") as unknown as { props: { value: string } }).props.value).toBe("520");
    expect(screen.getByText(/Read from the photo, but not certain/)).toBeTruthy();
    expect(called(calls, "POST /messes/m1/expenses")).toBe(0); // reading never creates an expense
    await fireEvent.changeText(screen.getByLabelText("Paid to"), "Ganesh Stores Pvt");
    await fireEvent.press(screen.getByText("Save expense"));
    await waitFor(() => expect(called(calls, "POST /messes/m1/expenses")).toBe(1));
    expect(body(calls, "POST /messes/m1/expenses")).toMatchObject({ vendor: "Ganesh Stores Pvt", totalPaise: 52000, receiptId: "r1", acknowledgeTotalMismatch: false });
  });

  it("reads a gallery photo the same way", async () => {
    imagePicker.launchImageLibraryAsync.mockResolvedValue(picked("QkJCQg==") as never);
    const { calls } = installFakeApi({ ...base, "GET /messes/m1/expenses": list([]), "POST /messes/m1/expenses/receipts": scan() } as never);
    await renderRouter(tree, { initialUrl: "/expenses/scan" });
    await fireEvent.press(await screen.findByText("Choose from gallery"));
    await screen.findByText("Check what was read");
    expect(body(calls, "POST /messes/m1/expenses/receipts").data).toBe("QkJCQg==");
  });

  it("leaves a missing date empty for the person to fill in, and refuses to save without it", async () => {
    const { calls } = installFakeApi({ ...base, "GET /messes/m1/expenses": list([]), "POST /messes/m1/expenses/receipts": scan({ draft: draft({ spentOn: null, check: [] }), fields: { spentOn: "MISSING" } }) } as never);
    await renderRouter(tree, { initialUrl: "/expenses/scan" });
    await fireEvent.press(await screen.findByText("Take a photo"));
    await fireEvent.press(await screen.findByText("Take picture"));
    await screen.findByText(/Not found on the receipt/);
    expect((screen.getByLabelText("Date (YYYY-MM-DD)") as unknown as { props: { value: string } }).props.value).toBe("");
    await fireEvent.press(screen.getByText("Save expense"));
    await screen.findByText("Enter the date as YYYY-MM-DD.");
    expect(called(calls, "POST /messes/m1/expenses")).toBe(0);
  });

  it("warns about a poor photo and still lets the person finish by hand", async () => {
    installFakeApi({ ...base, "GET /messes/m1/expenses": list([]), "POST /messes/m1/expenses/receipts": scan({ status: "LOW_QUALITY", warnings: ["The photo is blurry"], draft: draft({ vendor: null, totalPaise: null, lines: [], check: [] }) }) } as never);
    await renderRouter(tree, { initialUrl: "/expenses/scan" });
    await fireEvent.press(await screen.findByText("Take a photo"));
    await fireEvent.press(await screen.findByText("Take picture"));
    await screen.findByText(/hard to read/);
    expect(screen.getByText("• The photo is blurry")).toBeTruthy();
    expect(screen.getByText("Take the photo again")).toBeTruthy();
    expect((screen.getByLabelText("Paid to") as unknown as { props: { value: string } }).props.value).toBe("");
  });

  it("says a failed reading failed, and offers the form with the photo attached", async () => {
    installFakeApi({ ...base, "GET /messes/m1/expenses": list([]), "POST /messes/m1/expenses/receipts": scan({ status: "FAILED", draft: draft({ vendor: null, spentOn: null, totalPaise: null, lines: [], check: [] }) }) } as never);
    await renderRouter(tree, { initialUrl: "/expenses/scan" });
    await fireEvent.press(await screen.findByText("Take a photo"));
    await fireEvent.press(await screen.findByText("Take picture"));
    await screen.findByText("Could not read the receipt");
    expect(screen.getByText("The receipt photo will be saved with this expense.")).toBeTruthy();
  });

  it("points to the expense already saved from the same photo", async () => {
    installFakeApi({ ...base, "GET /messes/m1/expenses": list([]), "POST /messes/m1/expenses/receipts": scan({ duplicateExpenseId: E2 }), [`GET /messes/m1/expenses/${E2}`]: detail({ id: E2, vendor: "Saved Earlier" }) } as never);
    await renderRouter(tree, { initialUrl: "/expenses/scan" });
    await fireEvent.press(await screen.findByText("Take a photo"));
    await fireEvent.press(await screen.findByText("Take picture"));
    await screen.findByText("This photo is already saved");
    await fireEvent.press(screen.getByText("Open the saved expense"));
    await screen.findByText("Saved Earlier");
  });

  it("keeps the photo for a retry when the upload fails on the network", async () => {
    let n = 0;
    const { calls } = installFakeApi({ ...base, "GET /messes/m1/expenses": list([]), "POST /messes/m1/expenses/receipts": () => (++n === 1 ? { status: 503, body: { error: { code: "INTERNAL_ERROR", message: "x" } } } : scan()) } as never);
    await renderRouter(tree, { initialUrl: "/expenses/scan" });
    await fireEvent.press(await screen.findByText("Take a photo"));
    await fireEvent.press(await screen.findByText("Take picture"));
    await screen.findByText("The receipt was not sent");
    await fireEvent.press(screen.getByText("Send the same photo again"));
    await screen.findByText("Check what was read");
    expect(calls.filter((c) => c.key === "POST /messes/m1/expenses/receipts")).toHaveLength(2);
    expect(camera.takePicture).toHaveBeenCalledTimes(1);
  });

  it("refuses an oversized photo before sending anything", async () => {
    camera.takePicture.mockImplementation(async () => shot("A".repeat(5_700_000)));
    const { calls } = installFakeApi({ ...base, "GET /messes/m1/expenses": list([]) } as never);
    await renderRouter(tree, { initialUrl: "/expenses/scan" });
    await fireEvent.press(await screen.findByText("Take a photo"));
    await fireEvent.press(await screen.findByText("Take picture"));
    await screen.findByText(/too large/);
    expect(called(calls, "POST /messes/m1/expenses/receipts")).toBe(0);
  });

  it("shrinks the camera photo before sending it, and takes it without encoding the full-size original", async () => {
    const { calls } = installFakeApi({ ...base, "GET /messes/m1/expenses": list([]), "POST /messes/m1/expenses/receipts": scan() } as never);
    await renderRouter(tree, { initialUrl: "/expenses/scan" });
    await fireEvent.press(await screen.findByText("Take a photo"));
    await fireEvent.press(await screen.findByText("Take picture"));
    await screen.findByText("Check what was read");
    expect(camera.takePicture).toHaveBeenCalledWith(expect.objectContaining({ base64: false }));
    expect(manipulator.calls).toHaveLength(1);
    expect(manipulator.calls[0]).toMatchObject({ resize: { width: 2000 }, compress: 0.8 });
    expect(body(calls, "POST /messes/m1/expenses/receipts").data).toBe("AAAA");
  });

  it("does not send a photo that could not be prepared, and says so", async () => {
    manipulator.fail = true;
    const { calls } = installFakeApi({ ...base, "GET /messes/m1/expenses": list([]) } as never);
    await renderRouter(tree, { initialUrl: "/expenses/scan" });
    await fireEvent.press(await screen.findByText("Take a photo"));
    await fireEvent.press(await screen.findByText("Take picture"));
    await screen.findByText(/could not be prepared/);
    expect(called(calls, "POST /messes/m1/expenses/receipts")).toBe(0);
  });

  it("shows what is happening while the server reads, and nothing is saved meanwhile", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { calls } = installFakeApi({ ...base, "GET /messes/m1/expenses": list([]), "POST /messes/m1/expenses/receipts": async () => (await gate, scan()) } as never);
    await renderRouter(tree, { initialUrl: "/expenses/scan" });
    await fireEvent.press(await screen.findByText("Take a photo"));
    await fireEvent.press(await screen.findByText("Take picture"));
    expect(await screen.findByLabelText("Preparing receipt: done")).toBeTruthy();
    expect(screen.getByLabelText("Uploading, reading and extracting details: in progress")).toBeTruthy();
    expect(screen.getByLabelText("Ready for review: waiting")).toBeTruthy();
    expect(called(calls, "POST /messes/m1/expenses/receipts")).toBe(1);
    release();
    await screen.findByText("Check what was read");
    expect(called(calls, "POST /messes/m1/expenses")).toBe(0);
  });

  it("reads the same photo again, without another picture, when a reading fails", async () => {
    let n = 0;
    const { calls } = installFakeApi({
      ...base,
      "GET /messes/m1/expenses": list([]),
      "POST /messes/m1/expenses/receipts": () => (++n === 1 ? scan({ status: "FAILED", draft: draft({ vendor: null, spentOn: null, totalPaise: null, lines: [], check: [] }) }) : scan()),
    } as never);
    await renderRouter(tree, { initialUrl: "/expenses/scan" });
    await fireEvent.press(await screen.findByText("Take a photo"));
    await fireEvent.press(await screen.findByText("Take picture"));
    await screen.findByText("Could not read the receipt");
    await fireEvent.press(screen.getByText("Read the same photo again"));
    await screen.findByText("Check what was read");
    expect(calls.filter((c) => c.key === "POST /messes/m1/expenses/receipts")).toHaveLength(2);
    expect(camera.takePicture).toHaveBeenCalledTimes(1);
    expect(called(calls, "POST /messes/m1/expenses")).toBe(0);
  });

  it("offers no re-read after a good reading", async () => {
    installFakeApi({ ...base, "GET /messes/m1/expenses": list([]), "POST /messes/m1/expenses/receipts": scan() } as never);
    await renderRouter(tree, { initialUrl: "/expenses/scan" });
    await fireEvent.press(await screen.findByText("Take a photo"));
    await fireEvent.press(await screen.findByText("Take picture"));
    await screen.findByText("Check what was read");
    expect(screen.queryByText("Read the same photo again")).toBeNull();
  });

  it("asks for the camera first, and offers the gallery when it is refused for good", async () => {
    camera.permission = { granted: false, canAskAgain: false };
    installFakeApi({ ...base, "GET /messes/m1/expenses": list([]) } as never);
    await renderRouter(tree, { initialUrl: "/expenses/scan" });
    await fireEvent.press(await screen.findByText("Take a photo"));
    await screen.findByText(/Camera access is off/);
    expect(screen.getByText("Choose from gallery")).toBeTruthy();
    expect(screen.queryByText("Allow camera")).toBeNull(); // asking again would do nothing
    const open = jest.spyOn(Linking, "openSettings").mockResolvedValue(undefined as never);
    await fireEvent.press(screen.getByText("Open settings"));
    expect(open).toHaveBeenCalledTimes(1);
    open.mockRestore();
  });

  it("asks in words, with a button, while the camera can still be asked for", async () => {
    camera.permission = { granted: false, canAskAgain: true };
    installFakeApi({ ...base, "GET /messes/m1/expenses": list([]) } as never);
    await renderRouter(tree, { initialUrl: "/expenses/scan" });
    await fireEvent.press(await screen.findByText("Take a photo"));
    await screen.findByText("Allow camera");
    expect(screen.queryByText("Open settings")).toBeNull();
  });
});
