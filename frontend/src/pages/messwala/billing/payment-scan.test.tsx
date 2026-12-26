import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fail, ok } from "../../../test/fake-api";
import { B, billingApi, entry, page, payment, RAVI, TODAY } from "../../../test/billing-fixtures";
import { renderApp } from "../../../test/render";

const scanned = (over: Record<string, unknown> = {}) => ({
  status: "OK",
  draft: { amountPaise: 250_000, receivedOn: "2026-12-05", reference: "412345678901", method: "UPI" },
  warnings: [],
  ...over,
});
const picture = () => new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])], "proof.png", { type: "image/png" });

async function openDialog() {
  const { user } = renderApp(page(`/accounts/${RAVI}`));
  await user.click(await screen.findByRole("button", { name: "Record payment" }));
  const dialog = await screen.findByRole("dialog", { name: "Record a payment — Ravi Kumar" });
  return { user, dialog };
}

describe("scanning a payment proof", () => {
  it("fills the form from the picture, records nothing, and the messwala still presses Record", async () => {
    const api = billingApi();
    api.on("POST", `${B}/payment-scan`, ok(scanned()));
    api.on("POST", `${B}/accounts/${RAVI}/payments/check`, ok({ matches: [] }));
    api.on("POST", `${B}/accounts/${RAVI}/payments`, ok({ payment: payment(), entry: entry({ type: "PAYMENT", amountPaise: -250_000 }) }, 201));
    const { user, dialog } = await openDialog();
    await user.upload(within(dialog).getByLabelText("Upload the payment"), picture());

    await waitFor(() => expect((within(dialog).getByLabelText("Amount (₹)") as HTMLInputElement).value).toBe("2500.00"));
    expect((within(dialog).getByLabelText("Method") as HTMLSelectElement).value).toBe("UPI");
    expect((within(dialog).getByLabelText(/Reference/) as HTMLInputElement).value).toBe("412345678901");
    expect((within(dialog).getByLabelText("Received on") as HTMLInputElement).value).toBe("2026-12-05");
    expect(within(dialog).getByText("Check what was read")).toBeTruthy();
    expect(api.callsTo("POST", `${B}/payment-scan`)).toHaveLength(1);
    expect(api.callsTo("POST", `${B}/accounts/${RAVI}/payments`)).toHaveLength(0); // reading never records

    // Corrected by hand before saving: the edited value is what is sent, through the ordinary payment call.
    await user.clear(within(dialog).getByLabelText("Amount (₹)"));
    await user.type(within(dialog).getByLabelText("Amount (₹)"), "2400");
    await user.click(within(dialog).getByRole("button", { name: "Record payment" }));
    await waitFor(() => expect(api.callsTo("POST", `${B}/accounts/${RAVI}/payments`)).toHaveLength(1));
    const sent = api.callsTo("POST", `${B}/accounts/${RAVI}/payments`)[0]!;
    expect(sent.body).toEqual({ amountPaise: 240_000, method: "UPI", reference: "412345678901", receivedOn: "2026-12-05" });
    expect(sent.headers["Idempotency-Key"]).toMatch(/^web-/);
  });

  it("shows what was not found and leaves those fields as they were; a future date is never filled", async () => {
    const api = billingApi();
    api.on("POST", `${B}/payment-scan`, ok(scanned({ status: "PARTIAL", draft: { amountPaise: null, receivedOn: "2099-01-01", reference: null, method: null }, warnings: ["The amount could not be read. Enter it yourself."] })));
    const { user, dialog } = await openDialog();
    await user.upload(within(dialog).getByLabelText("Upload the payment"), picture());
    expect(await within(dialog).findByText("The amount could not be read. Enter it yourself.")).toBeTruthy();
    expect((within(dialog).getByLabelText("Amount (₹)") as HTMLInputElement).value).toBe("");
    expect((within(dialog).getByLabelText("Received on") as HTMLInputElement).value).toBe(TODAY);
  });

  it("a failed read or a refused file shows a message and the form still works by hand", async () => {
    const api = billingApi();
    api.on("POST", `${B}/payment-scan`, fail(400, "INVALID_IMAGE"));
    const { user, dialog } = await openDialog();
    await user.upload(within(dialog).getByLabelText("Upload the payment"), picture());
    expect(await within(dialog).findByText("Use a clear JPEG, PNG, WebP or HEIC photo.")).toBeTruthy();
    await user.type(within(dialog).getByLabelText("Amount (₹)"), "100");
    expect((within(dialog).getByLabelText("Amount (₹)") as HTMLInputElement).value).toBe("100");
  });
});
