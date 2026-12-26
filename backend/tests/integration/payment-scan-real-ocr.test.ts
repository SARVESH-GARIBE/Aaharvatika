import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { createTesseractOcr } from "../../src/modules/expenses/receipt-ocr.js";
import { createPaymentScanService } from "../../src/modules/payment-scan/payment-scan.service.js";
import { render, SCREENS } from "../helpers/upi-screens.js";

/** The real Tesseract engine on synthetic UPI screens (light, dark, several layouts, sizes and damage). No real people or numbers. */
const prisma = { mess: { findUniqueOrThrow: async () => ({ timeZone: "Asia/Kolkata" }) } } as never;
const service = createPaymentScanService(prisma, { ocr: createTesseractOcr(), clock: () => new Date("2026-12-13T05:00:00Z") });
const scan = async (png: Buffer, mimeType = "image/png") => service.scan({ messId: "m" } as never, { mimeType, data: png.toString("base64") } as never);
const S = SCREENS;

describe("payment screenshots read with the real OCR engine", () => {
  it("Google Pay: the large ₹ amount, date and UPI id", async () => {
    const r = await scan(await render(S.gpayLight!));
    expect(r.draft).toEqual({ amountPaise: 450000, receivedOn: "2026-12-12", reference: "412345678901", method: "UPI" });
  }, 60000);

  it("PhonePe in dark mode with a misread rupee sign and decimals", async () => {
    const r = await scan(await render(S.phonepeDark!));
    expect(r.draft.amountPaise).toBe(1250000);
    expect(r.draft.receivedOn).toBe("2026-12-12");
    expect(r.draft.reference).toMatch(/^T2612121842/);
  }, 60000);

  it("Paytm with Indian digit grouping (Rs. 1,25,000)", async () => {
    const r = await scan(await render(S.paytm!));
    expect(r.draft).toMatchObject({ amountPaise: 12500000, receivedOn: "2026-12-12", reference: "612345678902" });
  }, 60000);

  it("a bank slip: INR with paise, ISO date, small picture", async () => {
    const r = await scan(await render(S.bank!));
    expect(r.draft).toMatchObject({ amountPaise: 95050, receivedOn: "2026-12-10", reference: "534512345678" });
  }, 60000);

  it("a missing reference still returns the amount and says what is missing", async () => {
    const r = await scan(await render(S.noRef!));
    expect(r.status).toBe("OK");
    expect(r.draft).toMatchObject({ amountPaise: 320000, receivedOn: "2026-12-11", reference: null });
    expect(r.warnings.join(" ")).toMatch(/reference/i);
  }, 60000);

  it("a sideways screenshot, a half-size JPEG and a slightly blurred one", async () => {
    const rotated = await scan(await render(S.gpayLight!, { rotate: 90 }));
    expect(rotated.draft.amountPaise).toBe(450000);
    const small = await scan(await render(S.gpayLight!, { scale: 0.5, jpeg: true }), "image/jpeg");
    expect(small.draft.amountPaise).toBe(450000);
    const soft = await scan(await render(S.paytm!, { blur: 1.2 }));
    expect(soft.draft.amountPaise).toBe(12500000);
  }, 120000);

  it("a picture of something else is a clear 'no payment details', and text that is not a picture is refused", async () => {
    const other = await render({ name: "menu", width: 800, height: 900, dark: false, lines: [{ text: "Today's menu", size: 48 }, { text: "Rice dal roti sabzi and salad", size: 36 }] });
    const r = await scan(other);
    expect(r.status).toBe("FAILED");
    expect(r.reason).toBe("NO_PAYMENT_DETAILS");
    await expect(scan(Buffer.from("not a picture at all, just text"))).rejects.toMatchObject({ code: "INVALID_IMAGE" });
    void sharp;
  }, 60000);
});
