import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, MESS_A, mockApi, ok, signedIn } from "../../test/fake-api";
import { renderApp } from "../../test/render";

const TOKEN = "t".repeat(43);
const uri = "upi://pay?pa=ramesh@okbank&pn=Annapurna%20Mess&am=1234.05&cu=INR";
const payment = { upiId: "ra•••@okbank", uri, qr: { size: 2, rows: ["10", "01"] } };
const bill = { messName: "Annapurna Mess", studentName: "Ravi Kumar", duePaise: 123_405, recentPayments: [], payment };
const open = () => renderApp({ pathname: "/pay", hash: `#${TOKEN}` } as never);

describe("the student's bill page", () => {
  it("shows the amount, the QR and the payee without signing in, and asks for nothing", async () => {
    const api = mockApi([{ method: "POST", path: "/public/bills", respond: () => ok(bill) }]);
    open();
    expect(await screen.findByText("₹1,234.05")).toBeTruthy();
    expect(screen.getByRole("img", { name: "UPI QR code to pay ₹1,234.05" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open in a UPI app" }).getAttribute("href")).toBe(uri);
    expect(screen.queryByRole("textbox")).toBeNull(); // no UTR, no claim form
    expect(screen.queryByRole("button")).toBeNull(); // and no "I have paid"
    expect(api.callsTo("POST", "/public/bills")[0]?.body).toEqual({ token: TOKEN });
  });

  it("shows no QR when nothing is due", async () => {
    mockApi([{ method: "POST", path: "/public/bills", respond: () => ok({ ...bill, duePaise: 0, payment: null }) }]);
    open();
    expect(await screen.findByText("You have nothing to pay right now.")).toBeTruthy();
    expect(screen.queryByRole("img", { name: /UPI QR/ })).toBeNull();
  });

  it("lists the payments the mess recorded, marking a cancelled one", async () => {
    const recentPayments = [
      { receivedOn: "2026-12-10", amountPaise: 50_000, method: "UPI", reversed: false },
      { receivedOn: "2026-12-02", amountPaise: 20_000, method: "CASH", reversed: true },
    ];
    mockApi([{ method: "POST", path: "/public/bills", respond: () => ok({ ...bill, recentPayments }) }]);
    open();
    const history = within(await screen.findByRole("region", { name: "Payment history" }));
    expect(history.getByText("2026-12-10 · UPI")).toBeTruthy();
    expect(history.getByText("₹500.00")).toBeTruthy();
    expect(history.getByText("Cancelled")).toBeTruthy();
  });

  it("explains a link that no longer works", async () => {
    mockApi([{ method: "POST", path: "/public/bills", respond: () => fail(404, "NOT_FOUND") }]);
    open();
    expect(await screen.findByText("This bill link is not active")).toBeTruthy();
  });
});

describe("UPI accounts", () => {
  const URL = `/messes/${MESS_A}/billing/upi`;
  const first = { id: "a1", upiId: "ra•••@okbank", primary: true };
  const second = { id: "a2", upiId: "su•••@ybl", primary: false };
  const settings = (...accounts: object[]) => ({ accounts, payment: accounts.length ? payment : null });
  const page = (initial: object) => {
    const api = signedIn();
    api.on("GET", "/auth/profile", ok({ name: "Asha", email: "asha@example.com", phone: null, createdAt: "2026-12-01T00:00:00.000Z" }));
    api.on("GET", `/messes/${MESS_A}`, ok({ id: MESS_A, name: "Annapurna Mess", status: "ACTIVE", timeZone: "Asia/Kolkata", city: "Pune", createdAt: "2026-12-01T00:00:00.000Z" }));
    api.on("GET", URL, ok(initial));
    return { api, ...renderApp(`/m/${MESS_A}/profile`) };
  };
  const section = async () => within(await screen.findByRole("region", { name: "UPI payments" }));

  it("shows no input until asked, validates, and adds another UPI ID", async () => {
    const { api, user } = page(settings(first));
    api.on("POST", `${URL}/accounts`, ok(settings(first, second), 201));
    const upi = await section();
    const add = await upi.findByRole("button", { name: "Add another UPI ID" });
    expect(upi.queryByRole("textbox")).toBeNull();
    await user.click(add);
    const input = upi.getByLabelText("UPI ID");
    await user.type(input, "not a upi id");
    await user.click(upi.getByRole("button", { name: "Save UPI ID" }));
    expect(upi.getByText("Enter a UPI ID like name@okbank")).toBeTruthy();
    expect(api.callsTo("POST", `${URL}/accounts`)).toHaveLength(0);
    await user.clear(input);
    await user.type(input, "Sunita@YBL");
    await user.click(upi.getByRole("button", { name: "Save UPI ID" }));
    await waitFor(() => expect(api.callsTo("POST", `${URL}/accounts`)[0]?.body).toEqual({ upiId: "sunita@ybl" }));
    expect(await upi.findByRole("listitem", { name: "su•••@ybl" })).toBeTruthy();
    expect(upi.queryByRole("textbox")).toBeNull();
  });

  it("marks the primary, and the primary cannot be removed while another exists", async () => {
    page(settings(first, second));
    const upi = await section();
    expect(within(await upi.findByRole("listitem", { name: "ra•••@okbank" })).getByText("Primary")).toBeTruthy();
    expect(within(upi.getByRole("listitem", { name: "su•••@ybl" })).queryByText("Primary")).toBeNull();
    expect((upi.getByRole("button", { name: "Remove ra•••@okbank" }) as HTMLButtonElement).disabled).toBe(true);
    expect((upi.getByRole("button", { name: "Remove su•••@ybl" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("changes the primary only after confirmation", async () => {
    const { api, user } = page(settings(first, second));
    api.on("POST", `${URL}/accounts/a2/primary`, ok(settings({ ...first, primary: false }, { ...second, primary: true })));
    const upi = await section();
    await user.click(await upi.findByRole("button", { name: "Make su•••@ybl primary" }));
    expect(api.callsTo("POST", `${URL}/accounts/a2/primary`)).toHaveLength(0);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Make primary" }));
    expect(await within(await upi.findByRole("listitem", { name: "su•••@ybl" })).findByText("Primary")).toBeTruthy();
  });

  it("edits one account, starting from an empty field", async () => {
    const { api, user } = page(settings(first, second));
    api.on("PUT", `${URL}/accounts/a2`, ok(settings(first, second)));
    const upi = await section();
    await user.click(await upi.findByRole("button", { name: "Edit su•••@ybl" }));
    const input = upi.getByLabelText("New UPI ID for su•••@ybl") as HTMLInputElement;
    expect(input.value).toBe("");
    await user.type(input, "sunita.new@ybl");
    await user.click(upi.getByRole("button", { name: "Save UPI ID" }));
    await waitFor(() => expect(api.callsTo("PUT", `${URL}/accounts/a2`)[0]?.body).toEqual({ upiId: "sunita.new@ybl" }));
  });

  it("removes one account only after confirmation", async () => {
    const { api, user } = page(settings(first, second));
    api.on("DELETE", `${URL}/accounts/a2`, ok(settings(first)));
    const upi = await section();
    await user.click(await upi.findByRole("button", { name: "Remove su•••@ybl" }));
    expect(api.callsTo("DELETE", `${URL}/accounts/a2`)).toHaveLength(0);
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(upi.queryByRole("listitem", { name: "su•••@ybl" })).toBeNull());
  });
});
