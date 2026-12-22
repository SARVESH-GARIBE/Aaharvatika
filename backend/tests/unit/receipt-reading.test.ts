import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGeminiModel, type AssistantModel } from "../../src/modules/assistant/gemini.client.js";
import { acceptPhoto, estimateSkew, forModel, forOcr } from "../../src/modules/expenses/receipt-image.js";
import { mergeDrafts } from "../../src/modules/expenses/receipt-merge.js";
import { detectCurrency, emptyDraft, parseReceipt } from "../../src/modules/expenses/receipt-parser.js";
import { draftFromReply, readWithModel } from "../../src/modules/expenses/receipt-vision.js";

const items = (text: string) => parseReceipt(text).lines.map((l) => [l.name, l.quantity, l.amountPaise]);

describe("quantities and names", () => {
  it("takes a printed quantity off the name, and invents none", () => {
    expect(items("Shop\n2 MILK 100.00\n3 BREAD 150.00\nSUGAR 80.00\nTotal 330.00")).toEqual([["Milk", "2", 10000], ["Bread", "3", 15000], ["Sugar", null, 8000]]);
    expect(items("Shop\n1 MILK 50.00")).toEqual([["Milk", "1", 5000]]);
    expect(items("Shop\n4 x Curd 120.00")).toEqual([["Curd", "4", 12000]]);
  });
  it("keeps a number that belongs to the name", () => {
    expect(items("Shop\n7 UP 40.00\nSugar 45.00")).toEqual([["7 Up", null, 4000], ["Sugar", null, 4500]]);
  });
  it("treats 1, 2, 3 as serial numbers", () => {
    expect(items("Shop\n1 Rice 500.00\n2 Dal 300.00\n3 Oil 200.00")).toEqual([["Rice", null, 50000], ["Dal", null, 30000], ["Oil", null, 20000]]);
  });
});

describe("currency", () => {
  it.each([
    ["Total ₹ 120.00", "INR"],
    ["Rs. 450\nThank you", "INR"],
    ["GSTIN: 27ABCDE1234F1Z5\nTotal 100", "INR"],
    ["Gesamt 3,50 €", "EUR"],
    ["TOTAL £12.00", "GBP"],
    ["TOTAL S$ 12.00", "SGD"],
    ["Total USD 9.00", "USD"],
    ["Home Store\nNorth Wilkesboro, NC 28697\nTotal $12.00", "USD"],
    ["Corner Shop\nTotal $12.00", null],
    ["Total ¥1200", null],
    ["Total 12.00", null],
    ["Total USD 9.00 (EUR 8.00)", null],
  ])("%j → %s", (text, currency) => expect(detectCurrency(text)).toBe(currency));

  it("never converts, and reads decimal commas and signed prices", () => {
    expect(parseReceipt("Bäckerei\nBrot 3,50 €\nMilch 1,20 €\nTOTAL 4,70 €")).toMatchObject({ currency: "EUR", totalPaise: 470, lines: [{ amountPaise: 350 }, { amountPaise: 120 }] });
    expect(parseReceipt("Tesco\nMilk £1.20\nTOTAL £1.20")).toMatchObject({ currency: "GBP", totalPaise: 120, lines: [{ name: "Milk", amountPaise: 120 }] });
    expect(parseReceipt("Kirana\nSugar ₹80\nTOTAL ₹ 1,23,456").totalPaise).toBe(12345600);
  });
});

const reply = { vendor: "LOWE'S", spentOn: "2025-05-25", currency: "USD", total: "125.50", tax: "5.50", items: [{ name: "Grill sponge", quantity: "2", unitPrice: "60", amount: "120.00" }] };

describe("the model's reading", () => {
  it("turns amounts into hundredths and drops only what is malformed", () => {
    expect(draftFromReply("```json\n" + JSON.stringify(reply) + "\n```")).toMatchObject({ vendor: "LOWE'S", currency: "USD", totalPaise: 12550, taxPaise: 550, lines: [{ name: "Grill sponge", quantity: "2", unitPricePaise: 6000, amountPaise: 12000 }] });
    const messy = draftFromReply(JSON.stringify({ ...reply, spentOn: "2025-02-31", total: "about 100", currency: "DOLLARS", gstin: "123", items: [{ name: "x" }, reply.items[0], "junk"] }));
    expect(messy).toMatchObject({ spentOn: null, totalPaise: null, currency: null, gstin: null });
    expect(messy!.lines).toHaveLength(1);
  });
  it("is ignored when it is not usable", async () => {
    for (const text of ["not json", "[]", "{}", JSON.stringify({ vendor: null })]) expect(draftFromReply(text)).toBeNull();
    const failing = { generate: vi.fn(async () => { throw new Error("timeout"); }) } as unknown as AssistantModel;
    expect(await readWithModel(failing, Buffer.from("x"))).toBeNull();
  });
});

describe("putting the two readings together", () => {
  const text = "LOVE'S\n05/25/2025\nGrill sponge 120.00\nTax 5.50\nTotal 125.50";
  const local = { ...emptyDraft(), vendor: "LOWES", spentOn: "2025-05-25", currency: "USD" as const, totalPaise: 12550, taxPaise: 550, lines: [{ name: "Grill", quantity: null, unitPricePaise: null, amountPaise: 12000 }] };
  const model = () => draftFromReply(JSON.stringify(reply))!;
  it("prefers the model's spelling when both readings agree, which is what makes the vendor trusted", () => {
    const d = mergeDrafts(local, model(), 90, text);
    expect(d.vendor).toBe("LOWE'S");
    expect(d.check).toEqual([]);
    expect(d.unread).toEqual([]);
  });
  it("leaves blank, and says so, what the two readings disagree on", () => {
    const d = mergeDrafts({ ...local, vendor: "LOVE'S", spentOn: "2025-06-25" }, model(), 90, text);
    expect(d).toMatchObject({ vendor: null, spentOn: null, totalPaise: 12550 });
    expect(d.unread).toEqual(["vendor", "spentOn"]);
  });
  it("never takes who, when or which invoice from the model alone", () => {
    const d = mergeDrafts({ ...emptyDraft(), totalPaise: 12550, lines: local.lines }, model(), 90, text);
    expect(d).toMatchObject({ vendor: null, spentOn: null, totalPaise: 12550 });
    expect(d.unread).toEqual(["vendor", "spentOn"]);
  });
  it("drops model figures that are not printed in the local text, keeping the rest", () => {
    const invented = { ...model(), totalPaise: 99900, lines: [...model().lines, { name: "Hammer", quantity: null, unitPricePaise: null, amountPaise: 77700 }] };
    const d = mergeDrafts(local, invented, 90, text);
    expect(d.totalPaise).toBe(12550); // the local one, since 999.00 is nowhere on the page
    expect(d.lines.map((l) => l.name)).toEqual(["Grill sponge"]);
  });
  it("with nothing local to check against, keeps only figures that add up", () => {
    const adds = mergeDrafts(emptyDraft(), model(), 90, "");
    expect(adds).toMatchObject({ totalPaise: 12550, taxPaise: 550, vendor: null, spentOn: null });
    expect(adds.lines).toHaveLength(1);
    expect(adds.unread).toEqual(["vendor", "spentOn"]);
    const guessed = mergeDrafts(emptyDraft(), { ...model(), totalPaise: 99900 }, 90, "");
    expect(guessed).toMatchObject({ totalPaise: null, taxPaise: null, lines: [] });
    expect(guessed.unread).toEqual(expect.arrayContaining(["totalPaise", "lines"]));
  });
  it("on the local reading alone, is never sure of the vendor", () => {
    expect(mergeDrafts(local, null, 92, text).check).toEqual(["vendor"]);
    expect(mergeDrafts({ ...local, totalPaise: 99999 }, null, 60, text).check).toEqual(["vendor", "spentOn", "totalPaise", "taxPaise", "lines"]);
  });
  it("takes the local figures when only they add up, and ignores a garbled local reading", () => {
    const wrong = { ...model(), totalPaise: 99900 };
    expect(mergeDrafts(local, wrong, 90, text).totalPaise).toBe(12550);
    expect(mergeDrafts({ ...emptyDraft(), invoiceNumber: "Zz9" }, wrong, 20, text).invoiceNumber).toBeNull();
  });
  it("leaves missing values empty and unflagged", () => {
    expect(mergeDrafts(emptyDraft(), null, 90, "")).toEqual(emptyDraft());
  });
});

const lines = (angle: number) =>
  sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800"><rect width="600" height="800" fill="#fff"/><g transform="rotate(${angle} 300 400)">${Array.from({ length: 14 }, (_, i) => `<rect x="90" y="${160 + i * 34}" width="420" height="12" fill="#000"/>`).join("")}</g></svg>`))
    .png()
    .toBuffer();

describe("photos", () => {
  it("measures the lean of the text", async () => {
    expect(await estimateSkew(await lines(0))).toBe(0);
    expect(await estimateSkew(await lines(7))).toBeCloseTo(7, 0);
    expect(await estimateSkew(await lines(-4))).toBeCloseTo(-4, 0);
  });
  it("stores JPEG and PNG as sent, turns WebP into JPEG, and refuses the rest", async () => {
    const png = await lines(0);
    expect(await acceptPhoto(png, "image/png")).toEqual({ data: png, mimeType: "image/png" });
    const webp = await sharp(png).webp().toBuffer();
    expect((await acceptPhoto(webp, "image/webp")).mimeType).toBe("image/jpeg");
    for (const [data, type] of [[Buffer.from("plain text, not a picture at all"), "image/png"], [png.subarray(0, 200), "image/png"], [png, "image/jpeg"], [Buffer.concat([Buffer.from("....ftypheic"), Buffer.alloc(100)]), "image/heic"]] as const) {
      await expect(acceptPhoto(data, type)).rejects.toMatchObject({ code: "INVALID_IMAGE" });
    }
    const wide = await sharp({ create: { width: 9000, height: 100, channels: 3, background: "#fff" } }).png().toBuffer();
    await expect(acceptPhoto(wide, "image/png")).rejects.toMatchObject({ code: "INVALID_IMAGE" });
  });
  it("enlarges a tiny photo for the local OCR but not for the model", async () => {
    const tiny = await sharp(await lines(0)).resize(150, 200).png().toBuffer();
    expect((await sharp(await forOcr(tiny)).metadata()).height).toBe(800);
    expect((await sharp(await forModel(tiny)).metadata()).height).toBe(200);
  });
});

describe("the Gemini request", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("sends the photo with the instruction and asks for JSON", async () => {
    const fetched = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] } }] })));
    vi.stubGlobal("fetch", fetched);
    const model = createGeminiModel({ apiKey: "k".repeat(30), model: "gemini-test" });
    expect(await readWithModel(model, Buffer.from("jpeg bytes"))).toMatchObject({ totalPaise: 12550 });
    const body = JSON.parse(String(fetched.mock.calls[0]![1].body));
    expect(body.contents[0].parts[0]).toEqual({ inlineData: { mimeType: "image/jpeg", data: Buffer.from("jpeg bytes").toString("base64") } });
    expect(body.generationConfig).toEqual({ temperature: 0, maxOutputTokens: 2500, responseMimeType: "application/json" });
    expect(String(fetched.mock.calls[0]![0])).not.toContain("kkk");
  });
});
